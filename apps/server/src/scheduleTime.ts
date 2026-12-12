import type { RepeatRule } from '@housekeeper/shared';

// Store absolute instants in UTC. All wall-clock inputs and recurrence rules use
// current Beijing time (UTC+08:00), even if the host/container runs in UTC.
const HOUR = 3_600_000;
const OFFSET = 8 * HOUR;

function invalidSchedule(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

export function beijingDate(date = new Date()): Date {
  return new Date(date.getTime() + OFFSET);
}

export function formatBeijing(date: Date): string {
  if (!Number.isFinite(date.getTime())) return '待核对';
  return beijingDate(date).toISOString().slice(0, 16).replace('T', ' ');
}

export function normalizeDueAt(input: unknown): string {
  const match = typeof input === 'string' &&
    input.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/);
  if (!match) invalidSchedule('请填写有效的日程日期和时间');
  const [, day, hour = '00', minute = '00', second = '00', fraction = '', zone = '+08:00'] = match;
  const check = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== day) {
    invalidSchedule('日程日期不存在');
  }
  return new Date(day + 'T' + hour + ':' + minute + ':' + second + fraction + zone).toISOString();
}

export function normalizeRepeat(rule: unknown = 'none', interval: unknown = 1) {
  const rules: RepeatRule[] = ['none', 'daily', 'weekly', 'monthly', 'custom_days'];
  if (!rules.includes(rule as RepeatRule)) invalidSchedule('不支持的日程重复规则');
  if (typeof interval !== 'string' && typeof interval !== 'number') invalidSchedule('日程重复间隔应为整数');
  const repeatInterval = Number(interval);
  if (!Number.isSafeInteger(repeatInterval) || repeatInterval < 1 || repeatInterval > 3650) {
    invalidSchedule('重复间隔应为 1 到 3650 之间的整数');
  }
  return { repeatRule: rule as RepeatRule, repeatInterval };
}

// When a server was offline, send one catch-up notification and skip past
// occurrences. Retain the original day so Jan 31 -> Feb 28 -> Mar 31.
export function nextOccurrence(
  due: Date, now: Date, rule: RepeatRule, interval: number, anchorDay: number
): Date | null {
  if (rule === 'none') return null;
  if (rule !== 'monthly') {
    const period = interval * (rule === 'weekly' ? 7 : 1) * 24 * HOUR;
    const count = Math.floor((now.getTime() - due.getTime()) / period) + 1;
    return new Date(due.getTime() + Math.max(1, count) * period);
  }
  const start = beijingDate(due);
  const end = beijingDate(now);
  const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth();
  let count = Math.max(1, Math.floor(months / interval));
  for (;;) {
    const next = new Date(start);
    next.setUTCMonth(start.getUTCMonth() + count * interval + 1, 0);
    next.setUTCDate(Math.min(next.getUTCDate(), anchorDay));
    if (next > end) return new Date(next.getTime() - OFFSET);
    count++;
  }
}

// One parser for validation and execution. Support five-field numeric cron
// expressions with lists, ranges and steps, including both 0 and 7 for Sunday.
function parseCron(expr: string): Set<number>[] | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || expr.length > 256) return null;
  const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  const sets: Set<number>[] = [];
  for (const [index, field] of fields.entries()) {
    const [min, max] = bounds[index];
    const values = new Set<number>();
    for (const part of field.split(',')) {
      const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
      if (!match) return null;
      const [, first, last, every] = match;
      if (first === '*' && last) return null;
      const start = first === '*' ? min : Number(first);
      const end = last ? Number(last) : first === '*' || every ? max : start;
      const step = Number(every ?? 1);
      if (start < min || end > max || start > end || step < 1) return null;
      for (let value = start; value <= end; value += step) values.add(index === 4 && value === 7 ? 0 : value);
    }
    sets.push(values);
  }
  return sets;
}

export function isValidCron(expr: string): boolean {
  return typeof expr === 'string' && parseCron(expr) !== null;
}

export function matchesCron(expr: string, date: Date): boolean {
  const sets = parseCron(expr);
  if (!sets) return false;
  const local = beijingDate(date);
  const values = [local.getUTCMinutes(), local.getUTCHours(), local.getUTCDate(), local.getUTCMonth() + 1, local.getUTCDay()];
  return sets.every((set, i) => set.has(values[i]));
}
