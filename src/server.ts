import http from 'http';
import path from 'path';
import { Router, AppRequest } from './http/router';
import { readJsonBody } from './http/body';
import { serveStatic } from './http/static';
import { sendJson } from './http/respond';
import { SseHub } from './realtime/sseHub';
import { UserService } from './services/userService';
import { LeaderboardService } from './services/leaderboardService';
import { ReportScheduler } from './services/reportScheduler';
import { registerAuthRoutes } from './routes/authRoutes';
import { registerScoreRoutes } from './routes/scoreRoutes';
import { registerLeaderboardRoutes } from './routes/leaderboardRoutes';
import { registerReportRoutes } from './routes/reportRoutes';
import { loadState, scheduleSave, saveNow, PersistedState } from './store/persistence';
import { HttpError } from './types';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const REPORT_INTERVAL_MS = Number(process.env.REPORT_INTERVAL_MS) || 24 * 60 * 60 * 1000; // daily by default

// --- wire up services, restoring any previously saved state ---
const saved = loadState();

const users = new UserService(saved?.users ?? []);
const sse = new SseHub();
const leaderboard = new LeaderboardService(users, sse);
if (saved) leaderboard.restore(saved);

const scheduler = new ReportScheduler(leaderboard, REPORT_INTERVAL_MS, persistAll);
if (saved?.reports) scheduler.restore(saved.reports);

function persistAll(): void {
  const state: PersistedState = {
    users: users.all(),
    ...leaderboard.serialize(),
    reports: scheduler.serialize(),
  };
  scheduleSave(() => state);
}

// --- routes ---
const router = new Router();
registerAuthRoutes(router, users);
registerScoreRoutes(router, leaderboard);
registerLeaderboardRoutes(router, leaderboard);
registerReportRoutes(router, leaderboard, scheduler);

router.get('/api/health', async (_req, res) => {
  sendJson(res, 200, { status: 'ok', time: new Date().toISOString(), liveListeners: sse.clientCount });
});

router.get('/api/stream', async (_req, res) => {
  sse.subscribe(res);
});

function maybePersist(method: string): void {
  // GETs never mutate state, so only bother persisting after everything else.
  if (method !== 'GET') persistAll();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://localhost:${PORT}`);
    if (url.pathname.startsWith('/api/')) {
      const method = req.method || 'GET';
      const match = router.match(method, url.pathname);
      if (!match) {
        sendJson(res, 404, { error: `No route for ${method} ${url.pathname}` });
        return;
      }
      const appReq = req as AppRequest;
      appReq.params = match.params;
      appReq.query = url.searchParams;
      const contentType = req.headers['content-type'] || '';
      appReq.body = method !== 'GET' && contentType.includes('application/json') ? await readJsonBody(req) : {};
      await match.handler(appReq, res);
      maybePersist(method);
    } else {
      serveStatic(req, res, PUBLIC_DIR);
    }
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (status >= 500) console.error('[server] unhandled error:', err);
    sendJson(res, status, { error: message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Real-time Leaderboard System listening on http://0.0.0.0:${PORT}`);
  scheduler.start();
});

function shutdown(): void {
  console.log('\nShutting down, saving state...');
  scheduler.stop();
  saveNow({
    users: users.all(),
    ...leaderboard.serialize(),
    reports: scheduler.serialize(),
  });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
