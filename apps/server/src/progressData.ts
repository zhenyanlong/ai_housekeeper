import { db } from './db.js';
import { APP_NAME } from '@housekeeper/shared';
import { CONFIG } from './config.js';
import { getActiveSseClientCount } from './events.js';

const startedAt = Date.now();

export function getProgressPayload(familyId: string) {
  function count(table: string) {
    return db.prepare('SELECT COUNT(*) AS c FROM ' + table + ' WHERE family_id = ?').get(familyId)?.c ?? 0;
  }
  return {
    project: { name: APP_NAME, webBundleVersion: CONFIG.webBundleVersion },
    runtimeHealth: {
      status: 'healthy', uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      database: 'SQLite WAL', activeSseClients: getActiveSseClientCount(familyId),
      stats: {
        familyCount: 1, userCount: count('family_members'), inventoryCount: count('inventory_items'),
        scheduleCount: count('schedules'), memoryCount: count('memories'), cronCount: count('cron_tasks'),
        totalTokens: db.prepare('SELECT SUM(total_tokens) AS c FROM usage_logs WHERE family_id = ?').get(familyId)?.c ?? 0,
      },
    },
  };
}
