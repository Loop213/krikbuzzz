import type {
  AskHistoryItem,
  AskLanguage,
  AskResponse,
  BallMessage,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  PinnedChatMessage,
  Poll,
  ScoreboardView,
  User,
  UserPrediction,
} from '../types';

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;

  constructor(status: number, message: string, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const TOKEN_KEY = 'krikbuzz_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  let data: unknown = null;
  try {
    data = await resp.json();
  } catch {
    // empty body
  }

  if (!resp.ok) {
    const obj = (data || {}) as { error?: string; code?: string; retryAfterSeconds?: number };
    throw new ApiError(
      resp.status,
      obj.error || `Request failed (${resp.status})`,
      obj.code,
      obj.retryAfterSeconds
    );
  }

  return data as T;
}

export const api = {
  signup(body: { email: string; password: string; name: string }) {
    return request<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  login(body: { email: string; password: string }) {
    return request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  me() {
    return request<{ user: User }>('/api/auth/me');
  },
  getMatch(matchId: string) {
    return request<{ match: Record<string, unknown>; scoreboard: ScoreboardView; summaries: InningsSummary[] }>(
      `/api/matches/${encodeURIComponent(matchId)}`
    );
  },
  getScoreboard(matchId: string) {
    return request<ScoreboardView>(`/api/matches/${encodeURIComponent(matchId)}/scoreboard`);
  },
  getBalls(matchId: string, since = 0) {
    return request<{ balls: BallMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`
    );
  },
  getLeaderboard(matchId: string) {
    return request<LeaderboardEntry[]>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
  },
  getMyPredictions(matchId: string) {
    return request<{ predictions: UserPrediction[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`
    );
  },
  submitPrediction(matchId: string, body: { innings: number; over: number; bucket: '0-5' | '6-10' | '11+' }) {
    return request<UserPrediction>(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getChat(matchId: string, before?: string, limit = 50) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (before) params.set('before', before);
    return request<{
      messages: ChatMessage[];
      pinned?: PinnedChatMessage | null;
      slowModeSeconds?: number;
      onlineCount?: number;
      hasMore?: boolean;
    }>(`/api/matches/${encodeURIComponent(matchId)}/chat?${params.toString()}`);
  },
  sendChat(matchId: string, text: string, replyToId?: string | null) {
    return request<ChatMessage & { queued?: boolean; message?: string; reason?: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ text, ...(replyToId ? { replyToId } : {}) }),
      }
    );
  },
  reactChat(matchId: string, messageId: string, emoji: string) {
    return request<{ ok: boolean; action: 'added' | 'removed'; counts: Record<string, number> }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat/${encodeURIComponent(messageId)}/react`,
      {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      }
    );
  },
  reportChat(matchId: string, messageId: string, reason = 'Inappropriate message') {
    return request<{ ok: boolean; reportId: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat/${encodeURIComponent(messageId)}/report`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      }
    );
  },
  getActivePolls(matchId: string) {
    return request<{ polls: Poll[] }>(`/api/matches/${encodeURIComponent(matchId)}/polls/active`);
  },
  createPoll(matchId: string, body: { question: string; options: string[]; durationMinutes?: number }) {
    return request<Poll>(`/api/matches/${encodeURIComponent(matchId)}/polls`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  votePoll(matchId: string, pollId: string, optionIndex: number) {
    return request<Poll>(
      `/api/matches/${encodeURIComponent(matchId)}/polls/${encodeURIComponent(pollId)}/vote`,
      {
        method: 'POST',
        body: JSON.stringify({ optionIndex }),
      }
    );
  },
  askMatch(matchId: string, question: string, language: AskLanguage = 'english') {
    return request<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question, language }),
    });
  },
  getAskSuggestions(matchId: string) {
    return request<{ suggestions: string[] }>(`/api/matches/${encodeURIComponent(matchId)}/ask/suggestions`);
  },
  getAskHistory(matchId: string) {
    return request<{ history: AskHistoryItem[] }>(`/api/matches/${encodeURIComponent(matchId)}/ask/history`);
  },
  clearAskHistory(matchId: string) {
    return request<{ ok: boolean }>(`/api/matches/${encodeURIComponent(matchId)}/ask/history`, {
      method: 'DELETE',
    });
  },
  sendAskFeedback(
    matchId: string,
    body: { question: string; answer: string; rating: 'up' | 'down'; reason?: string }
  ) {
    return request<{ id: string }>(`/api/matches/${encodeURIComponent(matchId)}/ask/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  simulate(matchId: string, body: { action: 'step' | 'start' | 'pause' | 'speed'; intervalMs?: number }) {
    return request<{ ok: boolean; simulator: { running: boolean; intervalMs: number } }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
  },
};
