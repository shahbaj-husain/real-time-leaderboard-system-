import { AppRequest, AppResponse, Handler } from '../http/router';
import { verifyToken } from './token';
import { HttpError } from '../types';

export function requireAuth(handler: Handler): Handler {
  return async (req: AppRequest, res: AppResponse) => {
    const header = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    if (!token) throw new HttpError(401, 'Missing Authorization: Bearer <token> header');
    const payload = verifyToken(token);
    if (!payload) throw new HttpError(401, 'Invalid or expired token');
    req.user = payload;
    await handler(req, res);
  };
}
