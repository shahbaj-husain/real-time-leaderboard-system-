import { Router } from '../http/router';
import { sendJson } from '../http/respond';
import { LeaderboardService, isValidPeriod } from '../services/leaderboardService';
import { ReportScheduler } from '../services/reportScheduler';
import { HttpError, Period } from '../types';

function parsePeriod(raw: string | null): Period {
  const value = raw ?? 'daily';
  if (!isValidPeriod(value)) {
    throw new HttpError(400, 'period must be one of: daily, weekly, monthly, alltime');
  }
  return value;
}

export function registerReportRoutes(router: Router, leaderboard: LeaderboardService, scheduler: ReportScheduler): void {
  // On-demand: "the top players report for a specific period" from the requirements.
  router.get('/api/reports/top-players', async (req, res) => {
    const scope = req.query.get('scope') ?? 'global';
    const period = parsePeriod(req.query.get('period'));
    const limitRaw = Number(req.query.get('limit') ?? 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 10;
    sendJson(res, 200, leaderboard.getLeaderboard(scope, period, limit));
  });

  // The scheduler's archive of past auto-generated (and manually triggered) snapshots.
  router.get('/api/reports/history', async (req, res) => {
    const limitRaw = Number(req.query.get('limit') ?? 20);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 20;
    sendJson(res, 200, scheduler.history(limit));
  });

  router.post('/api/reports/generate', async (_req, res) => {
    sendJson(res, 201, scheduler.generate('manual'));
  });
}
