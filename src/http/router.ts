import { IncomingMessage, ServerResponse } from 'http';
import { TokenPayload } from '../auth/token';

export interface AppRequest extends IncomingMessage {
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
  user?: TokenPayload;
}

export type AppResponse = ServerResponse;

export type Handler = (req: AppRequest, res: AppResponse) => void | Promise<void>;

interface Route {
  method: string;
  regex: RegExp;
  paramNames: string[];
  handler: Handler;
}

/** A small path-to-regex router. No dependency needed for a handful of
 *  routes — this is the entire routing layer Express would otherwise
 *  provide. */
export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): void {
    const paramNames: string[] = [];
    const regexStr = pattern
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          paramNames.push(segment.slice(1));
          return '([^/]+)';
        }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    this.routes.push({ method, regex: new RegExp(`^${regexStr}$`), paramNames, handler });
  }

  get(pattern: string, handler: Handler): void {
    this.add('GET', pattern, handler);
  }

  post(pattern: string, handler: Handler): void {
    this.add('POST', pattern, handler);
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const m = route.regex.exec(pathname);
      if (m) {
        const params: Record<string, string> = {};
        route.paramNames.forEach((name, i) => {
          params[name] = decodeURIComponent(m[i + 1]);
        });
        return { handler: route.handler, params };
      }
    }
    return null;
  }
}
