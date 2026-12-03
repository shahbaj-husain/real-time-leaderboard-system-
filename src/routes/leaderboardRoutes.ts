import { Router } from '../http/router';
import { sendJson } from '../http/respond';
import { LeaderboardService, isValidPeriod } from '../services/leaderboardService';
import { requireAuth } from '../auth/middleware';
import { HttpError, Period } from '../types';

function parsePeriod(raw: string | null, fallback: Period = 'alltime'): Period {
  const value = raw ?? fallback;
  if (!isValidPeriod(value)) {
    throw new HttpError(400, 'period must be one of: daily, weekly, monthly, alltime');
  }
  return value;
}

function parseLimit(raw: string | null, fallback = 10, max = 100): number {
  const n = Number(raw ?? fallback);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

export function registerLeaderboardRoutes(router: Router, leaderboard: LeaderboardService): void {
  // scope is a game id (e.g. "reaction_time") or the literal "global"
  router.get('/api/leaderboard/:scope', async (req, res) => {
    const period = parsePeriod(req.query.get('period'));
    const limit = parseLimit(req.query.get('limit'));
    sendJson(res, 200, leaderboard.getLeaderboard(req.params.scope, period, limit));
  });

  router.get(
    '/api/rank/:scope',
    requireAuth(async (req, res) => {
      const period = parsePeriod(req.query.get('period'));
      sendJson(res, 200, leaderboard.getRank(req.params.scope, period, req.user!.sub));
    })
  );
}
