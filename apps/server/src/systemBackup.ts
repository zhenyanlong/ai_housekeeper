import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// Deliberately independent of config.ts and db.ts. Maintenance operations must
// never seed a database, load an encryption key, or start an application.
const DB = 'housekeeper.db';
const MANIFEST = 'manifest.json';
const FORMAT = 'housekeeper-system-v1';
const AUTO_NAME = /^snapshot-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{12}$/;
const root = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const webDir = path.resolve(process.env.WEB_DIST_DIR || path.join(root, 'apps/web/dist'));

interface Entry {
  path: string;
  size: number;
  sha256: string;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function regular(file: string, directory = false): void {
  const stat = fs.lstatSync(file);
  check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1,
    '拒绝链接、特殊文件或无效目录 ' + file);
}

function within(parent: string, file: string): boolean {
  const relative = path.relative(parent, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function checkPrivateDestination(parent: string): void {
  for (const dir of [webDir, path.join(root, 'apps/web/public')]) {
    const real = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
    check(!within(real, parent), '不能将备份或数据库写入 Web 静态目录');
  }
}

// Walk the actual tree, never use a path supplied by a manifest for I/O.
function filesIn(directory: string, prefix = ''): string[] {
  regular(directory, true);
  const files: string[] = [];
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    check(!/[\\:]/.test(item.name) && !/^(?:\.local-secret|\.env(?:\..*)?)$/i.test(item.name),
      '附件名不安全或包含应用密钥文件');
    const relative = prefix + item.name;
    if (item.isDirectory()) files.push(...filesIn(file, relative + '/'));
    else {
      regular(file);
      files.push(relative);
    }
  }
  return files;
}

function attachments(base: string): string[] {
  const families = path.join(base, 'families');
  if (!fs.existsSync(families)) return [];
  regular(families, true);
  const result: string[] = [];
  for (const id of fs.readdirSync(families)) {
    check(/^[a-zA-Z0-9_-]+$/.test(id), '无效的家庭目录');
    const family = path.join(families, id);
    regular(family, true);
    const directory = path.join(family, 'attachments');
    if (fs.existsSync(directory)) result.push(...filesIn(directory, 'families/' + id + '/attachments/'));
  }
  return result.sort();
}

async function fingerprints(base: string, names: string[]): Promise<Entry[]> {
  const entries = [];
  for (const name of names) {
    const file = path.join(base, name);
    regular(file);
    const digest = createHash('sha256');
    let size = 0;
    for await (const chunk of fs.createReadStream(file)) {
      size += chunk.length;
      digest.update(chunk);
    }
    entries.push({ path: name, size, sha256: digest.digest('hex') });
  }
  return entries;
}

function validateDatabase(file: string): void {
  regular(file);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON');
    check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok', 'SQLite 完整性检查失败');
    check(!db.prepare('PRAGMA foreign_key_check').get(), 'SQLite 外键检查失败');
    check(!db.prepare("SELECT 1 FROM families WHERE deepseek_api_key_enc <> '' LIMIT 1").get(), '备份中存在家庭密钥');
    check(!db.prepare('SELECT 1 FROM sessions LIMIT 1').get(), '备份中存在登录会话');
  } finally {
    db.close();
  }
}

function snapshotDatabase(source: string, output: string): void {
  regular(source);
  // VACUUM INTO observes one SQLite snapshot including committed WAL frames.
  // Never copy the active .db, .db-shm or .db-wal files separately.
  const original = new DatabaseSync(source, { readOnly: true });
  try {
    original.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF');
    original.prepare('VACUUM INTO ?').run(output);
    fs.chmodSync(output, 0o600);
  } finally {
    original.close();
  }
  const copy = new DatabaseSync(output);
  try {
    copy.exec(`PRAGMA trusted_schema = OFF;
      PRAGMA journal_mode = DELETE;
      PRAGMA secure_delete = ON;
      BEGIN;
      DELETE FROM sessions;
      UPDATE families SET deepseek_api_key_enc = '';
      COMMIT;
      VACUUM;`);
  } finally {
    copy.close();
  }
  validateDatabase(output);
}

async function verify(directory: string): Promise<{ files: Entry[]; automatic: boolean }> {
  regular(directory, true);
  const names = filesIn(directory).filter(name => name !== MANIFEST).sort();
  check(names.includes(DB) && names.every(name =>
    name === DB || /^families\/[a-zA-Z0-9_-]+\/attachments\/.+/.test(name)), '快照缺少数据库或包含额外文件');
  const manifestFile = path.join(directory, MANIFEST);
  regular(manifestFile);
  const meta = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  check(meta?.format === FORMAT && Array.isArray(meta.files), '无法识别快照清单');
  const files = await fingerprints(directory, names);
  check(JSON.stringify(meta.files) === JSON.stringify(files), '快照大小或 SHA-256 校验失败');
  validateDatabase(path.join(directory, DB));
  return { files, automatic: meta.automatic === true };
}

function copyFiles(source: string, dest: string, names: string[]): void {
  for (const name of names) {
    const output = path.join(dest, name);
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(source, name), output, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(output, 0o600);
  }
}

// Only a directory created exclusively by this invocation may be cleaned up
// on failure. Pre-existing destinations (including empty ones) are rejected.
async function createFresh(target: string, write: () => Promise<void>): Promise<void> {
  const parent = fs.realpathSync(path.dirname(target));
  fs.mkdirSync(target, { mode: 0o700 });
  try {
    await write();
  } catch (error) {
    const resolved = fs.realpathSync(target);
    if (path.dirname(resolved) === parent && path.basename(resolved) === path.basename(target)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
    throw error;
  }
}

async function prune(rootDir: string) {
  const candidates = fs.readdirSync(rootDir).filter(name => AUTO_NAME.test(name)).sort().reverse();
  if (candidates.length <= 7) return;
  let retained = 0;
  for (const name of candidates) {
    const directory = path.join(rootDir, name);
    try {
      regular(directory, true);
      const target = fs.realpathSync(directory);
      check(path.dirname(target) === fs.realpathSync(rootDir) && path.basename(target) === name, '快照路径异常');
      // A corrupt/interrupted snapshot must never displace a valid one.
      if ((await verify(target)).automatic && ++retained > 7) fs.rmSync(target, { recursive: true });
    } catch {
      console.warn('保留未能验证或清理的旧快照', name);
    }
  }
}

async function backup(destination?: string): Promise<string> {
  const source = fs.realpathSync(dataDir);
  const rootDir = path.join(source, '_backups');
  const createdAt = new Date().toISOString();
  if (!destination) {
    fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
    regular(rootDir, true);
  }
  const directory = destination ? path.resolve(destination)
    : path.join(rootDir, 'snapshot-' + createdAt.replace(/[:.]/g, '-') + '-' + randomBytes(6).toString('hex'));
  const parent = fs.realpathSync(path.dirname(directory));
  check(!within(source, parent) || within(rootDir, parent), '数据目录内只能在 _backups 下创建快照');
  checkPrivateDestination(parent);
  await createFresh(directory, async () => {
    // Check both sides of the SQLite snapshot so an upload or removal during
    // the copy cannot silently create a mismatched DB/attachment set.
    const names = attachments(source);
    const before = await fingerprints(source, names);
    snapshotDatabase(path.join(source, DB), path.join(directory, DB));
    copyFiles(source, directory, names);
    const after = await fingerprints(source, attachments(source));
    check(JSON.stringify(before) === JSON.stringify(after), '备份期间附件发生变更，请稍后重试');
    const files = [...before, ...await fingerprints(directory, [DB])].sort((a, b) => a.path < b.path ? -1 : 1);
    fs.writeFileSync(path.join(directory, MANIFEST), JSON.stringify({
      format: FORMAT, automatic: !destination, createdAt, files,
    }, null, 2), { flag: 'wx', mode: 0o600 });
    await verify(directory);
  });
  if (!destination) await prune(rootDir);
  return directory;
}

async function restore(snapshot: string, target: string): Promise<void> {
  const { files } = await verify(snapshot);
  const source = fs.realpathSync(snapshot);
  const parent = fs.realpathSync(path.dirname(target));
  check(!within(source, parent), '不能恢复到快照内部');
  checkPrivateDestination(parent);
  if (fs.existsSync(dataDir)) {
    const active = fs.realpathSync(dataDir);
    check(!within(path.join(active, 'families'), parent) && !within(path.join(active, '_backups'), parent),
      '不能将系统快照恢复到家庭文件仓库或备份目录中');
  }
  await createFresh(target, async () => {
    const names = files.map(entry => entry.path);
    copyFiles(source, target, names);
    const copy = await fingerprints(target, names);
    check(JSON.stringify(copy) === JSON.stringify(files), '还原后文件校验失败');
    validateDatabase(path.join(target, DB));
  });
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'backup' && args.length <= 1) {
    console.log(await backup(args[0]));
  } else if (command === 'verify' && args.length === 1) {
    const { files } = await verify(path.resolve(args[0]));
    console.log('快照校验通过，共 ' + files.length + ' 个文件');
  } else if (command === 'restore' && args.length === 2) {
    await restore(path.resolve(args[0]), path.resolve(args[1]));
    console.log('已恢复并校验。启动前请配置新数据目录，启动后重新登录并设置家庭 API Key。');
  } else {
    throw new Error('用法：backup [新快照目录] | verify <快照目录> | restore <快照目录> <新数据目录>');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : '备份操作失败');
  process.exitCode = 1;
}
