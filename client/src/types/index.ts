export type UserRole = 'fan' | 'moderator' | 'admin' | 'super_admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface BallMessage {
  seq: number;
  matchId: string;
  matchCycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBall: boolean;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extraType: 'wide' | 'no-ball' | string | null;
  wicket: boolean;
  wicketType: string | null;
  batsman: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  commentary: string;
  totalRuns: number;
  totalWickets: number;
  oversCompleted: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  inningsEnded: boolean;
  matchEnded: boolean;
  winner: string | null;
  timestamp: string;
}

export interface BatsmanStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
  dismissal: string | null;
  isOnStrike: boolean;
  battingOrder: number;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
  isCurrent: boolean;
}

export interface ScoreboardView {
  matchId: string;
  title: string;
  teamA: string;
  teamB: string;
  teamAShort: string;
  teamBShort: string;
  oversLimit: number;
  status: string;
  matchCycle: number;
  innings: number;
  lastSeq: number;
  battingTeam: string;
  bowlingTeam: string;
  totalRuns: number;
  totalWickets: number;
  legalBalls: number;
  oversCompleted: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  currentOver: number;
  nextPredictionOver: number | null;
  predictionOverOpen: boolean;
  striker: BatsmanStats | null;
  nonStriker: BatsmanStats | null;
  currentBowler: BowlerStats | null;
  batsmen: BatsmanStats[];
  bowlers: BowlerStats[];
  extras: { total: number; wides: number; noBalls: number };
  partnership: { runs: number; balls: number };
  innings1: {
    battingTeam: string;
    totalRuns: number;
    totalWickets: number;
    oversCompleted: string;
  } | null;
  matchEnded: boolean;
  winner: string | null;
  statusText: string;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  matchCycle?: number | null;
  userId: string;
  userName: string;
  text: string;
  replyToId?: string | null;
  replyToPreview?: { userName: string; text: string } | null;
  badge?: 'admin' | 'top_predictor' | 'new_fan' | string | null;
  isSystem?: boolean;
  reactions?: Record<string, number>;
  createdAt: string;
}

export interface Poll {
  id: string;
  matchId: string;
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  createdByName: string;
  isSystem: boolean;
  closesAt: string;
  status: 'open' | 'closed' | string;
  createdAt: string;
}

export type AskLanguage = 'english' | 'hinglish' | 'hindi';

export interface AnswerCard {
  title: string;
  bigStat: string;
  subtitle: string;
  bars?: Array<{ label: string; value: number; max: number; suffix?: string }>;
}

export interface AskResponse {
  answer: string;
  refused?: boolean;
  card?: AnswerCard;
  followUps?: string[];
  scope?: string;
  language?: AskLanguage;
}

export interface AskHistoryItem {
  id: string;
  question: string;
  answer: string;
  scope?: string | null;
  language?: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
  exactHits: number;
}

export interface UserPrediction {
  id: string;
  innings: number;
  over: number;
  bucket: '0-5' | '6-10' | '11+' | string;
  status: 'pending' | 'scored' | string;
  actualRuns: number | null;
  pointsAwarded: number;
  createdAt: string;
}

export interface PredictionResultEvent {
  matchCycle: number;
  innings: number;
  over: number;
  actualRuns: number;
  actualBucket: string;
  results: Array<{ userId: string; bucket: string; pointsAwarded: number }>;
}

export interface InningsSummary {
  innings: number;
  matchCycle?: number;
  battingTeam: string;
  totalRuns: number;
  totalWickets: number;
  oversCompleted: string;
  highlights: string[];
}

export interface AnnouncementBanner {
  id: string;
  title: string;
  message: string;
  level: 'info' | 'warning' | 'success' | string;
  expiresAt: string;
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
}

export interface FeatureFlags {
  voiceAsk: boolean;
  pwaBanner: boolean;
  inningsSummary: boolean;
  announcements: boolean;
  chat: boolean;
  predictions: boolean;
}

export interface PinnedChatMessage {
  id: string;
  userName: string;
  text: string;
}

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
