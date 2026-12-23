import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../db/prisma.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { requireAuth, signToken } from '../middleware/auth.js';

export const authRouter = Router();

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(80),
  // Note: intentionally NOT allowing role to be set via public signup
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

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

    // Public signup ALWAYS assigns role "fan", even if request body contains role: "admin"
    const user = await prisma.user.create({
      data: {
        email: parsed.email,
        name: parsed.name,
        passwordHash,
        role: 'fan',
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });

    const authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: 'fan' as const,
    };

    const token = signToken(authUser);
    res.status(201).json({ token, user: authUser });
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

    const authUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role === 'admin' ? ('admin' as const) : ('fan' as const),
    };

    const token = signToken(authUser);
    res.json({ token, user: authUser });
  })
);

authRouter.get('/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
