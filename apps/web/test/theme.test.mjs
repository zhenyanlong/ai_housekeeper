import assert from 'node:assert/strict';
import test from 'node:test';
import { createThemePreference } from '../src/theme.mjs';

function host(storage = new Map()) {
  return Object.assign(new EventTarget(), {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  });
}

const browser = { getTheme: async () => null, setTheme: async () => null };

test('theme persists by origin, syncs other tabs and leaves the portrait alone', async () => {
  const storage = new Map([['hk_whale_portrait', 'standard']]);
  const first = createThemePreference(browser, host(storage));
  const tab = host(storage);
  const other = createThemePreference(browser, tab);
  const stop = other.subscribe(() => {});
  assert.equal(first.getSnapshot().value, 'green');
  await first.select('blue');
  tab.dispatchEvent(Object.assign(new Event('storage'), { key: 'hk_theme' }));
  assert.equal(other.getSnapshot().value, 'blue');
  assert.equal(createThemePreference(browser, host(storage)).getSnapshot().value, 'blue');
  assert.equal(createThemePreference(browser, host()).getSnapshot().value, 'green');
  assert.equal(storage.get('hk_whale_portrait'), 'standard');
  stop();
});

test('malformed theme data is ignored and a blocked storage area still allows switching', async () => {
  const tab = host(new Map([['hk_theme', 'constructor']]));
  tab.localStorage.setItem = () => { throw new Error('quota'); };
  const pref = createThemePreference({ ...browser, getTheme: async () => ({ theme: '/external' }) }, tab);
  assert.equal(pref.getSnapshot().value, 'green');
  await pref.select('blue');
  await pref.refresh();
  await pref.select('__proto__');
  assert.deepEqual(pref.getSnapshot(), { value: 'blue', temporary: true });
});

test('a new shell migrates an existing web choice, then follows the pet menu', async () => {
  let saved = '';
  const bridge = {
    getTheme: async () => ({ theme: saved }),
    setTheme: async value => { saved = value; return { ok: true }; },
  };
  await createThemePreference(bridge, host()).refresh();
  assert.equal(saved, '');
  const tab = host(new Map([['hk_theme', 'blue']]));
  const pref = createThemePreference(bridge, tab);
  await pref.refresh();
  assert.equal(saved, 'blue');
  saved = 'green';
  await pref.refresh();
  assert.equal(pref.getSnapshot().value, 'green');
  assert.equal(tab.localStorage.getItem('hk_theme'), 'green');
});

test('a late native read cannot overwrite a selection or race a pending write', async () => {
  const read = Promise.withResolvers();
  const write = Promise.withResolvers();
  const calls = [];
  const pref = createThemePreference({
    getTheme: () => read.promise,
    setTheme: async value => { calls.push(value); await write.promise; return { ok: true }; },
  }, host());
  const initial = pref.refresh();
  const blue = pref.select('blue');
  read.resolve({ theme: 'green' });
  await initial;
  await pref.refresh();
  assert.equal(pref.getSnapshot().value, 'blue');
  const green = pref.select('green');
  assert.equal(pref.getSnapshot().value, 'green');
  assert.deepEqual(calls, ['blue']);
  write.resolve();
  await Promise.all([blue, green]);
  assert.deepEqual(calls, ['blue', 'green']);
});
