import { prisma } from '../db/prisma.js';
import type { AuthUser } from '../middleware/auth.js';

export async function recordAudit(params: {
  actor: Pick<AuthUser, 'id' | 'email' | 'role'>;
  action: string;
  target: string;
  oldValue?: unknown;
  newValue?: unknown;
}): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        adminId: params.actor.id,
        adminEmail: params.actor.email,
        adminRole: params.actor.role,
        action: params.action,
        target: params.target,
        oldValue: params.oldValue !== undefined ? JSON.stringify(params.oldValue) : null,
        newValue: params.newValue !== undefined ? JSON.stringify(params.newValue) : null,
      },
    });
  } catch (err) {
    console.error('[audit] failed to record audit log:', err);
  }
}

export async function recordErrorLog(params: {
  route: string;
  method: string;
  statusCode: number;
  message: string;
}): Promise<void> {
  try {
    // Strip potential secrets from message
    const safeMsg = params.message
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
      .replace(/(key=|password=|DATABASE_URL=)[^\s&"']+/gi, '$1[REDACTED]')
      .slice(0, 500);
    await prisma.errorLog.create({
      data: {
        route: params.route.slice(0, 200),
        method: params.method.slice(0, 16),
        statusCode: params.statusCode,
        message: safeMsg,
      },
    });
  } catch {
    // never crash error handler while logging error
  }
}

export async function raiseAdminAlert(params: {
  kind: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
}): Promise<void> {
  try {
    await prisma.adminAlert.create({
      data: {
        kind: params.kind,
        severity: params.severity,
        title: params.title.slice(0, 140),
        message: params.message.slice(0, 500),
      },
    });
  } catch {
    // non-fatal
  }
}

export async function raiseSuspiciousFlag(params: {
  userId: string;
  reason: string;
  severity?: 'low' | 'medium' | 'high';
}): Promise<void> {
  try {
    // Deduplicate identical uncleared flags within the last 5 minutes
    const recent = await prisma.suspiciousFlag.findFirst({
      where: {
        userId: params.userId,
        reason: params.reason,
        cleared: false,
        createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
      },
    });
    if (recent) return;

    await prisma.suspiciousFlag.create({
      data: {
        userId: params.userId,
        reason: params.reason,
        severity: params.severity || 'medium',
      },
    });
  } catch {
    // non-fatal
  }
}
