import { Router } from '../http/router';
import { sendJson } from '../http/respond';
import { UserService } from '../services/userService';
import { issueToken } from '../auth/token';
import { requireAuth } from '../auth/middleware';
import { HttpError } from '../types';

export function registerAuthRoutes(router: Router, users: UserService): void {
  router.post('/api/auth/register', async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string') {
      throw new HttpError(400, 'username and password are required strings');
    }
    const user = users.register(username, password);
    const token = issueToken(user.id, user.username);
    sendJson(res, 201, { token, user: { id: user.id, username: user.username } });
  });

  router.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string') {
      throw new HttpError(400, 'username and password are required strings');
    }
    const user = users.login(username, password);
    const token = issueToken(user.id, user.username);
    sendJson(res, 200, { token, user: { id: user.id, username: user.username } });
  });

  router.get(
    '/api/me',
    requireAuth(async (req, res) => {
      const user = users.getById(req.user!.sub);
      if (!user) throw new HttpError(404, 'User not found');
      sendJson(res, 200, { id: user.id, username: user.username, createdAt: user.createdAt });
    })
  );
}
