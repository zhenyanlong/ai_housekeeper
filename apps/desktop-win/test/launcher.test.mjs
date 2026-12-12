import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chooseServer, createWindowsBridge, saveServer, settingsFile, themeFile } from '../launch-win.mjs';

function tempSettings(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-windows-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return { LOCALAPPDATA: temp };
}

const initial = 'http://localhost:3100';
const target = 'https://192.168.42.10:8443';

async function openBridge(t, options) {
  const { server, token } = createWindowsBridge(initial, {
    themePath: themeFile(tempSettings(t)),
    confirm: async () => false,
    notify: async () => false,
    persist: () => { throw new Error('unexpected write'); },
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return (endpoint, body, origin = initial, key = token) => fetch(
    'http://127.0.0.1:' + server.address().port + '/bridge/' + endpoint,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'X-Bridge-Token': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    },
  );
}

test('Windows settings use CLI, environment, saved address and local default in that order', async t => {
  const env = tempSettings(t);
  const file = settingsFile(env);
  assert.equal(file, path.join(env.LOCALAPPDATA, 'AIHousekeeper', 'server.txt'));
  assert.equal(await chooseServer(['--headless', '--configure'], env, assert.fail), initial);
  assert.equal(fs.existsSync(file), false);
  const inputs = ['http://192.168.42.10', '192.168.42.10:8443'];
  const address = await chooseServer([], env, async (value, message) => {
    assert.equal(value, initial);
    if (inputs.length === 1) assert.match(message, /HTTPS/);
    return inputs.shift();
  });
  assert.equal(address, target);
  saveServer(address, file);
  assert.equal(await chooseServer([], env, assert.fail), target);
  assert.equal(await chooseServer(['--configure'], env, async () => null), null);
  assert.equal(await chooseServer(['--configure'], env, async value => value), target);
  env.HOUSEKEEPER_URL = 'home.example.com';
  assert.equal(await chooseServer([], env, assert.fail), 'https://home.example.com');
  assert.equal(await chooseServer(['--server=http://127.0.0.1:3100'], env, assert.fail), 'http://127.0.0.1:3100');
  await assert.rejects(chooseServer(['--server=file:///tmp'], env, assert.fail));
  assert.throws(() => saveServer('https://user:password@example.org', file));
  assert.equal(fs.readFileSync(file, 'utf8').trim(), target);
  saveServer(initial, file);
  assert.equal(fs.readFileSync(file, 'utf8').trim(), initial);
});

test('headless bridge never prompts or spawns native notifications', async t => {
  let nativeCalls = 0;
  const native = async () => { nativeCalls++; return true; };
  const request = await openBridge(t, { headless: true, confirm: native, notify: native });
  const info = await (await request('platform')).json();
  assert.equal(info.shellVersion, '0.3.3');
  assert.equal(info.webBundleVersion, '0.3.3');
  assert.equal(info.supportsNativeReminder, false);
  assert.deepEqual(await (await request('server', { origin: target })).json(), { ok: false });
  assert.deepEqual(await (await request('notify', {})).json(), { ok: false });
  assert.equal(nativeCalls, 0);
  assert.equal((await request('platform', undefined, target)).status, 403);
  assert.equal((await request('platform', undefined, initial, 'incorrect')).status, 403);
  assert.equal((await request('server', { origin: 'x'.repeat(17000) })).status, 413);
});

test('theme bridge shares validated settings with the desktop companion and checks session credentials', async t => {
  const env = tempSettings(t);
  const file = themeFile(env);
  assert.equal(file, path.join(env.LOCALAPPDATA, 'AIHousekeeper', 'theme.txt'));
  const request = await openBridge(t, { themePath: file });
  assert.deepEqual(await (await request('theme')).json(), { theme: '' });
  assert.equal((await request('theme', undefined, target)).status, 403);
  assert.equal((await request('theme', { theme: 'blue' }, initial, 'incorrect')).status, 403);
  assert.equal(fs.existsSync(file), false);
  for (const theme of ['blue', 'green']) {
    assert.deepEqual(await (await request('theme', { theme })).json(), { ok: true });
    assert.equal(fs.readFileSync(file, 'utf8').trim(), theme);
    assert.deepEqual(await (await request('theme')).json(), { theme });
  }
  for (const theme of ['Blue', 'red', '', false, 0, null, ['green']]) {
    const res = await request('theme', { theme });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false });
  }
  assert.equal(fs.readFileSync(file, 'utf8').trim(), 'green');
  fs.writeFileSync(file, 'blue');
  assert.deepEqual(await (await request('theme')).json(), { theme: 'blue' });
  fs.writeFileSync(file, 'invalid');
  assert.deepEqual(await (await request('theme')).json(), { theme: '' });
});

test('headless theme changes are isolated from existing settings', async t => {
  const env = tempSettings(t);
  const file = themeFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'green');
  const request = await openBridge(t, { headless: true, themePath: file });
  assert.deepEqual(await (await request('theme')).json(), { theme: '' });
  assert.deepEqual(await (await request('theme', { theme: 'blue' })).json(), { ok: true });
  assert.deepEqual(await (await request('theme')).json(), { theme: 'blue' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'green');
});

test('switch rejection or persistence failure leaves the previous session usable', async t => {
  let prompts = 0;
  const request = await openBridge(t, { confirm: async () => ++prompts > 1 });
  assert.equal((await request('server', { origin: 'http://192.168.42.10' })).status, 400);
  assert.equal(prompts, 0);
  assert.deepEqual(await (await request('server', { origin: target })).json(), { ok: false });
  assert.equal((await request('server', { origin: target })).status, 500);
  assert.equal((await request('platform')).status, 200);
});

test('one native prompt authorizes an atomic origin/token handoff and cancels old reminders', async t => {
  const env = tempSettings(t);
  const approved = Promise.withResolvers();
  const prompted = Promise.withResolvers();
  let calls = 0;
  let notifications = 0;
  const request = await openBridge(t, {
    confirm: async (previous, next) => {
      calls++;
      prompted.resolve([previous, next]);
      return approved.promise;
    },
    persist: value => saveServer(value, settingsFile(env)),
    notify: async () => { notifications++; return true; },
  });
  const triggerAt = Date.now() + 600;
  const pending = await request('reminder/schedule', { id: 'deadline', triggerAtIso: new Date(triggerAt).toISOString() });
  assert.equal(pending.status, 200);
  const changing = request('server', { origin: target });
  assert.deepEqual(await prompted.promise, [initial, target]);
  assert.deepEqual(await (await request('server', { origin: 'example.com' })).json(), { ok: false });
  assert.equal(calls, 1);
  approved.resolve(true);
  const response = await changing;
  assert.equal(response.headers.get('access-control-allow-origin'), initial);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.match(data.token, /^[0-9a-f]{64}$/);
  assert.equal(await chooseServer([], env, assert.fail), target);
  assert.equal((await request('platform')).status, 403);
  assert.equal((await request('platform', undefined, target)).status, 403);
  assert.equal((await request('platform', undefined, target, data.token)).status, 200);
  await delay(Math.max(0, triggerAt + 60 - Date.now()));
  assert.equal(notifications, 0);
});
