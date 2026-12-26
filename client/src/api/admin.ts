import { ApiError, getStoredToken } from './client';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

async function adminReq<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const contentType = resp.headers.get('content-type') || '';

  if (!resp.ok) {
    let errMsg = `Request failed (${resp.status})`;
    try {
      const data = (await resp.json()) as { error?: string };
      if (data?.error) errMsg = data.error;
    } catch {
      // ignore
    }
    throw new ApiError(resp.status, errMsg);
  }

  if (contentType.includes('text/csv')) {
    return (await resp.text()) as unknown as T;
  }
  return (await resp.json()) as T;
}

export const adminApi = {
  getAnalytics: (range: string, from?: string, to?: string) =>
    adminReq<Record<string, any>>(
      `/api/admin/analytics?range=${encodeURIComponent(range)}${from ? `&from=${encodeURIComponent(from)}` : ''}${to ? `&to=${encodeURIComponent(to)}` : ''}`
    ),
  downloadAnalyticsCsv: async (range: string) => {
    const csv = await adminReq<string>(`/api/admin/analytics/export?range=${encodeURIComponent(range)}`);
    triggerDownload(csv, `krikbuzz-analytics-${range}.csv`, 'text/csv');
  },
  getAnnouncements: () => adminReq<{ announcements: Array<Record<string, any>> }>('/api/admin/announcements'),
  createAnnouncement: (body: {
    title: string;
    message: string;
    type: 'info' | 'warning' | 'success';
    expiryMinutes: number;
    scheduledFor?: string | null;
  }) => adminReq<Record<string, any>>('/api/admin/announcements', { method: 'POST', body: JSON.stringify(body) }),
  cancelAnnouncement: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/announcements/${id}`, { method: 'DELETE' }),
  getMaintenance: () => adminReq<{ enabled: boolean; message: string }>('/api/admin/maintenance'),
  setMaintenance: (body: { enabled: boolean; message?: string }) =>
    adminReq<{ enabled: boolean; message: string }>('/api/admin/maintenance', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getAudit: (limit = 80) => adminReq<{ logs: Array<Record<string, any>> }>(`/api/admin/audit?limit=${limit}`),

  getTeams: () => adminReq<{ teams: Array<Record<string, any>> }>('/api/admin/teams'),
  createTeam: (body: Record<string, any>) =>
    adminReq<Record<string, any>>('/api/admin/teams', { method: 'POST', body: JSON.stringify(body) }),
  updateTeam: (id: string, body: Record<string, any>) =>
    adminReq<Record<string, any>>(`/api/admin/teams/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTeam: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/teams/${id}`, { method: 'DELETE' }),
  resetTeams: () => adminReq<Record<string, any>>('/api/admin/teams/reset', { method: 'POST' }),
  exportTeams: async () => {
    const data = await adminReq<unknown>('/api/admin/teams/export');
    triggerDownload(JSON.stringify(data, null, 2), 'krikbuzz-teams.json', 'application/json');
  },
  importTeams: (arr: unknown) =>
    adminReq<{ ok: boolean; importedCount: number }>('/api/admin/teams/import', {
      method: 'POST',
      body: JSON.stringify(arr),
    }),

  getMatches: () => adminReq<{ matches: Array<Record<string, any>> }>('/api/admin/matches'),
  createMatch: (body: Record<string, any>) =>
    adminReq<Record<string, any>>('/api/admin/matches', { method: 'POST', body: JSON.stringify(body) }),
  startMatch: (id: string) => adminReq<Record<string, any>>(`/api/admin/matches/${id}/start`, { method: 'POST' }),
  pauseMatch: (id: string) => adminReq<Record<string, any>>(`/api/admin/matches/${id}/pause`, { method: 'POST' }),
  archiveMatch: (id: string) => adminReq<Record<string, any>>(`/api/admin/matches/${id}/archive`, { method: 'POST' }),

  getPresets: () =>
    adminReq<{ presets: Array<Record<string, any>>; defaultWeights: Record<string, number> }>(
      '/api/admin/simulator/presets'
    ),
  setScenario: (matchId: string, scenario: string) =>
    adminReq<Record<string, any>>('/api/admin/simulator/scenario', {
      method: 'POST',
      body: JSON.stringify({ matchId, scenario }),
    }),
  setProbabilities: (matchId: string, weights: Record<string, number>, reset = false) =>
    adminReq<Record<string, any>>('/api/admin/simulator/probabilities', {
      method: 'PATCH',
      body: JSON.stringify({ matchId, weights, reset }),
    }),
  runLoadTest: (matchId: string, clients: number) =>
    adminReq<Record<string, any>>('/api/admin/load-test', {
      method: 'POST',
      body: JSON.stringify({ matchId, clients }),
    }),

  getUsers: (q = '') =>
    adminReq<{ users: Array<Record<string, any>> }>(`/api/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  getUserDetail: (id: string) => adminReq<{ user: Record<string, any> }>(`/api/admin/users/${id}`),
  updateUser: (id: string, body: { role?: string; isBanned?: boolean; banReason?: string | null }) =>
    adminReq<{ user: Record<string, any> }>(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  forceLogoutUser: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/users/${id}/force-logout`, { method: 'POST' }),
  bulkUsers: (userIds: string[], action: 'ban' | 'unban' | 'export', banReason?: string) =>
    adminReq<any>('/api/admin/users/bulk', {
      method: 'POST',
      body: JSON.stringify({ userIds, action, banReason }),
    }),
  getFlags: () => adminReq<{ flags: Array<Record<string, any>> }>('/api/admin/flags'),
  clearFlag: (id: string) => adminReq<Record<string, any>>(`/api/admin/flags/${id}/clear`, { method: 'PATCH' }),

  getModSettings: () => adminReq<Record<string, any>>('/api/admin/moderation/settings'),
  updateModSettings: (body: Record<string, any>) =>
    adminReq<Record<string, any>>('/api/admin/moderation/settings', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  testModFilter: (text: string) =>
    adminReq<{ decision: string; reason?: string; source: string }>('/api/admin/moderation/test', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  getModQueue: () => adminReq<{ items: Array<Record<string, any>> }>('/api/admin/moderation/queue?status=pending'),
  approveQueue: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/moderation/queue/${id}/approve`, { method: 'POST' }),
  rejectQueue: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/moderation/queue/${id}/reject`, { method: 'POST' }),
  setSlowMode: (matchId: string, seconds: number) =>
    adminReq<Record<string, any>>('/api/admin/chat/slow-mode', {
      method: 'PATCH',
      body: JSON.stringify({ matchId, seconds }),
    }),
  pinChat: (matchId: string, messageId: string | null) =>
    adminReq<Record<string, any>>('/api/admin/chat/pin', {
      method: 'POST',
      body: JSON.stringify({ matchId, messageId }),
    }),
  getChatMessages: (matchId = 'demo') =>
    adminReq<{ messages: Array<Record<string, any>> }>(`/api/admin/chat/messages?matchId=${matchId}`),
  deleteChatMessage: (id: string) =>
    adminReq<Record<string, any>>(`/api/admin/chat/messages/${id}`, { method: 'DELETE' }),
  getChatReports: (status = 'open') =>
    adminReq<{ reports: Array<Record<string, any>> }>(`/api/admin/chat/reports?status=${encodeURIComponent(status)}`),
  updateChatReport: (id: string, status: 'open' | 'resolved' | 'dismissed') =>
    adminReq<Record<string, any>>(`/api/admin/chat/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  getPollHistory: (matchId = 'demo') =>
    adminReq<{ polls: Array<Record<string, any>> }>(`/api/admin/polls/history?matchId=${encodeURIComponent(matchId)}`),

  getPredictionSettings: () => adminReq<Record<string, any>>('/api/admin/predictions/settings'),
  updatePredictionSettings: (body: { exactPoints: number; adjacentPoints: number }) =>
    adminReq<Record<string, any>>('/api/admin/predictions/settings', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getPredictionFraud: () => adminReq<Record<string, any>>('/api/admin/predictions/fraud'),
  archiveLeaderboard: (matchId: string, name: string) =>
    adminReq<Record<string, any>>('/api/admin/leaderboard/archive', {
      method: 'POST',
      body: JSON.stringify({ matchId, name }),
    }),
  getLeaderboardSnapshots: (matchId = 'demo') =>
    adminReq<{ snapshots: Array<Record<string, any>> }>(`/api/admin/leaderboard/snapshots?matchId=${matchId}`),
  downloadPredictionsCsv: async (matchId = 'demo') => {
    const csv = await adminReq<string>(`/api/admin/predictions/export?format=csv&matchId=${matchId}`);
    triggerDownload(csv, 'krikbuzz-predictions.csv', 'text/csv');
  },

  getAiSettings: () => adminReq<Record<string, any>>('/api/admin/ai/settings'),
  updateAiSettings: (body: Record<string, any>) =>
    adminReq<Record<string, any>>('/api/admin/ai/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  getAiPrompts: () => adminReq<Record<string, any>>('/api/admin/ai/prompts'),
  updateAiPrompt: (kind: 'commentary' | 'ask', prompt: string) =>
    adminReq<Record<string, any>>('/api/admin/ai/prompts', {
      method: 'PATCH',
      body: JSON.stringify({ kind, prompt }),
    }),
  rollbackAiPrompt: (versionId: string) =>
    adminReq<Record<string, any>>('/api/admin/ai/prompts/rollback', {
      method: 'POST',
      body: JSON.stringify({ versionId }),
    }),
  previewAiPrompt: (body: { kind: 'commentary' | 'ask'; prompt: string; sampleInput: string }) =>
    adminReq<{ output: string; source: string; latencyMs: number }>('/api/admin/ai/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAiQuality: () =>
    adminReq<{ logs: Array<Record<string, any>>; samples: Array<Record<string, any>> }>('/api/admin/ai/quality'),
  rateAiQuality: (body: Record<string, any>) =>
    adminReq<Record<string, any>>('/api/admin/ai/quality', { method: 'POST', body: JSON.stringify(body) }),

  getSystem: () => adminReq<Record<string, any>>('/api/admin/system'),
  downloadBackup: async () => {
    const data = await adminReq<unknown>('/api/admin/backup');
    triggerDownload(JSON.stringify(data, null, 2), `krikbuzz-backup-${Date.now()}.json`, 'application/json');
  },
  restoreBackup: (payload: unknown) =>
    adminReq<Record<string, any>>('/api/admin/restore', { method: 'POST', body: JSON.stringify(payload) }),
  getErrors: () => adminReq<{ errors: Array<Record<string, any>> }>('/api/admin/errors'),
  clearErrors: () => adminReq<Record<string, any>>('/api/admin/errors', { method: 'DELETE' }),
  getFeatureFlags: () => adminReq<Record<string, boolean>>('/api/admin/feature-flags'),
  updateFeatureFlags: (body: Record<string, boolean>) =>
    adminReq<Record<string, boolean>>('/api/admin/feature-flags', { method: 'PATCH', body: JSON.stringify(body) }),
  getRetention: () => adminReq<{ chatArchiveDays: number; askArchiveDays: number }>('/api/admin/retention'),
  updateRetention: (body: { chatArchiveDays: number; askArchiveDays: number }) =>
    adminReq<Record<string, any>>('/api/admin/retention', { method: 'PATCH', body: JSON.stringify(body) }),
  getAlerts: () => adminReq<{ alerts: Array<Record<string, any>>; unreadCount: number }>('/api/admin/alerts'),
  readAlert: (id: string) => adminReq<Record<string, any>>(`/api/admin/alerts/${id}/read`, { method: 'PATCH' }),
  getHistoryStatus: () => adminReq<{ meta: Record<string, any>; logs: Array<Record<string, any>> }>('/api/admin/history/status'),
  triggerHistoryImport: () => adminReq<{ ok: boolean; message: string }>('/api/admin/history/import', { method: 'POST' }),
  search: (q: string) => adminReq<Record<string, any>>(`/api/admin/search?q=${encodeURIComponent(q)}`),
};

export function triggerDownload(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
