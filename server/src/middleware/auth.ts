import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { AppError } from './errorHandler.js';

export type UserRole = 'fan' | 'moderator' | 'admin' | 'super_admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tokenVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  tv?: number;
}

export function normalizeRole(raw: string): UserRole {
  if (raw === 'super_admin') return 'super_admin';
  if (raw === 'admin') return 'admin';
  if (raw === 'moderator') return 'moderator';
  return 'fan';
}

export function signToken(user: AuthUser): string {
  const payload: TokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tv: user.tokenVersion,
  };
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export async function verifyTokenAndLoadUser(token: string): Promise<AuthUser> {
  let decoded: TokenPayload;
  try {
    decoded = jwt.verify(token, env.jwtSecret) as TokenPayload;
  } catch {
    throw new AppError(401, 'Invalid or expired authentication token', 'UNAUTHORIZED');
  }

  if (!decoded.sub) {
    throw new AppError(401, 'Invalid authentication token payload', 'UNAUTHORIZED');
  }

  // Always read authoritative role, ban status & tokenVersion from DB
  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isBanned: true,
      banReason: true,
      tokenVersion: true,
    },
  });

  if (!user) {
    throw new AppError(401, 'User account no longer exists', 'UNAUTHORIZED');
  }

  if (user.isBanned) {
    throw new AppError(403, user.banReason ? `Account banned: ${user.banReason}` : 'Account is banned', 'BANNED');
  }

  // Force logout check: invalidated if tokenVersion in DB was incremented
  const tokenTv = decoded.tv ?? 1;
  if (tokenTv !== user.tokenVersion) {
    throw new AppError(401, 'Session has been invalidated. Please sign in again.', 'SESSION_REVOKED');
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: normalizeRole(user.role),
    tokenVersion: user.tokenVersion,
  };
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(401, 'Authentication required', 'UNAUTHORIZED');
    }
    req.user = await verifyTokenAndLoadUser(token);
    next();
  } catch (err) {
    next(err);
  }
}

export function requireModerator(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
    return;
  }
  if (!['moderator', 'admin', 'super_admin'].includes(req.user.role)) {
    next(new AppError(403, 'Moderator or admin privileges required', 'FORBIDDEN'));
    return;
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
    return;
  }
  if (!['admin', 'super_admin'].includes(req.user.role)) {
    next(new AppError(403, 'Admin privileges required', 'FORBIDDEN'));
    return;
  }
  next();
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
    return;
  }
  if (req.user.role !== 'super_admin') {
    next(new AppError(403, 'Super admin privileges required', 'FORBIDDEN'));
    return;
  }
  next();
}
