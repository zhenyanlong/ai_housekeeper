import cron from 'node-cron';
import { db } from './db.js';
import { newId } from './config.js';
import { runTaskPrompt, runDreamingOrganizer } from './aiEngine.js';
import { broadcastFamilyEvent } from './events.js';
import { beijingDate, matchesCron, nextOccurrence, normalizeDueAt, normalizeRepeat } from './scheduleTime.js';

interface Notification {
  id: string;
  title: string;
  body: string;
  type: 'schedule' | 'cron';
}

function saveNotification(familyId: string, n: Notification, createdAt: string) {
  db.prepare(
    `INSERT INTO notifications (id, family_id, title, body, type, read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  ).run(n.id, familyId, n.title, n.body, n.type, createdAt);
}

const running = new Set<string>();

export async function runSingleCronTask(taskId: string): Promise<{ ok: boolean; result: string }> {
  const task = db.prepare('SELECT id, family_id, name, prompt FROM cron_tasks WHERE id = ?').get(taskId) as
    { id: string; family_id: string; name: string; prompt: string } | undefined;
  if (!task) return { ok: false, result: '未找到定时任务' };
  if (running.has(taskId)) return { ok: false, result: '此任务正在执行，请勿重复运行。' };

  running.add(taskId);
  try {
    const result = task.name === '夜间 Dreaming 记忆整理（23:00）'
      ? { ok: true, result: (await runDreamingOrganizer(task.family_id)).summary }
      : await runTaskPrompt(task.family_id, task.prompt);
    const now = new Date().toISOString();
    const notification: Notification = {
      id: newId('ntf'),
      title: result.ok ? task.name : task.name + '（未完成）',
      body: result.result.slice(0, 240),
      type: 'cron',
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare('UPDATE cron_tasks SET last_run_at = ?, last_result = ? WHERE id = ?')
        .run(now, result.result, taskId);
      if (!changed.changes) {
        db.exec('ROLLBACK');
        return { ok: false, result: '任务已被删除。' };
      }
      saveNotification(task.family_id, notification, now);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    broadcastFamilyEvent(task.family_id, 'notification', { ...notification });
    broadcastFamilyEvent(task.family_id, 'cron_updated', { id: taskId });
    return result;
  } finally {
    running.delete(taskId);
  }
}

interface PendingSchedule {
  id: string;
  family_id: string;
  title: string;
  assignee_name: string;
  due_at: string;
  repeat_rule: string;
  repeat_interval: number;
  repeat_anchor_day: number | null;
}

// Check all unnotified records, including pre-migration timestamps with an
// explicit offset. A UTC string comparison would skip those for several hours.
export function processDueSchedules(now = new Date()): number {
  const rows = db.prepare(
    `SELECT id, family_id, title, assignee_name, due_at, repeat_rule, repeat_interval, repeat_anchor_day
     FROM schedules WHERE status = 'pending' AND notified_at IS NULL`
  ).all() as unknown as PendingSchedule[];
  let count = 0;
  for (const row of rows) {
    let dueAt: string;
    let repeat;
    try {
      dueAt = normalizeDueAt(row.due_at);
      repeat = normalizeRepeat(row.repeat_rule, row.repeat_interval);
    } catch {
      console.warn('[scheduler] invalid legacy schedule:', row.id);
      continue;
    }
    const due = new Date(dueAt);
    if (due > now) continue;
    const anchorDay = row.repeat_anchor_day ?? beijingDate(due).getUTCDate();
    const nextDueAt = nextOccurrence(due, now, repeat.repeatRule, repeat.repeatInterval, anchorDay)?.toISOString() ?? null;
    const notification = {
      id: newId('ntf'),
      title: `家庭日程提醒（${row.assignee_name}）`,
      body: row.title,
      type: 'schedule' as const,
      scheduleId: row.id,
      dueAt,
      nextDueAt,
    };
    const stamp = now.toISOString();
    // Save before sending. A restart between commit and SSE delivery still
    // leaves an unread notification available in the family dashboard.
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare(
        `UPDATE schedules SET notified_at = ?, due_at = ?, repeat_anchor_day = ?
         WHERE id = ? AND due_at = ? AND status = 'pending' AND notified_at IS NULL`
      ).run(nextDueAt ? null : stamp, nextDueAt ?? dueAt,
        repeat.repeatRule === 'monthly' ? anchorDay : null, row.id, row.due_at);
      if (!changed.changes) {
        db.exec('ROLLBACK');
        continue;
      }
      saveNotification(row.family_id, notification, stamp);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    count++;
    broadcastFamilyEvent(row.family_id, 'notification', notification);
    broadcastFamilyEvent(row.family_id, 'schedule_updated', { id: row.id, dueAt: nextDueAt ?? dueAt });
  }
  return count;
}

export function startScheduler(): void {
  processDueSchedules();
  cron.schedule('* * * * *', () => {
    const now = new Date();
    try {
      processDueSchedules(now);
    } catch (error) {
      console.error('[scheduler] reminder error:', error);
    }
    const tasks = db.prepare('SELECT id, cron_expr, last_run_at FROM cron_tasks WHERE enabled = 1').all() as Array<{
      id: string; cron_expr: string; last_run_at: string | null;
    }>;
    for (const task of tasks) {
      if (!matchesCron(task.cron_expr, now) || task.last_run_at?.slice(0, 16) === now.toISOString().slice(0, 16)) continue;
      void runSingleCronTask(task.id).catch(error => console.error('[scheduler] cron task error:', task.id, error));
    }
  }, { timezone: 'Asia/Shanghai' });
}
