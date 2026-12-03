import { Router } from '../http/router';
import { sendJson } from '../http/respond';
import { LeaderboardService } from '../services/leaderboardService';
import { requireAuth } from '../auth/middleware';
import { HttpError } from '../types';
import { listGames } from '../config/games';

export function registerScoreRoutes(router: Router, leaderboard: LeaderboardService): void {
  router.post(
    '/api/scores',
    requireAuth(async (req, res) => {
      const { game, score } = req.body ?? {};
      if (typeof game !== 'string' || typeof score !== 'number') {
        throw new HttpError(400, 'game (string) and score (number) are required');
      }
      const result = leaderboard.submitScore(req.user!.sub, req.user!.username, game, score);
      sendJson(res, 201, result);
    })
  );

  router.get(
    '/api/history',
    requireAuth(async (req, res) => {
      const game = req.query.get('game') ?? undefined;
      const limitRaw = Number(req.query.get('limit') ?? '50');
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 50;
      sendJson(res, 200, leaderboard.getHistory(req.user!.sub, game, limit));
    })
  );

  router.get('/api/games', async (_req, res) => {
    sendJson(res, 200, listGames());
  });
}
