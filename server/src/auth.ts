import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { one } from './db.js';
import { HttpError } from './errors.js';
import { can, type Permission, type Role } from './permissions.js';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: Role;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const COOKIE_NAME = 'lmp_session';

export function issueSession(res: Response, userId: number) {
  const token = jwt.sign({ sub: String(userId) }, config.jwtSecret, { expiresIn: `${config.sessionHours}h` });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionHours * 3600 * 1000,
    path: '/',
  });
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

/** Loads the signed-in user from the session cookie (or a Bearer token); rejects with 401 otherwise. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = req.cookies?.[COOKIE_NAME] ?? (header?.startsWith('Bearer ') ? header.slice(7) : undefined);
  if (!token) return next(new HttpError(401, 'Please sign in'));
  let userId: number;
  try {
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    userId = Number(payload.sub);
  } catch {
    return next(new HttpError(401, 'Your session has expired, please sign in again'));
  }
  const user = await one<AuthUser & { active: boolean }>('SELECT id, name, email, role, active FROM users WHERE id = $1', [userId]);
  if (!user || !user.active) return next(new HttpError(401, 'Account is disabled'));
  req.user = { id: user.id, name: user.name, email: user.email, role: user.role };
  next();
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Please sign in'));
    if (!can(req.user.role, permission)) return next(new HttpError(403, 'Your role is not allowed to do this'));
    next();
  };
}
