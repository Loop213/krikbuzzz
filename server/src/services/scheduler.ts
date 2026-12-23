import { prisma } from '../db/prisma.js';
import { wsHub } from './wsHub.js';

let timer: NodeJS.Timeout | null = null;

export async function dispatchDueAnnouncements(): Promise<number> {
  const now = new Date();
  const due = await prisma.announcement.findMany({
    where: {
      status: 'scheduled',
      scheduledFor: { lte: now },
    },
  });

  let dispatched = 0;
  for (const ann of due) {
    const expiresAt = new Date(now.getTime() + ann.expiryMinutes * 60_000);
    const clientCount = wsHub.broadcastAll({
      type: 'announcement',
      id: ann.id,
      title: ann.title,
      message: ann.message,
      level: ann.type === 'warning' || ann.type === 'success' ? ann.type : 'info',
      expiresAt: expiresAt.toISOString(),
    });

    await prisma.announcement.update({
      where: { id: ann.id },
      data: {
        status: 'sent',
        sentAt: now,
        expiresAt,
        clientCount,
      },
    });
    dispatched += 1;
  }
  return dispatched;
}

export function startAnnouncementScheduler(): void {
  if (timer) return;
  timer = setInterval(() => {
    void dispatchDueAnnouncements().catch((err) => {
      console.error('[scheduler] announcement dispatch failed:', err);
    });
  }, 15_000);
  timer.unref?.();
}

export function stopAnnouncementScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
