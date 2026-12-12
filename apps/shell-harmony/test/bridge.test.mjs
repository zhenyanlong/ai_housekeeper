// Host-side contract tests only. They do not replace an ArkTS build or device testing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const ts = createRequire(new URL('../../web/package.json', import.meta.url))('typescript');
const source = name => readFileSync(new URL('../entry/src/main/ets/pages/' + name + '.ets', import.meta.url), 'utf8');
const json = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const app = json('AppScope/app.json5').app;
const appName = json('AppScope/resources/base/element/string.json').string.find(item => item.name === 'app_name').value;

function load(name, kits = {}) {
  const result = ts.transpileModule(source(name), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  assert.deepEqual(result.diagnostics, []);
  const exports = {};
  runInNewContext(result.outputText, { exports, setTimeout, $r: id => ({ id }), require(key) { return kits[key]; } });
  return exports[name];
}

test('Launcher and settings use the same application name and keep the existing bundle ID', () => {
  assert.equal(app.bundleName, 'com.aihousekeeper.harmony');
  assert.equal(app.label, '$string:app_name');
  assert.equal(json('entry/src/main/module.json5').module.abilities[0].label, app.label);
  assert.equal(appName, '鲸鱼娘管家');
  assert.ok(source('Index').includes("Text($r('app.string.app_name'))"));
});

test('Only valid device themes persist across reloads and reminder cleanup', async () => {
  const stores = { configuration: new Map([['server', 'https://home.example.com']]), native_reminders: new Map() };
  const preferences = { getPreferencesSync: (_context, { name }) => ({
    getSync: (k, fallback) => stores[name].get(k) ?? fallback,
    putSync: (k, v) => stores[name].set(k, v),
    getAllSync: () => Object.fromEntries(stores[name]),
    clearSync: () => stores[name].clear(),
    flush: async () => {},
  }) };
  const Bridge = load('HousekeeperBridge', {
    '@kit.ArkData': { preferences },
    '@kit.NotificationKit': { notificationManager: { isNotificationEnabledSync: () => false } },
  });
  const changes = [];
  const create = () => new Bridge({}, () => {}, theme => changes.push(theme));
  const first = create();
  assert.deepEqual(JSON.parse(first.getTheme()), { theme: '' });
  assert.equal(JSON.parse(await first.setTheme('blue')).ok, true);
  for (const value of [null, '', 'blue ', 'Blue', '#175BBB', 'yellow', 'green\n']) {
    assert.equal(JSON.parse(await first.setTheme(value)).ok, false);
  }
  await first.clearReminders();
  const second = create();
  assert.deepEqual(JSON.parse(second.getTheme()), { theme: 'blue' });
  assert.equal(JSON.parse(await second.setTheme('green')).ok, true);
  assert.deepEqual(JSON.parse(create().getTheme()), { theme: 'green' });
  assert.deepEqual(changes, ['blue', 'green']);
  assert.equal(stores.configuration.get('server'), 'https://home.example.com');
  stores.configuration.set('theme', 'invalid');
  assert.deepEqual(JSON.parse(create().getTheme()), { theme: '' });
});

test('HTTPS origin validation and JSBridge permissions', () => {
  const Origin = load('ServerOrigin');
  const host = 'https://home.example.com';
  assert.equal(Origin.parse(' HTTPS://HOME.EXAMPLE.COM:443/ '), host);
  assert.equal(Origin.parse('https://192.0.2.1:9443/'), 'https://192.0.2.1:9443');
  assert.equal(Origin.parse(' 192.0.2.1 '), 'https://192.0.2.1');
  assert.equal(Origin.parse('192.0.2.1:9443'), 'https://192.0.2.1:9443');
  assert.equal(Origin.parse('HOME.example.com:443/'), host);
  assert.equal(Origin.parse('home.example.com:8443'), host + ':8443');
  const ipv6 = 'https://[2001:db8::1]';
  assert.equal(Origin.parse('2001:0DB8::1'), ipv6);
  assert.equal(Origin.parse('[2001:db8::1]:8443'), ipv6 + ':8443');
  assert.equal(Origin.parse('https://[2001:db8:0:0:0:0:0:1]/'), ipv6);
  assert.equal(Origin.allows(ipv6, ipv6 + '/api/events'), true);
  assert.equal(Origin.allows(ipv6, ipv6 + ':8443/'), false);
  assert.deepEqual(JSON.parse(Origin.permission(ipv6 + ':8443')).javascriptProxyPermission.urlPermissionList,
    [{ scheme: 'https', host: '[2001:db8::1]', port: '8443', path: '' }]);
  assert.equal(Origin.allows(host, 'home.example.com/'), false);
  assert.equal(Origin.allows(host, 'http://home.example.com/'), false);
  for (const invalid of ['http://home.example.com', host + '/dir', host + ':0', host + ':65536',
    'user@home.example.com', 'home.example.com:0443', 'home.example.com:65536', '192.0.02.1',
    '//home.example.com', 'home.example.com/path', '0xc0000201', '3221225985', '192.1',
    '0.0.0.0', '255.255.255.255', 'not-a-host', '[::]', '::', '[2001:db8:::1]', '[2001:db8::1]:65536',
    host + '?a=2', host + '#x', host + '@other.test', 'https://444.0.0.1', 'file:///bad']) {
    assert.equal(Origin.parse(invalid), '');
  }
  assert.equal(Origin.allows(host, host + '/api/me'), true);
  for (const suffix of ['.other.test/', ':9443/', '@other.test/', '\\']) {
    assert.equal(Origin.allows(host, host + suffix), false);
  }
  const allow = JSON.parse(Origin.permission(host)).javascriptProxyPermission.urlPermissionList;
  assert.deepEqual(allow, [{ scheme: 'https', host: 'home.example.com', port: '443', path: '' }]);
});

test('Calendar reminders replace, cancel, recover and clear per device', async () => {
  let next = 0;
  let allowed = true;
  const alarms = new Map();
  const notifications = [];
  const data = new Map();
  const prefs = {
    getSync: (k, fallback) => data.get(k) ?? fallback,
    getAllSync: () => Object.fromEntries(data),
    putSync: (k, v) => data.set(k, v),
    deleteSync: k => data.delete(k),
    clearSync: () => data.clear(),
    flush: async () => {},
  };
  const reminderAgentManager = {
    ReminderType: { REMINDER_TYPE_CALENDAR: 1 },
    getAllValidReminders: async () => Array.from(alarms.keys(), reminderId => ({ reminderId })),
    publishReminder: async alarm => { alarms.set(++next, alarm); return next; },
    cancelReminder: async id => alarms.delete(id),
    cancelAllReminders: async () => alarms.clear(),
  };
  const notificationManager = {
    ContentType: { NOTIFICATION_CONTENT_BASIC_TEXT: 1 },
    isNotificationEnabledSync: () => allowed,
    requestEnableNotification: async () => {},
    publish: async req => notifications.push(req),
    cancelAll: async () => { notifications.length = 0; },
  };
  const Bridge = load('HousekeeperBridge', {
    '@kit.ArkData': { preferences: { getPreferencesSync: () => prefs } },
    '@kit.BackgroundTasksKit': { reminderAgentManager },
    '@kit.NotificationKit': { notificationManager },
  });
  const called = [];
  const context = { resourceManager: { getStringSync(id) {
    assert.equal(id, 'app.string.app_name');
    return appName;
  } } };
  const device = new Bridge(context, (...args) => called.push(args), () => {});
  const create = (id, offset = 60000) => device.scheduleLocalReminder(JSON.stringify({
    id, title: '家庭日程', body: '接站', triggerAtIso: new Date(Date.now() + offset).toISOString(),
  }));
  assert.equal(JSON.parse(device.getPlatformInfo()).platform, 'harmonyos');
  assert.equal(JSON.parse(device.getPlatformInfo()).shellVersion, app.versionName);
  assert.equal(JSON.parse(await create('invalid', -5000)).ok, false);
  assert.equal(JSON.parse(await device.scheduleLocalReminder('bad')).ok, false);
  const replacements = await Promise.all([create('a'), create('a'), create('b')]);
  assert.ok(replacements.every(s => JSON.parse(s).ok));
  assert.equal(alarms.size, 2);
  assert.equal(JSON.parse(device.changeServer('redirect.example.com')).ok, true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(called, [[]], 'no address is forwarded from Web to the native editor');
  assert.equal(alarms.size, 2, 'opening the editor does not clear reminders');
  assert.equal(alarms.get(2).content, '接站');
  const restarted = new Bridge(context, () => {}, () => {});
  assert.equal(JSON.parse(await restarted.cancelLocalReminder('a')).ok, true);
  assert.equal(alarms.size, 1);
  assert.equal(JSON.parse(await restarted.showNotification('新日程', '接站')).ok, true);
  assert.equal(notifications.length, 1);
  assert.equal(JSON.parse(await restarted.clearReminders()).ok, true);
  assert.equal(alarms.size + notifications.length + data.size, 0);
  assert.equal(JSON.parse(await restarted.showNotification('', '早报')).ok, true);
  assert.equal(notifications[0].content.normal.title, appName);
  assert.equal(JSON.parse(await restarted.scheduleLocalReminder(JSON.stringify({
    id: 'unnamed', title: '  ', body: '接站', triggerAtIso: new Date(Date.now() + 60000).toISOString(),
  }))).ok, true);
  assert.equal(alarms.get(next).title, appName);
  assert.equal(alarms.get(next).wantAgent.bundleName, app.bundleName);
  assert.equal(JSON.parse(await restarted.clearReminders()).ok, true);
  allowed = false;
  assert.equal(JSON.parse(await create('denied')).ok, false);
  assert.equal(JSON.parse(await device.showNotification('no', 'permission')).ok, false);
  assert.equal(alarms.size + notifications.length + data.size, 0);
});
