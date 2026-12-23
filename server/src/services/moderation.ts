import { env } from '../config/env.js';

// Local blocklist fallback — fast, deterministic, works without any AI API key
const BLOCKED_PATTERNS: RegExp[] = [
  /\b(fuck|f\*ck|fuk|fcuk|motherfucker|mf)\b/i,
  /\b(shit|sh\*t|bullshit|bs)\b/i,
  /\b(bitch|b1tch|b\*tch|bastard|asshole|dickhead|dumbass|slut|whore|cunt)\b/i,
  /\b(nigger|nigga|faggot|fag|retard|kike|chink)\b/i,
  /\b(kill yourself|kys|i will kill you|die bitch|murder you|rape)\b/i,
  /\b(idiot|moron|stupid bastard|loser go die)\b/i,
];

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

export function checkBlocklist(text: string): { flagged: boolean; reason?: string } {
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

  return { flagged: false };
}

async function checkWithAiModeration(text: string): Promise<{ flagged: boolean; reason?: string } | null> {
  if (!env.aiApiKey) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);

  try {
    const prompt = `You are a strict chat moderator for a live cricket fan chat. Classify whether the following message contains abusive language, profanity, slurs, hate speech, harassment, or violent threats. Mild cricket banter ("what a shot", "bowler got smashed", "bad over") is ALLOWED. Reply with JSON only: {"flagged": true|false, "reason": "short reason if flagged"}.\n\nMessage: ${JSON.stringify(text)}`;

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
          max_tokens: 60,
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
          generationConfig: { temperature: 0, maxOutputTokens: 60 },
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
    const parsed = JSON.parse(jsonMatch[0]) as { flagged?: boolean; reason?: string };
    if (typeof parsed.flagged === 'boolean') {
      return {
        flagged: parsed.flagged,
        reason: parsed.flagged ? parsed.reason || 'Message flagged by moderation.' : undefined,
      };
    }
    return null;
  } catch {
    // Timeout or API error -> seamlessly fall back to local blocklist decision
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function moderateMessage(text: string): Promise<{ allowed: boolean; reason?: string; source: 'blocklist' | 'ai' }> {
  // Fast local blocklist check always runs first
  const local = checkBlocklist(text);
  if (local.flagged) {
    return { allowed: false, reason: local.reason, source: 'blocklist' };
  }

  // Optional fast AI moderation with 2s timeout fallback
  const aiResult = await checkWithAiModeration(text);
  if (aiResult && aiResult.flagged) {
    return { allowed: false, reason: aiResult.reason, source: 'ai' };
  }

  return { allowed: true, source: aiResult ? 'ai' : 'blocklist' };
}

// In-memory sliding window rate limiter: max 5 messages per user per 10 seconds
class ChatRateLimiter {
  private readonly maxMessages = 5;
  private readonly windowMs = 10_000;
  private timestamps = new Map<string, number[]>();

  check(userId: string, now = Date.now()): { allowed: boolean; retryAfterMs: number; remaining: number } {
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
    return { allowed: true, retryAfterMs: 0, remaining: this.maxMessages - history.length };
  }

  reset(userId?: string): void {
    if (userId) {
      this.timestamps.delete(userId);
    } else {
      this.timestamps.clear();
    }
  }
}

export const chatRateLimiter = new ChatRateLimiter();
