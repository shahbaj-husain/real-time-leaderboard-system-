export interface User {
  id: string;
  username: string;
  passwordHash: string;
  createdAt: string;
}

export type Period = 'daily' | 'weekly' | 'monthly' | 'alltime';

export interface GameDefinition {
  id: string;
  label: string;
  unit: string;
  rawIsBetterWhen: 'higher' | 'lower';
  minScore: number;
  maxScore: number;
  /** Converts a raw score (ms, clicks, correct answers...) into a points
   *  value where HIGHER is always better. This is what lets every game
   *  feed into one shared global leaderboard. See config/games.ts. */
  toPoints: (raw: number) => number;
  formatRaw: (raw: number) => string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  username: string;
  points: number;
  raw?: number;
  rawFormatted?: string;
}

export interface LeaderboardSnapshot {
  scope: string; // a game id, or 'global'
  period: Period;
  bucket: string;
  generatedAt: string;
  entries: LeaderboardEntry[];
}

export interface RankResult {
  ranked: boolean;
  rank?: number;
  points?: number;
  raw?: number;
  rawFormatted?: string;
  totalRanked?: number;
}

export interface ScoreHistoryEntry {
  userId: string;
  username: string;
  game: string;
  raw: number;
  points: number;
  timestamp: string;
}

export interface ReportRecord extends LeaderboardSnapshot {
  id: string;
  trigger: 'scheduled' | 'manual';
}

/** Thrown anywhere in the app to produce a specific HTTP status + message. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}
