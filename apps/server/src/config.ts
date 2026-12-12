import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { WEB_BUNDLE_VERSION } from '@housekeeper/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../../..');

const production = process.env.NODE_ENV === 'production';
const localOnly = process.env.LOCAL_ONLY !== '0';
const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));

function localSecret(): string {
  if (process.env.ENCRYPTION_SECRET && process.env.ENCRYPTION_SECRET.length >= 32) return process.env.ENCRYPTION_SECRET;
  if (production || process.env.ENCRYPTION_SECRET) throw new Error('ENCRYPTION_SECRET 需至少 32 个字符');
  fs.mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, '.local-secret');
  if (!fs.existsSync(keyPath)) {
    fs.writeFileSync(keyPath, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  return fs.readFileSync(keyPath, 'utf8').trim();
}

const baseUrl = (process.env.DEFAULT_DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const parsed = new URL(baseUrl);
if (baseUrl !== parsed.origin || (parsed.protocol !== 'https:' &&
    (production || parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)))) {
  throw new Error('模型服务须配置为可信 HTTPS 源地址');
}
export function trustedBaseUrl(input = baseUrl): string {
  if (typeof input !== 'string' || input.trim().replace(/\/+$/, '') !== baseUrl) {
    throw Object.assign(new Error('模型服务地址由服务器管理'), { statusCode: 400 });
  }
  return baseUrl;
}

export const CONFIG = {
  production,
  localOnly,
  demo: !production && process.env.DEMO_MODE === '1',
  setupCode: process.env.SETUP_CODE || '',
  dataDir,
  port: Number(process.env.PORT || 3100),
  host: process.env.HOST || '127.0.0.1',
  webDistDir: path.resolve(process.env.WEB_DIST_DIR || path.join(ROOT_DIR, 'apps/web/dist')),
  webBundleVersion: WEB_BUNDLE_VERSION,
  defaultDeepSeekBaseUrl: baseUrl,
  defaultDeepSeekApiKey: localOnly ? '' : process.env.DEFAULT_DEEPSEEK_API_KEY || '',
  defaultModel: process.env.DEFAULT_DEEPSEEK_MODEL || 'deepseek-flash',
  encryptionSecret: localSecret(),
};

function getCipherKey(): Buffer {
  return crypto.createHash('sha256').update(CONFIG.encryptionSecret).digest();
}

export function encryptSecret(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(encoded: string): string {
  if (!encoded) return '';
  const parts = encoded.split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getCipherKey(),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

export function maskApiKey(raw: string): string {
  if (!raw) return '';
  if (raw.length <= 8) return '****';
  return `${raw.slice(0, 5)}...${raw.slice(-4)}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `s1:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const modern = stored.startsWith('s1:');
  const [salt, original] = (modern ? stored.slice(3) : stored).split(':');
  if (!salt || !/^[0-9a-f]{64}$/.test(original)) return false;
  const derived = modern ? crypto.scryptSync(password, salt, 32) : crypto.pbkdf2Sync(password, salt, 10000, 32, 'sha256');
  return crypto.timingSafeEqual(Buffer.from(original, 'hex'), derived);
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}
