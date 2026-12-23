import { prisma } from '../db/prisma.js';

export interface MaintenanceSettings {
  enabled: boolean;
  message: string;
}

export interface ModerationSettings {
  blocklistWords: string[];
  blockLinks: boolean;
  detectRepeatSpam: boolean;
  detectCapsSpam: boolean;
  maxLength: number;
  strictness: 'strict' | 'balanced' | 'lenient';
}

export interface SlowModeSettings {
  seconds: number; // 0 = off
}

export interface PredictionSettings {
  exactPoints: number;
  adjacentPoints: number;
  activeFromCycle: number;
}

export interface AiSettings {
  provider: 'gemini' | 'groq';
  model: string;
  timeoutMs: number;
  maxCallsPerMinute: number;
  language: 'english' | 'hinglish' | 'hindi';
}

export interface FeatureFlags {
  voiceAsk: boolean;
  pwaBanner: boolean;
  inningsSummary: boolean;
  announcements: boolean;
  chat: boolean;
  predictions: boolean;
}

export interface RetentionSettings {
  chatArchiveDays: number;
  askArchiveDays: number;
}

export const DEFAULT_SETTINGS: {
  maintenance: MaintenanceSettings;
  moderation_settings: ModerationSettings;
  chat_slow_mode: SlowModeSettings;
  prediction_settings: PredictionSettings;
  ai_settings: AiSettings;
  feature_flags: FeatureFlags;
  retention_settings: RetentionSettings;
} = {
  maintenance: {
    enabled: false,
    message: 'Maintenance mode is active. Live scores continue, while chat and predictions are temporarily paused.',
  },
  moderation_settings: {
    blocklistWords: [],
    blockLinks: false,
    detectRepeatSpam: true,
    detectCapsSpam: false,
    maxLength: 400,
    strictness: 'balanced',
  },
  chat_slow_mode: {
    seconds: 0,
  },
  prediction_settings: {
    exactPoints: 10,
    adjacentPoints: 3,
    activeFromCycle: 1,
  },
  ai_settings: {
    provider: 'gemini',
    model: 'gemini-2.0-flash',
    timeoutMs: 3000,
    maxCallsPerMinute: 30,
    language: 'english',
  },
  feature_flags: {
    voiceAsk: true,
    pwaBanner: true,
    inningsSummary: true,
    announcements: true,
    chat: true,
    predictions: true,
  },
  retention_settings: {
    chatArchiveDays: 90,
    askArchiveDays: 90,
  },
};

export type SettingKey = keyof typeof DEFAULT_SETTINGS;

export async function getSetting<K extends SettingKey>(key: K): Promise<(typeof DEFAULT_SETTINGS)[K]> {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key } });
    if (!row) return { ...DEFAULT_SETTINGS[key] };
    const parsed = JSON.parse(row.value) as Partial<(typeof DEFAULT_SETTINGS)[K]>;
    return { ...DEFAULT_SETTINGS[key], ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS[key] };
  }
}

export async function setSetting<K extends SettingKey>(
  key: K,
  value: Partial<(typeof DEFAULT_SETTINGS)[K]>
): Promise<{ oldValue: (typeof DEFAULT_SETTINGS)[K]; newValue: (typeof DEFAULT_SETTINGS)[K] }> {
  const oldValue = await getSetting(key);
  const newValue = { ...oldValue, ...value };
  await prisma.appSetting.upsert({
    where: { key },
    update: { value: JSON.stringify(newValue) },
    create: { key, value: JSON.stringify(newValue) },
  });
  return { oldValue, newValue };
}
