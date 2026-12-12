import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import { APP_NAME } from '@housekeeper/shared';
import { applyPolicy, bootstrap, inviteCode as generateInviteCode, validSetupCode, setCookie } from './httpPolicy.js';
import { normalizeDueAt, normalizeRepeat, isValidCron } from './scheduleTime.js';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import { CONFIG, trustedBaseUrl, encryptSecret, hashPassword, newId, verifyPassword } from './config.js';
import { db, initDatabase } from './db.js';
import { createSession, getAuthFromRequest, getUserFamilies, requireAuth } from './auth.js';
import {
  buildFamilyBackupJson,
  ensureFamilyRepo,
  listFamilyRepoFiles,
  readFamilyRepoTextFile,
  syncFamilyMarkdownFiles,
} from './familyRepo.js';
import {
  getFamilyAiConfig, monthStartUtc,
  runDreamingOrganizer,
  runHousekeeperAgent,
  verifyDeepSeekKey,
} from './aiEngine.js';
import { addSseClient, endSessionEvents, broadcastFamilyEvent, removeSseClient } from './events.js';
import { runSingleCronTask, startScheduler } from './scheduler.js';
import { getProgressPayload } from './progressData.js';

initDatabase();
startScheduler();

const app = Fastify({ logger: false, trustProxy: CONFIG.production ? 'loopback' : false });
applyPolicy(app);

await app.register(multipart, {
  limits: { fileSize: 12 * 1024 * 1024 },
});

// ==================== Public & System Endpoints ====================

app.get('/api/health', async () => ({
  ok: true,
  service: 'ai-housekeeper-server',
  version: CONFIG.webBundleVersion,
  now: new Date().toISOString(),
}));

app.get('/api/bootstrap', async () => bootstrap());

app.get('/api/progress', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (ctx) return getProgressPayload(ctx.activeFamilyId);
});

app.get('/api/ota/manifest', async () => ({
  webBundleVersion: CONFIG.webBundleVersion,
  minShellVersion: '0.2.0',
  changelog: '点顶部调色盘或前往「家庭」中的「主题配色」，即可切换森野绿和海盐蓝。配色和鲸鱼娘立绘分别保存在本机。',
  webBundleUrl: '/',
}));

app.post('/api/auth/logout', async (req, reply) => {
  const ctx = getAuthFromRequest(req);
  if (ctx) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(ctx.token);
    endSessionEvents(ctx.token);
  }
  setCookie(reply, '');
  return {ok:true};
});

// ==================== Auth Endpoints ====================

app.post('/api/auth/login', async (req, reply) => {
  const body = (req.body || {}) as { username?: string; password?: string };
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) {
    return reply.code(400).send({ error: '请输入用户名和密码' });
  }

  const user = db
    .prepare('SELECT id, username, display_name, password_hash, avatar_emoji, elder_mode FROM users WHERE username = ?')
    .get(username) as
    | {
        id: string;
        username: string;
        display_name: string;
        password_hash: string;
        avatar_emoji: string;
        elder_mode: number;
      }
    | undefined;

  if (!user || !verifyPassword(password, user.password_hash)) {
    return reply.code(401).send({ error: '用户名或密码错误' });
  }

  if (!user.password_hash.startsWith('s1:')) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
  }
  const families = getUserFamilies(user.id);
  if (families.length === 0) {
    return reply.code(403).send({ error: '该账号尚未加入任何家庭' });
  }

  const token = createSession(user.id, families[0].id);
  setCookie(reply, token);
  return {
    token: 'session',
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      avatarEmoji: user.avatar_emoji,
      elderMode: Boolean(user.elder_mode),
    },
    activeFamilyId: families[0].id,
    families,
  };
});

app.post('/api/auth/register', async (req, reply) => {
  const body = (req.body || {}) as {
    username?: string;
    password?: string;
    displayName?: string;
    inviteCode?: string;
    setupCode?: string;
    familyName?: string;
    elderMode?: boolean;
  };
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const displayName = String(body.displayName || username).trim();
  const inviteCode = String(body.inviteCode || '').trim().toUpperCase();
  const familyName = String(body.familyName || `${displayName}的家`).trim();

  if (!username || username.length > 64 || password.length < 10 || password.length > 256 ||
      displayName.length > 64 || familyName.length > 80) {
    return reply.code(400).send({ error: '用户名须为 1–64 个字符，密码须为 10–256 个字符，请检查昵称和家庭名称长度' });
  }
  if (!inviteCode && !validSetupCode(body.setupCode)) {
    return reply.code(403).send({ error: '请检查首次初始化码，或使用已有家庭的邀请码' });
  }

  const dup = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (dup) {
    return reply.code(409).send({ error: '该用户名已被使用' });
  }

  const now = new Date().toISOString();
  const userId = newId('usr');
  db.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, avatar_emoji, elder_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(userId, username, displayName, hashPassword(password), body.elderMode ? '👵' : '😊', body.elderMode ? 1 : 0, now);

  let familyId = '';
  let role: 'owner' | 'member' = 'member';

  if (inviteCode) {
    const fam = db.prepare('SELECT id FROM families WHERE invite_code = ?').get(inviteCode) as
      | { id: string }
      | undefined;
    if (!fam) {
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
      return reply.code(404).send({ error: '家庭邀请码无效' });
    }
    familyId = fam.id;
  } else {
    familyId = newId('fam');
    role = 'owner';
    const newCode = generateInviteCode();
    db.prepare(
      `INSERT INTO families (id, name, invite_code, deepseek_api_key_enc, deepseek_base_url, default_model, monthly_token_budget, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 2000000, ?)`
    ).run(
      familyId,
      familyName,
      newCode,
      encryptSecret(CONFIG.defaultDeepSeekApiKey),
      CONFIG.defaultDeepSeekBaseUrl,
      CONFIG.defaultModel,
      now
    );
    ensureFamilyRepo(familyId);
    db.prepare(
      `INSERT INTO conversations (id, family_id, scope, owner_user_id, title, created_at, updated_at)
       VALUES (?, ?, 'family', ?, '家庭管家总频道', ?, ?)`
    ).run(newId('conv'), familyId, userId, now, now);
    syncFamilyMarkdownFiles(db, familyId);
  }

  db.prepare(
    `INSERT INTO family_members (family_id, user_id, role, nickname, joined_at) VALUES (?, ?, ?, ?, ?)`
  ).run(familyId, userId, role, displayName, now);

  const token = createSession(userId, familyId);
  setCookie(reply, token);
  return {
    token: 'session',
    user: {
      id: userId,
      username,
      displayName,
      avatarEmoji: body.elderMode ? '👵' : '😊',
      elderMode: Boolean(body.elderMode),
    },
    activeFamilyId: familyId,
    families: getUserFamilies(userId),
  };
});

app.get('/api/me', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  return {
    user: ctx.user,
    localOnly: CONFIG.localOnly,
    activeFamilyId: ctx.activeFamilyId,
    activeRole: ctx.activeRole,
    families: getUserFamilies(ctx.user.id),
  };
});

app.patch('/api/me/preferences', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const body = (req.body || {}) as { elderMode?: boolean; displayName?: string };
  if (typeof body.elderMode === 'boolean') {
    db.prepare('UPDATE users SET elder_mode = ? WHERE id = ?').run(body.elderMode ? 1 : 0, ctx.user.id);
  }
  if (body.displayName && body.displayName.trim()) {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(body.displayName.trim(), ctx.user.id);
  }
  return { ok: true };
});

// ==================== Multi-Family Management ====================

app.post('/api/families', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const body = (req.body || {}) as { name?: string };
  const name = String(body.name || '').trim();
  if (!name) return reply.code(400).send({ error: '请输入新家庭名称' });

  const now = new Date().toISOString();
  const familyId = newId('fam');
  const inviteCode = generateInviteCode();

  db.prepare(
    `INSERT INTO families (id, name, invite_code, deepseek_api_key_enc, deepseek_base_url, default_model, monthly_token_budget, created_at)
     VALUES (?, ?, ?, '', ?, ?, 2000000, ?)`
  ).run(familyId, name, inviteCode, CONFIG.defaultDeepSeekBaseUrl, CONFIG.defaultModel, now);

  db.prepare(
    `INSERT INTO family_members (family_id, user_id, role, nickname, joined_at) VALUES (?, ?, 'owner', ?, ?)`
  ).run(familyId, ctx.user.id, ctx.user.displayName, now);

  db.prepare(
    `INSERT INTO conversations (id, family_id, scope, owner_user_id, title, created_at, updated_at)
     VALUES (?, ?, 'family', ?, '家庭管家总频道', ?, ?)`
  ).run(newId('conv'), familyId, ctx.user.id, now, now);

  endSessionEvents(ctx.token);
  db.prepare('UPDATE sessions SET active_family_id = ? WHERE token = ?').run(familyId, ctx.token);
  ensureFamilyRepo(familyId);
  syncFamilyMarkdownFiles(db, familyId);

  return {
    activeFamilyId: familyId,
    families: getUserFamilies(ctx.user.id),
  };
});

app.post('/api/families/join', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const body = (req.body || {}) as { inviteCode?: string };
  const code = String(body.inviteCode || '').trim().toUpperCase();
  const fam = db.prepare('SELECT id FROM families WHERE invite_code = ?').get(code) as
    | { id: string }
    | undefined;
  if (!fam) return reply.code(404).send({ error: '邀请码无效' });

  const exists = db
    .prepare('SELECT 1 FROM family_members WHERE family_id = ? AND user_id = ?')
    .get(fam.id, ctx.user.id);
  if (!exists) {
    db.prepare(
      `INSERT INTO family_members (family_id, user_id, role, nickname, joined_at) VALUES (?, ?, 'member', ?, ?)`
    ).run(fam.id, ctx.user.id, ctx.user.displayName, new Date().toISOString());
  }
  endSessionEvents(ctx.token);
  db.prepare('UPDATE sessions SET active_family_id = ? WHERE token = ?').run(fam.id, ctx.token);
  return { activeFamilyId: fam.id, families: getUserFamilies(ctx.user.id) };
});

app.post('/api/families/switch', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const body = (req.body || {}) as { familyId?: string };
  const famId = String(body.familyId || '');
  const member = db
    .prepare('SELECT role FROM family_members WHERE family_id = ? AND user_id = ?')
    .get(famId, ctx.user.id);
  if (!member) return reply.code(403).send({ error: '您不是该家庭成员' });

  endSessionEvents(ctx.token);
  db.prepare('UPDATE sessions SET active_family_id = ? WHERE token = ?').run(famId, ctx.token);
  return { ok: true, activeFamilyId: famId };
});

// ==================== OSTA Family Home Dashboard ====================

app.get('/api/family/dashboard', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const fid = ctx.activeFamilyId;

  const upcomingSchedules = db
    .prepare(
      `SELECT id, family_id as familyId, title, description, due_at as dueAt, repeat_rule as repeatRule,
              repeat_interval as repeatInterval, notified_at as notifiedAt, assignee_name as assigneeName, status, created_by as createdBy, created_at as createdAt
       FROM schedules WHERE family_id = ? AND status = 'pending' ORDER BY due_at ASC LIMIT 6`
    )
    .all(fid);

  const alertInventory = db
    .prepare(
      `SELECT id, family_id as familyId, name, category, quantity, unit, location, expires_at as expiresAt,
              low_stock_threshold as lowStockThreshold, notes, updated_by as updatedBy, updated_at as updatedAt
       FROM inventory_items
       WHERE family_id = ? AND (quantity <= low_stock_threshold OR (expires_at IS NOT NULL AND expires_at <= date('now', '+14 days')))
       ORDER BY expires_at ASC LIMIT 8`
    )
    .all(fid);

  const pinnedMemories = db
    .prepare(
      `SELECT id, family_id as familyId, category, title, content, source, pinned, updated_at as updatedAt
       FROM memories WHERE family_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 5`
    )
    .all(fid);

  const latestCron = db
    .prepare(
      `SELECT id, name, cron_expr as cronExpr, last_run_at as lastRunAt, last_result as lastResult
       FROM cron_tasks WHERE family_id = ? AND last_result IS NOT NULL ORDER BY last_run_at DESC LIMIT 1`
    )
    .get(fid);

  const members = db
    .prepare(
      `SELECT u.id, u.username, u.display_name as displayName, u.avatar_emoji as avatarEmoji, fm.role
       FROM family_members fm JOIN users u ON u.id = fm.user_id WHERE fm.family_id = ?`
    )
    .all(fid);

  const monthUsage = db
    .prepare(
      `SELECT COALESCE(SUM(total_tokens), 0) as totalTokens, COUNT(*) as callCount
       FROM usage_logs WHERE family_id = ? AND created_at >= ?`
    )
    .get(fid, monthStartUtc()) as { totalTokens: number; callCount: number };

  const notifications = db
    .prepare(
      `SELECT id, title, body, type, read, created_at as createdAt
       FROM notifications WHERE family_id = ? ORDER BY created_at DESC LIMIT 10`
    )
    .all(fid);

  return {
    upcomingSchedules,
    alertInventory,
    pinnedMemories,
    latestCron: latestCron || null,
    members,
    monthUsage,
    notifications,
  };
});

// ==================== Shared Family API Settings & Repo ====================

app.patch('/api/family/settings', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  if (ctx.activeRole !== 'owner') {
    return reply.code(403).send({ error: '仅家庭户主/管理员可修改家庭共享 API 设置' });
  }
  const body = (req.body || {}) as {
    name?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    deepseekBaseUrl?: string;
    defaultModel?: string;
    monthlyTokenBudget?: number;
  };

  if (CONFIG.localOnly && (body.apiKey || body.defaultModel || body.deepseekBaseUrl)) {
    return reply.code(403).send({error:'此服务仅使用本地规则，已关闭外部模型'});
  }
  if (body.deepseekBaseUrl !== undefined) trustedBaseUrl(body.deepseekBaseUrl);
  if (body.defaultModel && ![CONFIG.defaultModel, 'deepseek-flash', 'deepseek-v4-pro'].includes(body.defaultModel)) {
    return reply.code(400).send({error:'模型不受支持'});
  }
  if (body.name && body.name.trim()) {
    db.prepare('UPDATE families SET name = ? WHERE id = ?').run(body.name.trim(), ctx.activeFamilyId);
  }
  if (body.clearApiKey) {
    db.prepare("UPDATE families SET deepseek_api_key_enc = '' WHERE id = ?").run(ctx.activeFamilyId);
  } else if (body.apiKey && body.apiKey.trim()) {
    db.prepare('UPDATE families SET deepseek_api_key_enc = ? WHERE id = ?').run(
      encryptSecret(body.apiKey.trim()),
      ctx.activeFamilyId
    );
  }
  if (body.deepseekBaseUrl && body.deepseekBaseUrl.trim()) {
    db.prepare('UPDATE families SET deepseek_base_url = ? WHERE id = ?').run(
      trustedBaseUrl(body.deepseekBaseUrl),
      ctx.activeFamilyId
    );
  }
  if (body.defaultModel && body.defaultModel.trim()) {
    db.prepare('UPDATE families SET default_model = ? WHERE id = ?').run(
      body.defaultModel.trim(),
      ctx.activeFamilyId
    );
  }
  if (typeof body.monthlyTokenBudget === 'number' && body.monthlyTokenBudget > 0) {
    db.prepare('UPDATE families SET monthly_token_budget = ? WHERE id = ?').run(
      Math.floor(body.monthlyTokenBudget),
      ctx.activeFamilyId
    );
  }

  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  return { ok: true, families: getUserFamilies(ctx.user.id) };
});

app.post('/api/family/verify-key', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  if (ctx.activeRole !== 'owner') return reply.code(403).send({error:'仅户主可验证密钥'});
  if (CONFIG.localOnly) return reply.code(403).send({error:'已关闭外部模型'});
  const body = (req.body || {}) as { apiKey?: string; baseUrl?: string };
  const baseUrl = trustedBaseUrl(body.baseUrl);
  const keyToTest = body.apiKey?.trim() || getFamilyAiConfig(ctx.activeFamilyId)?.apiKey || '';
  if (!keyToTest) return reply.code(400).send({ ok: false, error: '请先输入或保存 DeepSeek API Key' });
  return await verifyDeepSeekKey(baseUrl, keyToTest);
});

app.get('/api/family/repo/files', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  return { files: listFamilyRepoFiles(ctx.activeFamilyId).filter(file =>
    ctx.activeRole === 'owner' || !file.relativePath.startsWith('exports/')) };
});

app.get('/api/family/repo/file', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rel = String((req.query as Record<string, string>)?.path || '');
  if (ctx.activeRole !== 'owner' && !rel.startsWith('memory/')) return reply.code(403).send({error:'仅户主可读取备份'});
  const content = readFamilyRepoTextFile(ctx.activeFamilyId, rel);
  if (content === null) return reply.code(404).send({ error: '文件不存在' });
  return { path: rel, content };
});

app.post('/api/family/repo/export', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  if (ctx.activeRole !== 'owner') return reply.code(403).send({error:'仅户主可导出家庭备份'});
  const backup = buildFamilyBackupJson(db, ctx.activeFamilyId);
  return backup;
});

// ==================== Inventory CRUD ====================

function validInventory(b: Record<string, unknown>) {
  for (const key of ['quantity','lowStockThreshold']) {
    if (b[key] !== undefined && (!Number.isFinite(b[key]) || Number(b[key]) < 0)) return false;
  }
  if (b.name !== undefined && !String(b.name || '').trim()) return false;
  if (b.expiresAt) {
    const day = String(b.expiresAt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0,10) !== day) return false;
  }
  return true;
}

app.get('/api/inventory', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rows = db
    .prepare(
      `SELECT id, family_id as familyId, name, category, quantity, unit, location,
              expires_at as expiresAt, low_stock_threshold as lowStockThreshold, notes,
              updated_by as updatedBy, updated_at as updatedAt
       FROM inventory_items WHERE family_id = ? ORDER BY updated_at DESC`
    )
    .all(ctx.activeFamilyId);
  return { items: rows };
});

app.post('/api/inventory', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const b = (req.body || {}) as Record<string, unknown>;
  const name = String(b.name || '').trim();
  if (!name) return reply.code(400).send({ error: '物品名称不能为空' });
  if (!validInventory(b)) return reply.code(400).send({error:'请检查数量、库存下限和有效期'});
  const id = newId('inv');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO inventory_items
     (id, family_id, name, category, quantity, unit, location, expires_at, low_stock_threshold, notes, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    ctx.activeFamilyId,
    name,
    String(b.category || '日用品'),
    Number(b.quantity ?? 1),
    String(b.unit || '件'),
    String(b.location || '未指定'),
    b.expiresAt ? String(b.expiresAt) : null,
    Number(b.lowStockThreshold ?? 1),
    String(b.notes || ''),
    ctx.user.displayName,
    now
  );
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'inventory_updated', { id, name });
  return { ok: true, id };
});

app.patch('/api/inventory/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const b = (req.body || {}) as Record<string, unknown>;
  if (!validInventory(b)) return reply.code(400).send({error:'请检查数量、库存下限和有效期'});
  const existing = db
    .prepare('SELECT id FROM inventory_items WHERE id = ? AND family_id = ?')
    .get(id, ctx.activeFamilyId);
  if (!existing) return reply.code(404).send({ error: '物品不存在' });

  db.prepare(
    `UPDATE inventory_items
     SET name = COALESCE(?, name),
         category = COALESCE(?, category),
         quantity = COALESCE(?, quantity),
         unit = COALESCE(?, unit),
         location = COALESCE(?, location),
         expires_at = CASE WHEN ? THEN ? ELSE expires_at END,
         low_stock_threshold = COALESCE(?, low_stock_threshold),
         notes = COALESCE(?, notes),
         updated_by = ?,
         updated_at = ?
     WHERE id = ? AND family_id = ?`
  ).run(
    b.name !== undefined ? String(b.name) : null,
    b.category !== undefined ? String(b.category) : null,
    b.quantity !== undefined ? Number(b.quantity) : null,
    b.unit !== undefined ? String(b.unit) : null,
    b.location !== undefined ? String(b.location) : null,
    b.expiresAt === undefined ? 0 : 1,
    b.expiresAt ? String(b.expiresAt) : null,
    b.lowStockThreshold !== undefined ? Number(b.lowStockThreshold) : null,
    b.notes !== undefined ? String(b.notes) : null,
    ctx.user.displayName,
    new Date().toISOString(),
    id,
    ctx.activeFamilyId
  );
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'inventory_updated', { id });
  return { ok: true };
});

app.delete('/api/inventory/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  db.prepare('DELETE FROM inventory_items WHERE id = ? AND family_id = ?').run(id, ctx.activeFamilyId);
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'inventory_updated', { id, deleted: true });
  return { ok: true };
});

// ==================== Schedules & Reminders CRUD ====================

app.get('/api/schedules', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rows = db
    .prepare(
      `SELECT id, family_id as familyId, title, description, due_at as dueAt, repeat_rule as repeatRule,
              repeat_interval as repeatInterval, notified_at as notifiedAt, assignee_name as assigneeName, status,
              created_by as createdBy, created_at as createdAt
       FROM schedules WHERE family_id = ? ORDER BY status ASC, due_at ASC`
    )
    .all(ctx.activeFamilyId);
  return { schedules: rows };
});

app.post('/api/schedules', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const b = (req.body || {}) as Record<string, unknown>;
  const title = String(b.title || '').trim();
  if (!title) return reply.code(400).send({ error: '日程标题不能为空' });
  const id = newId('sch');
  const dueAt = normalizeDueAt(b.dueAt ?? new Date(Date.now() + 3600_000).toISOString());
  const {repeatRule, repeatInterval} = normalizeRepeat(b.repeatRule, b.repeatInterval);
  db.prepare(
    `INSERT INTO schedules
     (id, family_id, title, description, due_at, repeat_rule, repeat_interval, assignee_name, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    id,
    ctx.activeFamilyId,
    title,
    String(b.description || ''),
    dueAt,
    repeatRule,
    repeatInterval,
    String(b.assigneeName || '全家人'),
    ctx.user.displayName,
    new Date().toISOString()
  );
  broadcastFamilyEvent(ctx.activeFamilyId, 'schedule_updated', { id, title, dueAt });
  return { ok: true, id };
});

app.patch('/api/schedules/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const b = (req.body || {}) as Record<string, unknown>;
  const prev = db.prepare('SELECT * FROM schedules WHERE id = ? AND family_id = ?').get(id, ctx.activeFamilyId);
  if (!prev) return reply.code(404).send({error:'日程不存在'});
  const status = String(b.status ?? prev.status);
  const title = String(b.title ?? prev.title).trim();
  if (!['done', 'pending'].includes(status) || !title) return reply.code(400).send({error:'日程状态或标题不正确'});
  const due = normalizeDueAt(b.dueAt ?? prev.due_at);
  const rule = normalizeRepeat(b.repeatRule ?? prev.repeat_rule, b.repeatInterval ?? prev.repeat_interval);
  const resetDay = due !== prev.due_at || rule.repeatRule !== prev.repeat_rule;
  const resetAlert = resetDay || (prev.status === 'done' && status === 'pending');
  db.prepare(
    `UPDATE schedules SET status = ?, title = ?, due_at = ?, repeat_rule = ?, repeat_interval = ?,
       repeat_anchor_day = ?, notified_at = ?, description = ?, assignee_name = ?
     WHERE id = ? AND family_id = ?`
  ).run(status, title, due, rule.repeatRule, rule.repeatInterval, resetDay ? null : prev.repeat_anchor_day,
    resetAlert ? null : prev.notified_at, String(b.description ?? prev.description), String(b.assigneeName ?? prev.assignee_name),
    id, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'schedule_updated', { id });
  return { ok: true };
});

app.delete('/api/schedules/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  db.prepare('DELETE FROM schedules WHERE id = ? AND family_id = ?').run(id, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'schedule_updated', { id, deleted: true });
  return { ok: true };
});

// ==================== Cron AI Tasks ====================

app.get('/api/cron-tasks', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rows = db
    .prepare(
      `SELECT id, family_id as familyId, name, cron_expr as cronExpr, prompt, enabled,
              last_run_at as lastRunAt, last_result as lastResult, created_at as createdAt
       FROM cron_tasks WHERE family_id = ? ORDER BY created_at DESC`
    )
    .all(ctx.activeFamilyId) as Array<Record<string, unknown>>;
  return { tasks: rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) })) };
});

app.post('/api/cron-tasks', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const b = (req.body || {}) as { name?: string; cronExpr?: string; prompt?: string };
  const name = String(b.name || '').trim();
  const cronExpr = String(b.cronExpr || '30 7 * * *').trim();
  const prompt = String(b.prompt || '').trim();
  if (!name || !prompt) return reply.code(400).send({ error: '任务名称与指令不能为空' });
  if (!isValidCron(cronExpr)) return reply.code(400).send({error:'请使用有效的五段 Cron 表达式'});
  const id = newId('cron');
  db.prepare(
    `INSERT INTO cron_tasks (id, family_id, name, cron_expr, prompt, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  ).run(id, ctx.activeFamilyId, name, cronExpr, prompt, new Date().toISOString());
  broadcastFamilyEvent(ctx.activeFamilyId, 'cron_updated', { id });
  return { ok: true, id };
});

app.patch('/api/cron-tasks/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const b = (req.body || {}) as { enabled?: boolean };
  if (typeof b.enabled === 'boolean') {
    db.prepare('UPDATE cron_tasks SET enabled = ? WHERE id = ? AND family_id = ?').run(
      b.enabled ? 1 : 0,
      id,
      ctx.activeFamilyId
    );
  }
  return { ok: true };
});

app.post('/api/cron-tasks/:id/run', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const own = db.prepare('SELECT id FROM cron_tasks WHERE id = ? AND family_id = ?').get(id, ctx.activeFamilyId);
  if (!own) return reply.code(404).send({ error: '定时任务不存在' });
  return await runSingleCronTask(id);
});

app.delete('/api/cron-tasks/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  db.prepare('DELETE FROM cron_tasks WHERE id = ? AND family_id = ?').run(id, ctx.activeFamilyId);
  return { ok: true };
});

// ==================== Family Memories & Dreaming ====================

app.get('/api/memories', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rows = db
    .prepare(
      `SELECT id, family_id as familyId, category, title, content, source, pinned, updated_at as updatedAt
       FROM memories WHERE family_id = ? ORDER BY pinned DESC, updated_at DESC`
    )
    .all(ctx.activeFamilyId) as Array<Record<string, unknown>>;
  return { memories: rows.map((r) => ({ ...r, pinned: Boolean(r.pinned) })) };
});

app.post('/api/memories', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const b = (req.body || {}) as { category?: string; title?: string; content?: string; pinned?: boolean };
  const title = String(b.title || '').trim();
  const content = String(b.content || '').trim();
  if (!title || !content) return reply.code(400).send({ error: '标题和内容不能为空' });
  const id = newId('mem');
  db.prepare(
    `INSERT INTO memories (id, family_id, category, title, content, source, pinned, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    ctx.activeFamilyId,
    String(b.category || '家庭记录'),
    title,
    content,
    `手动记录（${ctx.user.displayName}）`,
    b.pinned ? 1 : 0,
    new Date().toISOString()
  );
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  broadcastFamilyEvent(ctx.activeFamilyId, 'memory_updated', { id, title });
  return { ok: true, id };
});

app.delete('/api/memories/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  db.prepare('DELETE FROM memories WHERE id = ? AND family_id = ?').run(id, ctx.activeFamilyId);
  syncFamilyMarkdownFiles(db, ctx.activeFamilyId);
  return { ok: true };
});

app.post('/api/memories/dreaming', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  return await runDreamingOrganizer(ctx.activeFamilyId);
});

// ==================== Conversations & AI Chat ====================

app.get('/api/conversations', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const rows = db
    .prepare(
      `SELECT id, family_id as familyId, scope, owner_user_id as ownerUserId, title,
              created_at as createdAt, updated_at as updatedAt
       FROM conversations
       WHERE family_id = ? AND (scope = 'family' OR owner_user_id = ?)
       ORDER BY updated_at DESC`
    )
    .all(ctx.activeFamilyId, ctx.user.id);
  return { conversations: rows };
});

app.post('/api/conversations', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const b = (req.body || {}) as { scope?: 'family' | 'private'; title?: string };
  const scope = b.scope === 'private' ? 'private' : 'family';
  const title =
    String(b.title || '').trim() || (scope === 'family' ? '新的家庭共享对话' : '我的私密工作对话');
  const id = newId('conv');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO conversations (id, family_id, scope, owner_user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, ctx.activeFamilyId, scope, ctx.user.id, title, now, now);
  return { ok: true, id, scope, title };
});

app.delete('/api/conversations/:id', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  db.prepare(
    `DELETE FROM conversations WHERE id = ? AND family_id = ? AND (scope = 'family' OR owner_user_id = ?)`
  ).run(id, ctx.activeFamilyId, ctx.user.id);
  return { ok: true };
});

app.get('/api/conversations/:id/messages', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const conv = db
    .prepare(
      `SELECT id FROM conversations WHERE id = ? AND family_id = ? AND (scope = 'family' OR owner_user_id = ?)`
    )
    .get(id, ctx.activeFamilyId, ctx.user.id);
  if (!conv) return reply.code(404).send({ error: '会话不存在或无权访问' });

  const rows = db
    .prepare(
      `SELECT id, conversation_id as conversationId, family_id as familyId, role,
              sender_name as senderName, content, reasoning_content as reasoningContent,
              tool_calls_json as toolCallsJson, created_at as createdAt
       FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC`
    )
    .all(id) as Array<Record<string, unknown>>;

  return {
    messages: rows.map((r) => ({
      id: r.id,
      conversationId: r.conversationId,
      familyId: r.familyId,
      role: r.role,
      senderName: r.role === 'assistant' ? APP_NAME : r.senderName,
      content: r.content,
      reasoningContent: r.reasoningContent || undefined,
      toolActions: r.toolCallsJson ? JSON.parse(String(r.toolCallsJson)) : [],
      createdAt: r.createdAt,
    })),
  };
});

app.post('/api/conversations/:id/messages', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  const { id } = req.params as { id: string };
  const b = (req.body || {}) as { content?: string; useReasoner?: boolean };
  const content = String(b.content || '').trim();
  if (!content) return reply.code(400).send({ error: '消息内容不能为空' });

  const conv = db
    .prepare(
      `SELECT id, scope FROM conversations
       WHERE id = ? AND family_id = ? AND (scope = 'family' OR owner_user_id = ?)`
    )
    .get(id, ctx.activeFamilyId, ctx.user.id) as { id: string; scope: 'family' | 'private' } | undefined;
  if (!conv) return reply.code(404).send({ error: '会话不存在或无权访问' });

  const now = new Date().toISOString();
  const userMsgId = newId('msg');
  db.prepare(
    `INSERT INTO messages (id, conversation_id, family_id, role, sender_name, content, created_at)
     VALUES (?, ?, ?, 'user', ?, ?, ?)`
  ).run(userMsgId, id, ctx.activeFamilyId, ctx.user.displayName, content, now);

  if (conv.scope === 'family') {
    broadcastFamilyEvent(ctx.activeFamilyId, 'chat_message', { conversationId: id, sender: ctx.user.displayName });
  }

  const aiResult = await runHousekeeperAgent({
    familyId: ctx.activeFamilyId,
    userId: ctx.user.id,
    userName: ctx.user.displayName,
    conversationId: id,
    scope: conv.scope,
    userMessage: content,
    useReasoner: Boolean(b.useReasoner),
  });

  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ? AND family_id = ?').get(id, ctx.activeFamilyId)) {
    return reply.code(409).send({error:'此对话已删除'});
  }
  const aiMsgId = newId('msg');
  const aiNow = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages
     (id, conversation_id, family_id, role, sender_name, content, reasoning_content, tool_calls_json, created_at)
     VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`
  ).run(
    aiMsgId,
    id,
    ctx.activeFamilyId,
    APP_NAME,
    aiResult.content,
    aiResult.reasoningContent || null,
    aiResult.toolActions.length ? JSON.stringify(aiResult.toolActions) : null,
    aiNow
  );

  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(aiNow, id);

  if (conv.scope === 'family') {
    broadcastFamilyEvent(ctx.activeFamilyId, 'chat_message', { conversationId: id, sender: APP_NAME });
  }

  return {
    userMessage: {
      id: userMsgId,
      conversationId: id,
      familyId: ctx.activeFamilyId,
      role: 'user',
      senderName: ctx.user.displayName,
      content,
      createdAt: now,
    },
    assistantMessage: {
      id: aiMsgId,
      conversationId: id,
      familyId: ctx.activeFamilyId,
      role: 'assistant',
      senderName: APP_NAME,
      content: aiResult.content,
      reasoningContent: aiResult.reasoningContent,
      toolActions: aiResult.toolActions,
      createdAt: aiNow,
    },
    usedFallbackMode: aiResult.usedFallbackMode,
    tokensUsed: aiResult.tokensUsed,
  };
});

// ==================== DeepSeek Speech Proxy (Aligned with chat-demo) ====================

app.post('/api/speech/asr', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  let cfg;
  try { cfg = getFamilyAiConfig(ctx.activeFamilyId); }
  catch { return reply.code(400).send({error:'请联系户主检查家庭密钥或模型服务地址'}); }
  if (!cfg?.apiKey) {
    return reply.code(400).send({ error: '请先在家庭设置中配置 DeepSeek API Key 以启用服务端 ASR 语音识别' });
  }
  const file = await req.file();
  if (!file) return reply.code(400).send({ error: '缺少音频文件' });
  const buf = await file.toBuffer();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buf)]), file.filename || 'recording.wav');
  const upstream = await fetch(`${cfg.baseUrl}/v1/tools/asr`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${cfg.apiKey}` },
    body: form,
  });
  if (!upstream.ok) return reply.code(502).send({error:'语音识别服务不可用'});
  const text = await upstream.text();
  reply.code(upstream.status).type('application/json').send(text);
});

app.post('/api/speech/tts', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;
  let cfg;
  try { cfg = getFamilyAiConfig(ctx.activeFamilyId); }
  catch { return reply.code(400).send({error:'请联系户主检查家庭密钥或模型服务地址'}); }
  if (!cfg?.apiKey) {
    return reply.code(400).send({ error: '请先配置 DeepSeek API Key' });
  }
  const b = (req.body || {}) as { text?: string; voice?: string };
  const upstream = await fetch(`${cfg.baseUrl}/v1/tools/tts`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text: b.text || '',
      voice_id: b.voice || 'stella',
      format: 'pcm',
      filter_markdown: true,
    }),
  });
  if (!upstream.ok) {
    return reply.code(502).send({ error: '语音合成服务不可用' });
  }
  const arrBuf = await upstream.arrayBuffer();
  reply.type('application/octet-stream').send(Buffer.from(arrBuf));
});

// ==================== Real-time Family SSE Event Stream ====================

app.get('/api/events', async (req, reply) => {
  const ctx = requireAuth(req, reply);
  if (!ctx) return;

  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const clientId = newId('sse');
  addSseClient({
    id: clientId,
    familyId: ctx.activeFamilyId,
    userId: ctx.user.id,
    token: ctx.token,
    res: reply.raw,
  });

  reply.raw.write(`event: connected\ndata: ${JSON.stringify({ clientId, familyId: ctx.activeFamilyId })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      if (getAuthFromRequest(req)?.activeFamilyId !== ctx.activeFamilyId) {
        reply.raw.end();
        return;
      }
      reply.raw.write(': keepalive\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  reply.raw.on('close', () => {
    clearInterval(heartbeat);
    removeSseClient(clientId);
  });

  return reply;
});

// ==================== Serve Built Web Frontend & Progress Page ====================

if (fs.existsSync(CONFIG.webDistDir)) {
  await app.register(fastifyStatic, {
    root: CONFIG.webDistDir,
    prefix: '/',
  });

  app.setNotFoundHandler(async (req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'API 路径不存在' });
    }
    const indexPath = path.join(CONFIG.webDistDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexPath, 'utf8'));
    }
    return reply.code(404).send({ error: 'Frontend not built yet' });
  });
}

const address = await app.listen({ port: CONFIG.port, host: CONFIG.host });
console.log('Housekeeper ready', address);
