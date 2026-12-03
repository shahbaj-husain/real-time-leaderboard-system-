import { SortedSet } from '../store/sortedSet';
import { getGame, validateGameScore } from '../config/games';
import { LeaderboardEntry, LeaderboardSnapshot, Period, RankResult, ScoreHistoryEntry, HttpError } from '../types';
import { UserService } from './userService';
import { SseHub } from '../realtime/sseHub';

const PERIODS: Period[] = ['daily', 'weekly', 'monthly', 'alltime'];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dayBucket(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function monthBucket(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** ISO-8601 week number (Monday-start weeks, week 1 contains the year's first Thursday). */
function isoWeekBucket(d: Date): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (date.getUTCDay() + 6) % 7; // Monday = 0 ... Sunday = 6
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return `${date.getUTCFullYear()}-W${pad(week)}`;
}

export function bucketFor(period: Period, at: Date = new Date()): string {
  switch (period) {
    case 'daily':
      return dayBucket(at);
    case 'weekly':
      return isoWeekBucket(at);
    case 'monthly':
      return monthBucket(at);
    case 'alltime':
      return 'alltime';
    default:
      throw new HttpError(400, `Unknown period: ${period}`);
  }
}

export function isValidPeriod(value: string): value is Period {
  return (PERIODS as string[]).includes(value);
}

export interface SubmitResult {
  points: number;
  isNewBestAllTime: boolean;
}

/**
 * Owns every leaderboard: one SortedSet per (scope, period, bucket),
 * where scope is either `game:<id>` or `global`. A score submission
 * updates all four periods for its game in one call, and nudges the
 * matching global bucket by the delta if (and only if) it's a new
 * personal best for that game in that period — see submitScore below
 * and the README section "How periods and the global board work".
 */
export class LeaderboardService {
  private sets = new Map<string, SortedSet>();
  private rawScores = new Map<string, Map<string, number>>();
  private history: ScoreHistoryEntry[] = [];

  constructor(private users: UserService, private sse: SseHub) {}

  private key(scope: string, period: Period, bucket: string): string {
    return `${scope}|${period}|${bucket}`;
  }

  private getOrCreateSet(key: string): SortedSet {
    let set = this.sets.get(key);
    if (!set) {
      set = new SortedSet();
      this.sets.set(key, set);
    }
    return set;
  }

  private rawFor(key: string): Map<string, number> {
    let map = this.rawScores.get(key);
    if (!map) {
      map = new Map();
      this.rawScores.set(key, map);
    }
    return map;
  }

  submitScore(userId: string, username: string, gameId: string, rawScore: number): SubmitResult {
    const game = getGame(gameId);
    validateGameScore(game, rawScore);

    const points = game.toPoints(rawScore);
    const now = new Date();
    let isNewBestAllTime = false;

    for (const period of PERIODS) {
      const bucket = bucketFor(period, now);
      const gameKey = this.key(`game:${gameId}`, period, bucket);
      const gameSet = this.getOrCreateSet(gameKey);
      const previousPoints = gameSet.zscore(userId);
      const isNewBest = previousPoints === null || points > previousPoints;
      if (isNewBest) {
        gameSet.zadd(userId, points);
        this.rawFor(gameKey).set(userId, rawScore);
        const delta = points - (previousPoints ?? 0);
        const globalKey = this.key('global', period, bucket);
        this.getOrCreateSet(globalKey).zincrby(userId, delta);
        if (period === 'alltime') isNewBestAllTime = true;
      }
    }

    this.history.push({ userId, username, game: gameId, raw: rawScore, points, timestamp: now.toISOString() });
    this.sse.broadcast('leaderboard-update', { game: gameId });

    return { points, isNewBestAllTime };
  }

  getLeaderboard(scope: string, period: Period, limit: number, at: Date = new Date()): LeaderboardSnapshot {
    const game = scope === 'global' ? null : getGame(scope); // throws HttpError(400) if unknown
    const bucket = bucketFor(period, at);
    const key = this.key(scope === 'global' ? 'global' : `game:${scope}`, period, bucket);
    const set = this.sets.get(key);
    const top = set ? set.zrevrange(0, limit - 1) : [];
    const rawMap = this.rawScores.get(key);

    const entries: LeaderboardEntry[] = top.map(({ member, score }, index) => {
      const user = this.users.getById(member);
      const entry: LeaderboardEntry = {
        rank: index + 1,
        userId: member,
        username: user?.username ?? 'unknown',
        points: score,
      };
      if (game && rawMap?.has(member)) {
        const raw = rawMap.get(member) as number;
        entry.raw = raw;
        entry.rawFormatted = game.formatRaw(raw);
      }
      return entry;
    });

    return { scope, period, bucket, generatedAt: new Date().toISOString(), entries };
  }

  getRank(scope: string, period: Period, userId: string, at: Date = new Date()): RankResult {
    const game = scope === 'global' ? null : getGame(scope);
    const bucket = bucketFor(period, at);
    const key = this.key(scope === 'global' ? 'global' : `game:${scope}`, period, bucket);
    const set = this.sets.get(key);
    if (!set) return { ranked: false };

    const rank = set.zrevrank(userId);
    if (rank === null) return { ranked: false };

    const points = set.zscore(userId) as number;
    const result: RankResult = { ranked: true, rank: rank + 1, points, totalRanked: set.zcard() };
    if (game) {
      const raw = this.rawScores.get(key)?.get(userId);
      if (raw !== undefined) {
        result.raw = raw;
        result.rawFormatted = game.formatRaw(raw);
      }
    }
    return result;
  }

  getHistory(userId: string, gameId?: string, limit = 50): ScoreHistoryEntry[] {
    if (gameId) getGame(gameId);
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
    const filtered = this.history.filter((h) => h.userId === userId && (!gameId || h.game === gameId));
    return filtered.slice(-safeLimit).reverse();
  }

  // --- persistence ---

  serialize() {
    const leaderboardSets: Record<string, Array<[string, number]>> = {};
    for (const [key, set] of this.sets) leaderboardSets[key] = set.toEntries();
    const rawScores: Record<string, Array<[string, number]>> = {};
    for (const [key, map] of this.rawScores) rawScores[key] = Array.from(map.entries());
    return { leaderboardSets, rawScores, history: this.history };
  }

  restore(data: {
    leaderboardSets?: Record<string, Array<[string, number]>>;
    rawScores?: Record<string, Array<[string, number]>>;
    history?: ScoreHistoryEntry[];
  }): void {
    for (const [key, entries] of Object.entries(data.leaderboardSets ?? {})) {
      this.sets.set(key, SortedSet.fromEntries(entries));
    }
    for (const [key, entries] of Object.entries(data.rawScores ?? {})) {
      this.rawScores.set(key, new Map(entries));
    }
    this.history = data.history ?? [];
  }
}
