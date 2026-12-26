import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { getSetting } from './settings.js';
import { raiseAdminAlert } from './audit.js';

export const DEFAULT_COMMENTARY_PROMPT =
  'You are a concise cricket commentator. Write EXACTLY one punchy commentary sentence using ONLY the provided delivery facts. Never invent any stats, venue, crowd details, player history, or future predictions. If unsure, keep it simple and factual.';

export const DEFAULT_ASK_PROMPT =
  'You are Krikbuzz Live assistant. Rephrase the provided verified match fact into ONE concise, natural sentence. STRICT RULES: (1) Use ONLY the exact numbers, players, and facts provided below. (2) NEVER add, guess, or invent any stat. (3) If data is missing, say you do not have that data.';

// Simple per-minute AI call limiter, error counter, and prompt TTL cache
const aiCallTimestamps: number[] = [];
const aiErrorTimestamps: number[] = [];
const promptCache = new Map<'commentary' | 'ask', { prompt: string; expiresAt: number }>();
const PROMPT_CACHE_TTL_MS = 30_000;

export function invalidatePromptCache(kind?: 'commentary' | 'ask'): void {
  if (kind) promptCache.delete(kind);
  else promptCache.clear();
}

export async function getActivePrompt(kind: 'commentary' | 'ask'): Promise<string> {
  const cached = promptCache.get(kind);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.prompt;
  }

  try {
    const latest = await prisma.promptVersion.findFirst({
      where: { kind },
      orderBy: { version: 'desc' },
    });
    const resolved = latest?.prompt?.trim()
      ? latest.prompt.trim()
      : kind === 'commentary'
        ? DEFAULT_COMMENTARY_PROMPT
        : DEFAULT_ASK_PROMPT;
    promptCache.set(kind, { prompt: resolved, expiresAt: Date.now() + PROMPT_CACHE_TTL_MS });
    return resolved;
  } catch {
    if (cached) return cached.prompt;
    return kind === 'commentary' ? DEFAULT_COMMENTARY_PROMPT : DEFAULT_ASK_PROMPT;
  }
}

export function getAiCallsLastMinute(): number {
  const cutoff = Date.now() - 60_000;
  while (aiCallTimestamps.length > 0 && aiCallTimestamps[0] < cutoff) {
    aiCallTimestamps.shift();
  }
  return aiCallTimestamps.length;
}

function recordAiError() {
  const now = Date.now();
  aiErrorTimestamps.push(now);
  const cutoff = now - 5 * 60_000;
  while (aiErrorTimestamps.length > 0 && aiErrorTimestamps[0] < cutoff) {
    aiErrorTimestamps.shift();
  }
  if (aiErrorTimestamps.length === 5) {
    void raiseAdminAlert({
      kind: 'ai_error_spike',
      severity: 'warning',
      title: 'AI error spike detected',
      message: '5+ AI calls failed or timed out in the last 5 minutes. Template fallback is active.',
    });
  }
}

export async function callGroundedLlmDetailed(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<{ text: string | null; latencyMs: number }> {
  if (!env.aiApiKey) return { text: null, latencyMs: 0 };

  const aiSettings = await getSetting('ai_settings');
  const currentRate = getAiCallsLastMinute();
  if (currentRate >= aiSettings.maxCallsPerMinute) {
    return { text: null, latencyMs: 0 };
  }

  aiCallTimestamps.push(Date.now());
  const provider = env.aiProvider === 'groq' ? 'groq' : aiSettings.provider || 'gemini';
  const model = env.aiModel || aiSettings.model || (provider === 'groq' ? 'llama-3.1-8b-instant' : 'gemini-2.0-flash');
  const rawTimeout = params.timeoutMs ?? aiSettings.timeoutMs ?? env.aiTimeoutMs;
  const timeoutMs = Math.max(500, Math.min(15_000, Number.isFinite(rawTimeout) ? rawTimeout : env.aiTimeoutMs));

  const langHint =
    aiSettings.language === 'hinglish'
      ? ' Reply in natural Hinglish (Roman Hindi + English).'
      : aiSettings.language === 'hindi'
        ? ' Reply in concise Hindi (Devanagari).'
        : '';

  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider === 'groq') {
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.aiApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: params.systemPrompt + langHint },
            { role: 'user', content: params.userPrompt },
          ],
          temperature: 0.3,
          max_tokens: params.maxTokens ?? 120,
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - start;
      if (!resp.ok) {
        recordAiError();
        return { text: null, latencyMs };
      }
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content?.trim() || null;
      return { text, latencyMs };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.aiApiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt + langHint }] },
        contents: [{ parts: [{ text: params.userPrompt }] }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: params.maxTokens ?? 120,
        },
      }),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - start;
    if (!resp.ok) {
      recordAiError();
      return { text: null, latencyMs };
    }
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    return { text, latencyMs };
  } catch {
    recordAiError();
    return { text: null, latencyMs: Date.now() - start };
  } finally {
    clearTimeout(timeout);
  }
}

export async function callGroundedLlm(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<string | null> {
  const { text } = await callGroundedLlmDetailed(params);
  return text;
}

export async function generateAiBallCommentary(ball: {
  batsman: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  batRuns: number;
  extraType: string | null;
  wicket: boolean;
  wicketType: string | null;
  totalRuns: number;
  totalWickets: number;
  oversCompleted: string;
  innings: number;
  target: number | null;
}): Promise<{ text: string; latencyMs: number } | null> {
  if (!env.aiApiKey) return null;

  const systemPrompt = await getActivePrompt('commentary');
  const userPrompt = `Delivery facts JSON:\n${JSON.stringify(ball)}\nWrite one crisp commentary line.`;

  const res = await callGroundedLlmDetailed({
    systemPrompt,
    userPrompt,
    maxTokens: 65,
  });

  if (!res.text) return null;
  const cleaned = res.text.replace(/^["']|["']$/g, '').split('\n')[0].trim().slice(0, 240);
  if (!cleaned) return null;
  return { text: cleaned, latencyMs: res.latencyMs };
}
