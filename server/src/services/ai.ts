import { env } from '../config/env.js';

export async function callGroundedLlm(params: {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<string | null> {
  if (!env.aiApiKey) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), params.timeoutMs ?? 3500);

  try {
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
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
          temperature: 0.3,
          max_tokens: params.maxTokens ?? 120,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) return null;
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content?.trim();
      return text || null;
    }

    // Default: Gemini
    const model = env.aiModel || 'gemini-2.0-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.aiApiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents: [{ parts: [{ text: params.userPrompt }] }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: params.maxTokens ?? 120,
        },
      }),
      signal: controller.signal,
    });

    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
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
}): Promise<string | null> {
  if (!env.aiApiKey) return null;

  const systemPrompt =
    'You are a concise cricket commentator. Write EXACTLY one punchy commentary sentence using ONLY the provided delivery facts. Never invent any stats, venue, crowd details, player history, or future predictions. If unsure, keep it simple and factual.';

  const userPrompt = `Delivery facts JSON:\n${JSON.stringify(ball)}\nWrite one crisp commentary line.`;

  const output = await callGroundedLlm({
    systemPrompt,
    userPrompt,
    maxTokens: 60,
    timeoutMs: 3000,
  });

  if (!output) return null;
  // Clean quotes and keep strictly one line
  return output.replace(/^["']|["']$/g, '').split('\n')[0].trim().slice(0, 240);
}
