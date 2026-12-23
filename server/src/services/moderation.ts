import { env } from '../config/env.js';
import { getSetting, type ModerationSettings } from './settings.js';

const BLOCKED_PATTERNS: RegExp[] = [
  /\b(fuck|f\*ck|fuk|fcuk|motherfucker|mf)\b/i,
  /\b(shit|sh\*t|bullshit|bs)\b/i,
  /\b(bitch|b1tch|b\*tch|bastard|asshole|dickhead|dumbass|slut|whore|cunt)\b/i,
  /\b(nigger|nigga|faggot|fag|retard|kike|chink)\b/i,
  /\b(kill yourself|kys|i will kill you|die bitch|murder you|rape)\b/i,
  /\b(idiot|moron|stupid bastard|loser go die)\b/i,
];

const LINK_PATTERN = /(https?:\/\/|www\.|\.(com|in|net|org|io|xyz|gg|ly)\b)/i;

function normalizeForModeration(input: string): string {
  return input
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[1!|]/g, 'i')
    .replace(/[3]/g, 'e')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/[_.-]+/g, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

const lastMessageByUser = new Map<string, string>();

export function checkBlocklist(
  text: string,
  extraWords: string[] = []
): { flagged: boolean; reason?: string } {
  const trimmed = text.trim();
  const normalized = normalizeForModeration(trimmed);

  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(trimmed) || pattern.test(normalized)) {
      return {
        flagged: true,
        reason: 'Message violates community guidelines (abusive or hateful language detected).',
      };
    }
  }

  for (const word of extraWords) {
    const clean = word.trim().toLowerCase();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(trimmed.toLowerCase()) || re.test(normalized)) {
      return {
        flagged: true,
        reason: `Message contains a blocked word ("${clean}").`,
      };
    }
  }

  return { flagged: false };
}

export function checkCustomRules(
  text: string,
  settings: ModerationSettings,
  userId?: string
): { decision: 'allow' | 'block' | 'queue'; reason?: string; source: 'blocklist' | 'rule' } {
  const local = checkBlocklist(text, settings.blocklistWords);
  if (local.flagged) {
    return { decision: 'block', reason: local.reason, source: 'blocklist' };
  }

  if (text.length > settings.maxLength) {
    return {
      decision: 'block',
      reason: `Message exceeds max allowed length (${settings.maxLength} characters).`,
      source: 'rule',
    };
  }

  if (settings.blockLinks && LINK_PATTERN.test(text)) {
    return {
      decision: settings.strictness === 'lenient' ? 'queue' : 'block',
      reason: 'Links are not permitted in fan chat.',
      source: 'rule',
    };
  }

  if (settings.detectCapsSpam && text.length >= 12) {
    const letters = text.replace(/[^a-zA-Z]/g, '');
    const uppers = letters.replace(/[^A-Z]/g, '');
    if (letters.length >= 10 && uppers.length / letters.length >= 0.8) {
      return {
        decision: settings.strictness === 'strict' ? 'block' : 'queue',
        reason: 'Excessive caps-lock detected.',
        source: 'rule',
      };
    }
  }

  if (settings.detectRepeatSpam && userId) {
    const prev = lastMessageByUser.get(userId);
    const norm = text.trim().toLowerCase();
    if (prev && prev === norm && norm.length >= 4) {
      return {
        decision: settings.strictness === 'strict' ? 'block' : 'queue',
        reason: 'Repeated duplicate message detected.',
        source: 'rule',
      };
    }
  }

  return { decision: 'allow', source: 'rule' };
}

export function rememberUserMessage(userId: string, text: string): void {
  lastMessageByUser.set(userId, text.trim().toLowerCase());
}

async function checkWithAiModeration(
  text: string
): Promise<{ flagged: boolean; uncertain?: boolean; reason?: string } | null> {
  if (!env.aiApiKey) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const prompt = `You are a cricket fan chat moderator. Classify whether the message is abusive, hateful, harassing, spam, or threatening. Cricket banter ("what a shot", "bowler got smashed", "bad over") is ALLOWED. Reply with JSON only: {"flagged": true|false, "uncertain": true|false, "reason": "short reason"}.\n\nMessage: ${JSON.stringify(text)}`;

    let raw = '';
    if (env.aiProvider === 'groq') {
      const model = env.aiModel || 'llama-3.1-8b-instant';
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.aiApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          max_tokens: 70,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      raw = data.choices?.[0]?.message?.content || '';
    } else {
      const model = env.aiModel || 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.aiApiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 70 },
        }),
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]) as {
      flagged?: boolean;
      uncertain?: boolean;
      reason?: string;
    };
    if (typeof parsed.flagged === 'boolean') {
      return {
        flagged: parsed.flagged,
        uncertain: Boolean(parsed.uncertain),
        reason: parsed.flagged ? parsed.reason || 'Message flagged by AI moderation.' : undefined,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function moderateMessageDetailed(
  text: string,
  userId?: string
): Promise<{
  allowed: boolean;
  queued: boolean;
  reason?: string;
  source: 'blocklist' | 'rule' | 'ai';
}> {
  const settings = await getSetting('moderation_settings');
  const ruleResult = checkCustomRules(text, settings, userId);

  if (ruleResult.decision === 'block') {
    return { allowed: false, queued: false, reason: ruleResult.reason, source: ruleResult.source };
  }
  if (ruleResult.decision === 'queue') {
    return { allowed: false, queued: true, reason: ruleResult.reason, source: ruleResult.source };
  }

  const aiResult = await checkWithAiModeration(text);
  if (aiResult && aiResult.flagged) {
    if (aiResult.uncertain && settings.strictness !== 'strict') {
      return { allowed: false, queued: true, reason: aiResult.reason, source: 'ai' };
    }
    return { allowed: false, queued: false, reason: aiResult.reason, source: 'ai' };
  }

  return { allowed: true, queued: false, source: aiResult ? 'ai' : 'blocklist' };
}

export async function moderateMessage(
  text: string
): Promise<{ allowed: boolean; reason?: string; source: 'blocklist' | 'ai' | 'rule' }> {
  const res = await moderateMessageDetailed(text);
  return { allowed: res.allowed, reason: res.reason, source: res.source };
}

class ChatRateLimiter {
  private readonly maxMessages = 5;
  private readonly windowMs = 10_000;
  private timestamps = new Map<string, number[]>();
  private slowModeLastSent = new Map<string, number>();

  check(
    userId: string,
    now = Date.now(),
    slowModeSeconds = 0
  ): { allowed: boolean; retryAfterMs: number; remaining: number; slowModeHit?: boolean } {
    // Slow mode (1 msg / X seconds per fan across chat)
    if (slowModeSeconds > 0) {
      const last = this.slowModeLastSent.get(userId) || 0;
      const elapsed = now - last;
      if (elapsed < slowModeSeconds * 1000) {
        return {
          allowed: false,
          retryAfterMs: slowModeSeconds * 1000 - elapsed,
          remaining: 0,
          slowModeHit: true,
        };
      }
    }

    const cutoff = now - this.windowMs;
    const history = (this.timestamps.get(userId) || []).filter((ts) => ts > cutoff);

    if (history.length >= this.maxMessages) {
      const oldest = history[0];
      const retryAfterMs = Math.max(100, oldest + this.windowMs - now);
      this.timestamps.set(userId, history);
      return { allowed: false, retryAfterMs, remaining: 0 };
    }

    history.push(now);
    this.timestamps.set(userId, history);
    if (slowModeSeconds > 0) {
      this.slowModeLastSent.set(userId, now);
    }
    return { allowed: true, retryAfterMs: 0, remaining: this.maxMessages - history.length };
  }

  reset(userId?: string): void {
    if (userId) {
      this.timestamps.delete(userId);
      this.slowModeLastSent.delete(userId);
    } else {
      this.timestamps.clear();
      this.slowModeLastSent.clear();
    }
  }
}

export const chatRateLimiter = new ChatRateLimiter();
