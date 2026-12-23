import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { normalizeRole, requireAuth, signToken } from '../middleware/auth.js';

export const authRouter = Router();

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

function getClientIp(req: { headers: Record<string, unknown>; ip?: string }): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || '').slice(0, 64);
}

authRouter.post(
  '/auth/signup',
  asyncHandler(async (req, res) => {
    const parsed = signupSchema.parse(req.body);

    const existing = await prisma.user.findUnique({
      where: { email: parsed.email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(parsed.password, 10);
    const ip = getClientIp(req);

    // Public signup ALWAYS assigns role "fan", even if request body contains role: "admin"
    const user = await prisma.user.create({
      data: {
        email: parsed.email,
        name: parsed.name,
        passwordHash,
        role: 'fan',
        lastLoginAt: new Date(),
        lastLoginIp: ip || null,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        tokenVersion: true,
      },
    });

    await prisma.userSession
      .create({
        data: {
          userId: user.id,
          ipAddress: ip || null,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 200) || null,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
        },
      })
      .catch(() => {});

    const authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: 'fan' as const,
      tokenVersion: user.tokenVersion,
    };

    const token = signToken(authUser);
    res.status(201).json({
      token,
      user: { id: authUser.id, email: authUser.email, name: authUser.name, role: authUser.role },
    });
  })
);

authRouter.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({
      where: { email: parsed.email },
    });

    if (!user) {
      throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const matches = await bcrypt.compare(parsed.password, user.passwordHash);
    if (!matches) {
      throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (user.isBanned) {
      throw new AppError(403, user.banReason ? `Account banned: ${user.banReason}` : 'Account is banned', 'BANNED');
    }

    const ip = getClientIp(req);
    await prisma.user
      .update({
        where: { id: user.id },
        data: { lastLoginAt: new Date(), lastLoginIp: ip || null },
      })
      .catch(() => {});

    await prisma.userSession
      .create({
        data: {
          userId: user.id,
          ipAddress: ip || null,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 200) || null,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
        },
      })
      .catch(() => {});

    const role = normalizeRole(user.role);
    const authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role,
      tokenVersion: user.tokenVersion,
    };

    const token = signToken(authUser);
    res.json({
      token,
      user: { id: authUser.id, email: authUser.email, name: authUser.name, role: authUser.role },
    });
  })
);

authRouter.get('/auth/me', requireAuth, (req, res) => {
  res.json({
    user: {
      id: req.user!.id,
      email: req.user!.email,
      name: req.user!.name,
      role: req.user!.role,
    },
  });
});
