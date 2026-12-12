import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(join(tmpdir(), 'housekeeper-system-test-'));
const source = join(dir, 'source');
const script = fileURLToPath(new URL('../dist/systemBackup.js', import.meta.url));
const relative = 'families/f/attachments/receipt/原始单据.bin';
const content = Buffer.from([0, 22, 19, 255]);
fs.mkdirSync(join(source, 'families/f/attachments/receipt'), { recursive: true });
fs.writeFileSync(join(source, relative), content);
fs.writeFileSync(join(source, '.local-secret'), 'not-for-copy');
fs.writeFileSync(join(source, '.env'), 'ignored');
const db = new DatabaseSync(join(source, 'housekeeper.db'));
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE families (id TEXT PRIMARY KEY, deepseek_api_key_enc TEXT);
  CREATE TABLE sessions (token TEXT);
  CREATE TABLE messages (id INTEGER PRIMARY KEY, family TEXT REFERENCES families(id), content TEXT);
  INSERT INTO families VALUES ('f', 'dummy-encrypted-key-123');
  INSERT INTO sessions VALUES ('dummy-session-456');
  INSERT INTO messages (family, content) VALUES ('f', 'committed-in-wal');`);
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function cli(expected, ...args) {
  const result = spawnSync(process.execPath, ['--experimental-sqlite', script, ...args], {
    encoding: 'utf8', cwd: dir, timeout: 30_000,
    env: {
      DATA_DIR: source, SYSTEMROOT: process.env.SYSTEMROOT, NODE_ENV: 'production',
      TEMP: dir, TMP: dir, TMPDIR: dir,
    },
  });
  assert.equal(result.status, expected, JSON.stringify({ args, error: result.error, stderr: result.stderr }));
  return result.stdout.trim();
}

test('snapshot includes committed WAL and nested binary files without application secrets', () => {
  const snapshot = join(dir, 'snapshot');
  const restored = join(dir, 'restored');
  assert.equal(resolve(cli(0, 'backup', snapshot)), snapshot);
  cli(0, 'verify', snapshot);
  cli(0, 'restore', snapshot, restored);
  for (const directory of [snapshot, restored]) {
    assert.deepEqual(fs.readFileSync(join(directory, relative)), content);
    for (const excluded of ['.env', '.local-secret', 'housekeeper.db-wal', 'housekeeper.db-shm']) {
      assert.equal(fs.existsSync(join(directory, excluded)), false);
    }
    const path = join(directory, 'housekeeper.db');
    const bytes = fs.readFileSync(path);
    assert.equal(bytes.includes('dummy-encrypted-key-123'), false);
    assert.equal(bytes.includes('dummy-session-456'), false);
    const copy = new DatabaseSync(path);
    try {
      assert.equal(copy.prepare('SELECT content FROM messages').get().content, 'committed-in-wal');
      assert.equal(copy.prepare('SELECT deepseek_api_key_enc FROM families').get().deepseek_api_key_enc, '');
      assert.equal(copy.prepare('SELECT * FROM sessions').get(), undefined);
    } finally {
      copy.close();
    }
  }
  assert.equal(db.prepare('SELECT * FROM sessions').get().token, 'dummy-session-456');
  assert.equal(db.prepare('SELECT * FROM families').get().deepseek_api_key_enc, 'dummy-encrypted-key-123');
  cli(1, 'restore', snapshot, restored);
  cli(1, 'backup', snapshot);
  cli(1, 'restore', snapshot, source);
  assert.deepEqual(fs.readFileSync(join(source, relative)), content);
});

test('invalid or incomplete snapshots cannot be restored', () => {
  const snapshot = join(dir, 'corrupt');
  const target = join(dir, 'not-created');
  cli(0, 'backup', snapshot);
  fs.writeFileSync(join(snapshot, relative), 'tampered');
  cli(1, 'verify', snapshot);
  cli(1, 'restore', snapshot, target);
  assert.equal(fs.existsSync(target), false);
  fs.writeFileSync(join(snapshot, relative), content);
  fs.appendFileSync(join(snapshot, 'housekeeper.db'), 'tampered');
  cli(1, 'verify', snapshot);
  cli(1, 'restore', snapshot, target);
  assert.equal(fs.existsSync(target), false);
});

test('automatic rotation keeps seven snapshots without removing unrelated files', () => {
  const base = join(source, '_backups');
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(join(base, 'manual-notes'), 'keep');
  const snapshots = Array.from({ length: 8 }, () => cli(0, 'backup'));
  assert.equal(fs.existsSync(snapshots[0]), false);
  assert.equal(fs.readFileSync(join(base, 'manual-notes'), 'utf8'), 'keep');
  assert.equal(fs.readdirSync(base).filter(name => name.startsWith('snapshot-')).length, 7);
  cli(0, 'verify', snapshots.at(-1));
});
