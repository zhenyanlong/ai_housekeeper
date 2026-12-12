import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CONFIG } from './config.js';

export function getFamilyRepoDir(familyId: string): string {
  const safeId = familyId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(CONFIG.dataDir, 'families', safeId);
}

export function ensureFamilyRepo(familyId: string): string {
  const base = getFamilyRepoDir(familyId);
  for (const dir of [path.dirname(base), base, ...['memory','attachments','exports'].map(key => path.join(base,key))]) {
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error('拒绝在符号链接内操作');
  }
  fs.mkdirSync(path.join(base, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(base, 'attachments'), { recursive: true });
  fs.mkdirSync(path.join(base, 'exports'), { recursive: true });
  return base;
}

function writeSnapshot(destination: string, data: string) {
  const temp = destination + '.' + randomBytes(5).toString('hex') + '.tmp';
  fs.writeFileSync(temp, data, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, destination);
}

export function syncFamilyMarkdownFiles(db: DatabaseSync, familyId: string): void {
  const base = ensureFamilyRepo(familyId);
  const family = db.prepare('SELECT name, invite_code FROM families WHERE id = ?').get(familyId) as
    | { name: string; invite_code: string }
    | undefined;
  if (!family) return;

  const memories = db
    .prepare(
      `SELECT category, title, content, source, pinned, updated_at
       FROM memories WHERE family_id = ? ORDER BY pinned DESC, updated_at DESC`
    )
    .all(familyId) as Array<{
    category: string;
    title: string;
    content: string;
    source: string;
    pinned: number;
    updated_at: string;
  }>;

  const memLines: string[] = [
    `# ${family.name} · 家庭共享记忆仓库`,
    '',
    `> 家庭 ID: \`${familyId}\` | 更新时间: ${new Date().toLocaleString('zh-CN')}`,
    '',
  ];
  if (memories.length === 0) {
    memLines.push('_暂无家庭记忆记录_');
  } else {
    for (const m of memories) {
      memLines.push(`## ${m.pinned ? '📌 ' : ''}[${m.category}] ${m.title}`);
      memLines.push('');
      memLines.push(m.content);
      memLines.push('');
      memLines.push(`- 来源：${m.source} | 更新于：${m.updated_at.slice(0, 16).replace('T', ' ')}`);
      memLines.push('');
    }
  }
  writeSnapshot(path.join(base, 'memory', 'family_memories.md'), memLines.join('\n'));

  const items = db
    .prepare(
      `SELECT name, category, quantity, unit, location, expires_at, low_stock_threshold, notes, updated_at
       FROM inventory_items WHERE family_id = ? ORDER BY category, name`
    )
    .all(familyId) as Array<{
    name: string;
    category: string;
    quantity: number;
    unit: string;
    location: string;
    expires_at: string | null;
    low_stock_threshold: number;
    notes: string;
    updated_at: string;
  }>;

  const invLines: string[] = [
    `# ${family.name} · 家庭物资清单快照`,
    '',
    `| 物品 | 分类 | 数量 | 位置 | 保质期 | 备注 |`,
    `| :--- | :--- | :--- | :--- | :--- | :--- |`,
  ];
  for (const item of items) {
    const lowFlag = item.quantity <= item.low_stock_threshold ? ' ⚠️缺货' : '';
    invLines.push(
      `| ${item.name}${lowFlag} | ${item.category} | ${item.quantity} ${item.unit} | ${item.location} | ${item.expires_at || '-'} | ${item.notes || '-'} |`
    );
  }
  writeSnapshot(path.join(base, 'memory', 'inventory_snapshot.md'), invLines.join('\n'));
}

export function listFamilyRepoFiles(familyId: string): Array<{
  relativePath: string;
  size: number;
  updatedAt: string;
}> {
  const base = ensureFamilyRepo(familyId);
  const result: Array<{ relativePath: string; size: number; updatedAt: string }> = [];
  for (const sub of ['memory', 'attachments', 'exports']) {
    const dir = path.join(base, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = fs.lstatSync(full);
      if (stat.isFile()) {
        result.push({
          relativePath: `${sub}/${entry}`,
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
  }
  return result;
}

export function readFamilyRepoTextFile(familyId: string, relativePath: string): string | null {
  const base = ensureFamilyRepo(familyId);
  if (!/^(memory\/(family_memories|inventory_snapshot)\.md|exports\/backup-[a-zA-Z0-9_.-]+\.json)$/.test(relativePath)) return null;
  const full = path.join(base, relativePath);
  if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) return null;
  return fs.readFileSync(full, 'utf8');
}

export function buildFamilyBackupJson(db: DatabaseSync, familyId: string): Record<string, unknown> {
  syncFamilyMarkdownFiles(db, familyId);
  const family = db
    .prepare('SELECT id, name, default_model, monthly_token_budget, created_at FROM families WHERE id = ?')
    .get(familyId);
  const members = db
    .prepare(
      `SELECT u.username, u.display_name, u.avatar_emoji, fm.role, fm.nickname, fm.joined_at
       FROM family_members fm JOIN users u ON u.id = fm.user_id WHERE fm.family_id = ?`
    )
    .all(familyId);
  const inventory = db.prepare('SELECT * FROM inventory_items WHERE family_id = ?').all(familyId);
  const schedules = db.prepare('SELECT * FROM schedules WHERE family_id = ?').all(familyId);
  const cronTasks = db.prepare('SELECT * FROM cron_tasks WHERE family_id = ?').all(familyId);
  const memories = db.prepare('SELECT * FROM memories WHERE family_id = ?').all(familyId);
  const familyConversations = db
    .prepare("SELECT * FROM conversations WHERE family_id = ? AND scope = 'family'")
    .all(familyId);

  const messages = db.prepare(
    `SELECT m.* FROM messages m JOIN conversations c ON m.conversation_id = c.id
       WHERE m.family_id = ? AND c.family_id = ? AND c.scope = 'family' ORDER BY m.created_at, m.rowid`
  ).all(familyId, familyId);
  const base = ensureFamilyRepo(familyId);
  const directory = path.join(base, 'attachments');
  let total = 0;
  const attachments = fs.readdirSync(directory, {recursive:true, encoding:'utf8'}).flatMap(name => {
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error('附件不支持符号链接');
    if (!stat.isFile()) return [];
    total += stat.size;
    if (total > 32 * 1024 * 1024) throw Object.assign(new Error('请使用服务器备份'), {statusCode:413});
    const content = fs.readFileSync(file);
    return [{ name: name.split(path.sep).join('/'), size: stat.size, sha256: createHash('sha256').update(content).digest('hex'),
      base64: content.toString('base64') }];
  });

  const backup = {
    exportedAt: new Date().toISOString(),
    version: '2.0',
    messages,
    attachments,
    family,
    members,
    inventory,
    schedules,
    cronTasks,
    memories,
    familyConversations,
    markdownMemory: readFamilyRepoTextFile(familyId, 'memory/family_memories.md'),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(3).toString('hex');
  writeSnapshot(path.join(base, 'exports', 'backup-' + stamp + '.json'), JSON.stringify(backup));
  return backup;
}
