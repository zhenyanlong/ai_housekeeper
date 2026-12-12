import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { normalizeServerAddress } from '../web/src/components/serverAddress.mjs';

const DEFAULT_ORIGIN = 'http://localhost:3100';
const BRIDGE_PORT = 3199;
const MAX_BODY = 16 * 1024;
const newToken = () => randomBytes(32).toString('hex');

export function settingsFile(env = process.env) {
  return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'AIHousekeeper', 'server.txt');
}

export function saveServer(origin, file = settingsFile()) {
  saveSetting(normalizeServerAddress(origin), file);
}

export function themeFile(env = process.env) {
  return path.join(path.dirname(settingsFile(env)), 'theme.txt');
}

const isTheme = value => value === 'green' || value === 'blue';

function readTheme(file) {
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    return isTheme(value) ? value : '';
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function saveSetting(value, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomBytes(10).toString('hex') + '.tmp';
  fs.writeFileSync(temp, value + '\n', { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
}

// Keep credentials, application secrets and the bridge token out of helper
// processes. Untrusted text is passed as data, never as PowerShell code.
function windowsEnvironment() {
  const keep = /^(systemroot|windir|temp|tmp|path|userprofile|localappdata|appdata|programfiles(?:\(x86\))?|programdata|pathext|systemdrive|homedrive|homepath|username|userdomain|psmodulepath|comspec)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.test(name)));
}

function powershell(script, values, timeout = 100_000) {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; " + script;
  return new Promise(resolve => execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', command], {
    windowsHide: true, timeout, maxBuffer: 8192, env: { ...windowsEnvironment(), ...values },
  }, (error, output) => resolve(error ? null : output.trim())));
}

function askForAddress(initial, errorMessage) {
  return powershell(`
    Add-Type -AssemblyName Microsoft.VisualBasic
    [Microsoft.VisualBasic.Interaction]::InputBox($env:HK_PROMPT, '鲸鱼娘管家 · 连接服务器', $env:HK_INITIAL)
  `, {
    HK_PROMPT: (errorMessage ? errorMessage + '\n\n' : '') +
      '请输入信任的服务器 IP 或域名，可附带端口。\n远程连接使用 HTTPS，本机开发可用 http://localhost:3100。',
    HK_INITIAL: initial,
  });
}

async function confirmServer(previous, next) {
  const answer = await powershell(`
    Add-Type -AssemblyName PresentationFramework
    $result = [Windows.MessageBox]::Show($env:HK_MESSAGE, '鲸鱼娘管家 · 切换服务器', 'YesNo', 'Warning', 'No')
    if ($result -eq 'Yes') { 'approved' }
  `, { HK_MESSAGE: '当前服务器\n' + previous + '\n\n目标服务器\n' + next +
    '\n\n切换后将清除本机已安排的旧服务器提醒，并保存新地址。请确认你信任目标服务器。是否继续？' });
  return answer === 'approved';
}

export async function chooseServer(argv, env = process.env, ask = askForAddress) {
  const explicit = argv.find(value => value.startsWith('--server='))?.slice('--server='.length)
    ?? (env.HOUSEKEEPER_URL || undefined);
  const headless = argv.includes('--headless');
  let initial = DEFAULT_ORIGIN;
  let prompt = argv.includes('--configure');
  let errorMessage = '';
  if (explicit !== undefined) {
    initial = normalizeServerAddress(explicit);
  } else {
    try {
      initial = normalizeServerAddress(fs.readFileSync(settingsFile(env), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (headless) throw new Error('本机服务器配置无效');
        errorMessage = '请重新设置服务器地址';
      }
      prompt = true;
    }
  }
  if (headless || !prompt) return initial;
  for (;;) {
    const input = await ask(initial, errorMessage);
    if (!input) return null;
    try {
      return normalizeServerAddress(input);
    } catch (error) {
      errorMessage = error.message;
    }
  }
}

async function sendWindowsToast(title, body) {
  const result = await powershell(`
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $nodes = $xml.GetElementsByTagName("text")
    [void]$nodes.Item(0).AppendChild($xml.CreateTextNode($env:HK_TITLE))
    [void]$nodes.Item(1).AppendChild($xml.CreateTextNode($env:HK_BODY))
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('AI Housekeeper').Show($toast)
    'shown'
  `, { HK_TITLE: String(title || '鲸鱼娘管家').slice(0, 100), HK_BODY: String(body || '').slice(0, 600) }, 5000);
  return result === 'shown';
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError();
    chunks.push(chunk);
  }
  const obj = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('无效的消息');
  return obj;
}

function json(res, data, status = 200) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function createWindowsBridge(initial, {
  headless = false, confirm = confirmServer, persist = saveServer, notify = sendWindowsToast, themePath = themeFile(),
} = {}) {
  let current = { origin: normalizeServerAddress(initial), token: newToken() };
  let transientTheme = '';
  let switching = false;
  const timers = new Map();
  function clearTimers() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  async function handle(req, res) {
    // Keep the CORS response tied to the original caller even when the reply
    // hands it a new one-time navigation token for the confirmed destination.
    const session = current;
    const url = req.url;
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.origin !== session.origin || req.headers.host !== '127.0.0.1:' + req.socket.localPort) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', session.origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (req.headers['x-bridge-token'] !== session.token) return json(res, { ok: false }, 403);
    if (req.method === 'GET' && url === '/bridge/platform') {
      return json(res, {
        platform: 'windows', shellVersion: '0.3.3', webBundleVersion: '0.3.3',
        supportsNativeReminder: !headless, supportsOtaHotUpdate: true,
      });
    }
    if (req.method === 'GET' && url === '/bridge/theme') {
      return json(res, { theme: headless ? transientTheme : readTheme(themePath) });
    }
    if (req.method !== 'POST') return json(res, { ok: false }, 404);
    if (Number(req.headers['content-length']) > MAX_BODY) return json(res, { ok: false }, 413);
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return json(res, { ok: false }, error instanceof RangeError ? 413 : 400);
    }
    // A request may have started before another request rotated the token.
    if (current !== session) return json(res, { ok: false }, 403);

    if (url === '/bridge/theme') {
      if (!isTheme(body.theme)) return json(res, { ok: false }, 400);
      if (headless) transientTheme = body.theme;
      else saveSetting(body.theme, themePath);
      return json(res, { ok: true });
    }
    if (url === '/bridge/server') {
      if (headless || switching) return json(res, { ok: false });
      let target;
      try {
        target = normalizeServerAddress(body.origin);
      } catch {
        return json(res, { ok: false }, 400);
      }
      if (target === session.origin) return json(res, { ok: false });
      switching = true;
      try {
        if (!(await confirm(session.origin, target)) || res.destroyed || current !== session) {
          return json(res, { ok: false });
        }
        const token = newToken();
        // Synchronous atomic persistence before the single in-memory handoff.
        // Failed writes leave both the old token and old timers intact.
        persist(target);
        clearTimers();
        current = { origin: target, token };
        return json(res, { ok: true, token });
      } finally {
        switching = false;
      }
    }
    if (url === '/bridge/notify') {
      return json(res, { ok: !headless && await notify(body.title, body.body) });
    }
    if (url === '/bridge/reminder/schedule') {
      const id = String(body.id || Date.now());
      const triggerAt = Date.parse(body.triggerAtIso);
      if (headless || !(triggerAt > Date.now())) return json(res, { ok: false }, 400);
      clearTimeout(timers.get(id));
      function arm() {
        if (current !== session) return;
        const remaining = triggerAt - Date.now();
        if (remaining > 0) {
          timers.set(id, setTimeout(arm, Math.min(remaining, 2147483640)));
        } else {
          timers.delete(id);
          void notify(body.title || '家庭日程提醒', body.body || '').catch(() => {});
        }
      }
      arm();
      return json(res, { ok: true, nativeId: 'win_' + id });
    }
    if (url === '/bridge/reminder/clear') {
      clearTimers();
      return json(res, { ok: true });
    }
    if (url === '/bridge/reminder/cancel') {
      const id = String(body.id || '');
      clearTimeout(timers.get(id));
      timers.delete(id);
      return json(res, { ok: true });
    }
    return json(res, { ok: false }, 404);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => json(res, { ok: false }, 500));
  });
  server.requestTimeout = 15_000;
  server.on('close', clearTimers);
  return { server, token: current.token };
}

function findEdgeBinary() {
  return [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].find(file => fs.existsSync(file));
}

async function main() {
  const argv = process.argv.slice(2);
  const headless = argv.includes('--headless');
  const origin = await chooseServer(argv);
  if (!origin) return;
  const { server, token } = createWindowsBridge(origin, { headless });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(BRIDGE_PORT, '127.0.0.1', resolve);
  });
  console.log('鲸鱼娘管家本机桥接服务已启动，端口 ' + BRIDGE_PORT);
  if (headless) return;
  try {
    saveServer(origin);
    const edge = findEdgeBinary();
    if (!edge) {
      console.error('未检测到 Microsoft Edge，请用浏览器直接打开已配置的服务器。');
      server.close();
      return;
    }
    const profile = path.join(path.dirname(settingsFile()), 'EdgeProfile');
    const size = argv.includes('--mobile') ? '420,860' : '1200,820';
    const child = spawn(edge, [
      '--app=' + origin + '/#hkBridge=' + token,
      '--window-size=' + size,
      '--user-data-dir=' + profile,
    ], { stdio: 'ignore', detached: false, env: windowsEnvironment() });
    child.once('error', () => {
      console.error('无法启动 Microsoft Edge。');
      process.exitCode = 1;
    });
    child.once('close', () => {
      server.close();
      server.closeAllConnections();
    });
  } catch (error) {
    server.close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.code === 'EADDRINUSE'
      ? 'Windows 桥接端口已被占用，请检查是否已启动鲸鱼娘管家。'
      : '启动失败，请检查服务器地址、本机配置或使用 --configure 重新设置。');
    process.exitCode = 1;
  });
}
