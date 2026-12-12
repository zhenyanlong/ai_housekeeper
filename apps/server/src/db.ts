import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APP_NAME } from '@housekeeper/shared';
import { normalizeDueAt } from './scheduleTime.js';
import { CONFIG, hashPassword, newId } from './config.js';
import { ensureFamilyRepo, syncFamilyMarkdownFiles } from './familyRepo.js';

fs.mkdirSync(CONFIG.dataDir, { recursive: true });
const dbPath = path.join(CONFIG.dataDir, 'housekeeper.db');

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      avatar_emoji TEXT NOT NULL DEFAULT '🙂',
      elder_mode INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS families (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      invite_code TEXT UNIQUE NOT NULL,
      deepseek_api_key_enc TEXT NOT NULL DEFAULT '',
      deepseek_base_url TEXT NOT NULL DEFAULT 'https://api.deepseek.com',
      default_model TEXT NOT NULL DEFAULT 'deepseek-flash',
      monthly_token_budget INTEGER NOT NULL DEFAULT 2000000,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS family_members (
      family_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      nickname TEXT NOT NULL DEFAULT '',
      joined_at TEXT NOT NULL,
      PRIMARY KEY (family_id, user_id),
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      active_family_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '日用品',
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT '件',
      location TEXT NOT NULL DEFAULT '未指定',
      expires_at TEXT,
      low_stock_threshold REAL NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '系统',
      updated_at TEXT NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      due_at TEXT NOT NULL,
      repeat_rule TEXT NOT NULL DEFAULT 'none',
      repeat_interval INTEGER NOT NULL DEFAULT 1,
      assignee_name TEXT NOT NULL DEFAULT '全家人',
      status TEXT NOT NULL DEFAULT 'pending',
      created_by TEXT NOT NULL DEFAULT '系统',
      created_at TEXT NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cron_expr TEXT NOT NULL,
      prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      last_result TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'family',
      owner_user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      family_id TEXT NOT NULL,
      role TEXT NOT NULL,
      sender_name TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      reasoning_content TEXT,
      tool_calls_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '家庭常识',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '手动记录',
      pinned INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (family_id) REFERENCES families(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS usage_logs (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'info',
      read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  const columns = db.prepare('PRAGMA table_info(schedules)').all();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!columns.some(c => c.name === 'notified_at')) {
      db.exec('ALTER TABLE schedules ADD COLUMN notified_at TEXT');
      const normalize = db.prepare('UPDATE schedules SET due_at = ? WHERE id = ?');
      for (const row of db.prepare('SELECT id,due_at FROM schedules').all()) {
        let due: string;
        try { due = normalizeDueAt(row.due_at); } catch { continue; }
        if (due !== row.due_at) normalize.run(due, row.id);
      }
    }
    if (!columns.some(c => c.name === 'repeat_anchor_day')) db.exec('ALTER TABLE schedules ADD COLUMN repeat_anchor_day INTEGER');
    db.exec(`CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status, due_at);
      CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id,created_at);
      CREATE INDEX IF NOT EXISTS usage_by_family ON usage_logs(family_id,created_at);`);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
    if (CONFIG.production && db.prepare("SELECT 1 FROM families WHERE id = 'fam_demo_home'").get()) {
      throw new Error('生产环境不能使用演示数据库，请指定独立 DATA_DIR');
    }
    if (CONFIG.production && !db.prepare('SELECT 1 FROM families LIMIT 1').get() &&
        (CONFIG.setupCode.trim().length < 20 || CONFIG.setupCode !== CONFIG.setupCode.trim())) {
      throw new Error('首次部署需设置至少 20 个字符且首尾无空白的 SETUP_CODE');
    }
    if (CONFIG.demo) seedDemoDataIfEmpty();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function seedDemoDataIfEmpty(): void {
  const countRow = db.prepare('SELECT COUNT(*) as c FROM families').get() as { c: number };
  if (countRow.c > 0) return;

  const now = new Date();
  const isoNow = now.toISOString();
  const addDays = (d: number) => new Date(now.getTime() + d * 86400_000).toISOString();
  const addHours = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();

  const familyId = 'fam_demo_home';
  const ownerId = 'usr_admin';
  const momId = 'usr_mom';

  db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, avatar_emoji, elder_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(ownerId, 'admin', '管理员（我）', hashPassword('123456'), '🧑‍💻', 0, isoNow);

  db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, avatar_emoji, elder_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(momId, 'mom', '妈妈', hashPassword('123456'), '👩', 1, isoNow);

  db.prepare(
    `INSERT INTO families (id, name, invite_code, deepseek_api_key_enc, deepseek_base_url, default_model, monthly_token_budget, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    familyId,
    '温馨小家',
    'HOME2026',
    '',
    CONFIG.defaultDeepSeekBaseUrl,
    CONFIG.defaultModel,
    2000000,
    isoNow
  );

  db.prepare(
    `INSERT INTO family_members (family_id, user_id, role, nickname, joined_at) VALUES (?, ?, ?, ?, ?)`
  ).run(familyId, ownerId, 'owner', '管理员', isoNow);
  db.prepare(
    `INSERT INTO family_members (family_id, user_id, role, nickname, joined_at) VALUES (?, ?, ?, ?, ?)`
  ).run(familyId, momId, 'member', '妈妈', isoNow);

  // Sample inventory items
  const items = [
    ['布洛芬缓释胶囊', '药品', 2, '盒', '客厅电视柜第二格药箱', addDays(180).slice(0, 10), 1, '成人退烧止痛，饭后服用'],
    ['净水器 RO 滤芯', '家电耗材', 1, '支', '阳台储物柜顶层', addDays(25).slice(0, 10), 1, '每6个月更换一次'],
    ['鲜牛奶 950ml', '食品', 1, '盒', '冰箱冷藏中层', addDays(3).slice(0, 10), 2, '临期预警演示，记得补货'],
    ['抽纸（大包）', '日用品', 1, '提', '卫生间壁柜', null, 2, '库存偏低，建议加入采购清单'],
  ] as const;

  for (const [name, category, qty, unit, loc, exp, low, notes] of items) {
    db.prepare(
      `INSERT INTO inventory_items
       (id, family_id, name, category, quantity, unit, location, expires_at, low_stock_threshold, notes, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(newId('inv'), familyId, name, category, qty, unit, loc, exp, low, notes, APP_NAME, isoNow);
  }

  // Sample schedules
  const schedules = [
    ['提醒爸妈测血压并记录', '早饭前静坐5分钟后测量', addHours(2), 'daily', 1, '爸妈'],
    ['社区医院常规体检复查', '带好医保卡与上次化验单，空腹', addDays(3), 'none', 1, '妈妈'],
    ['清洗空调滤网 & 检查净水滤芯', '换季保养计划', addDays(12), 'monthly', 3, '管理员（我）'],
  ] as const;

  for (const [title, desc, due, rule, interval, assignee] of schedules) {
    db.prepare(
      `INSERT INTO schedules
       (id, family_id, title, description, due_at, repeat_rule, repeat_interval, assignee_name, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).run(newId('sch'), familyId, title, desc, due, rule, interval, assignee, APP_NAME, isoNow);
  }

  // Sample cron tasks
  db.prepare(
    `INSERT INTO cron_tasks (id, family_id, name, cron_expr, prompt, enabled, last_run_at, last_result, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(
    newId('cron'),
    familyId,
    '每日家庭早报（07:30）',
    '30 7 * * *',
    '汇总今日家庭待办日程、临期或低库存家庭物资，并给出温馨的生活提醒。',
    isoNow,
    '今日早报：1) 近期有3项家庭日程待办；2) 鲜牛奶还有3天到期，抽纸库存偏低，建议今日顺路补货。',
    isoNow
  );

  db.prepare(
    `INSERT INTO cron_tasks (id, family_id, name, cron_expr, prompt, enabled, last_run_at, last_result, created_at)
     VALUES (?, ?, ?, ?, ?, 1, NULL, NULL, ?)`
  ).run(
    newId('cron'),
    familyId,
    '夜间 Dreaming 记忆整理（23:00）',
    '0 23 * * *',
    '整理今日家庭共享对话中的重要信息，提炼并归档至家庭长期记忆仓库。',
    isoNow
  );

  // Sample memories
  const memories = [
    ['健康与饮食', '家人饮食与过敏记录', '爸爸对虾蟹轻度过敏；妈妈控糖少盐，晚上不喝浓茶。', '初始化档案', 1],
    ['家庭设备', 'Wi-Fi 与门锁维护信息', '主卧路由器密码记在客厅抽屉手册；智能门锁约每8个月换一次8节5号电池。', '初始化档案', 1],
    ['紧急联系', '物业与社区医院电话', '小区24小时物业维修值班室在3号楼一楼；社区医院体检需提前一天预约。', '初始化档案', 0],
  ] as const;

  for (const [cat, title, content, source, pinned] of memories) {
    db.prepare(
      `INSERT INTO memories (id, family_id, category, title, content, source, pinned, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(newId('mem'), familyId, cat, title, content, source, pinned, isoNow);
  }

  // Default family conversation
  const convId = 'conv_family_main';
  db.prepare(
    `INSERT INTO conversations (id, family_id, scope, owner_user_id, title, created_at, updated_at)
     VALUES (?, ?, 'family', ?, '家庭管家总频道', ?, ?)`
  ).run(convId, familyId, ownerId, isoNow, isoNow);

  db.prepare(
    `INSERT INTO messages (id, conversation_id, family_id, role, sender_name, content, created_at)
     VALUES (?, ?, ?, 'assistant', ?, ?, ?)`
  ).run(
    newId('msg'),
    convId,
    familyId,
    APP_NAME,
    '嗨，我是小澜！这里是全家都能看到的共享频道。\n\n你可以对我说“买了3瓶洗洁精放厨房”“明天上午9点提醒妈妈去拿快递”或“记住钥匙放在玄关”。\n\n在私聊里，你可以查东西和看日程。需要写入家庭记录时，请回到共享频道。',
    isoNow
  );

  ensureFamilyRepo(familyId);
  syncFamilyMarkdownFiles(db, familyId);
}
