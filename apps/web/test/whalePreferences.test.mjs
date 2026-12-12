import assert from 'node:assert/strict';
import test from 'node:test';
import { createPortraitPreference, createPreference } from '../src/components/whalePreferences.mjs';

function tab(shared = new Map()) {
  return Object.assign(new EventTarget(), {
    localStorage: {
      getItem: key => shared.get(key) ?? null,
      setItem: (key, value) => shared.set(key, value),
    },
    changed(key) {
      this.dispatchEvent(Object.assign(new Event('storage'), { key }));
    },
  });
}

test('portrait selection is shared by login, companion and family views and persists locally', () => {
  const host = tab();
  const choice = createPortraitPreference(host);
  assert.deepEqual(choice.getSnapshot(), { value: 'chibi', temporary: false });
  const changes = [];
  const unsubscribe = choice.subscribe(() => changes.push(choice.getSnapshot().value));
  choice.select('standard');
  choice.select('standard');
  choice.select('/untrusted.svg');
  assert.deepEqual(changes, ['standard']);
  assert.equal(createPortraitPreference(host).getSnapshot().value, 'standard');
  unsubscribe();
  choice.select('chibi');
  assert.deepEqual(changes, ['standard']);
});

test('storage changes from other tabs, invalid choices and clearing data', () => {
  const storage = new Map();
  const one = tab(storage);
  const two = tab(storage);
  const active = createPortraitPreference(two);
  const unsubscribe = active.subscribe(() => {});
  createPortraitPreference(one).select('standard');
  two.changed('hk_whale_portrait');
  assert.equal(active.getSnapshot().value, 'standard');
  storage.set('hk_whale_portrait', 'outdated');
  two.changed('hk_whale_portrait');
  assert.equal(active.getSnapshot().value, 'chibi');
  active.select('standard');
  storage.clear();
  two.changed(null);
  assert.equal(active.getSnapshot().value, 'chibi');
  unsubscribe();
});

test('disabled or full storage keeps a working in-memory choice', () => {
  const blocked = tab();
  Object.defineProperty(blocked, 'localStorage', { get() { throw new Error('disabled'); } });
  const full = tab();
  full.localStorage.setItem = () => { throw new Error('quota'); };
  for (const host of [blocked, full]) {
    const choice = createPortraitPreference(host);
    choice.select('standard');
    const unsubscribe = choice.subscribe(() => {});
    assert.deepEqual(choice.getSnapshot(), { value: 'standard', temporary: true });
    unsubscribe();
  }
});

test('changing portrait keeps the existing per-user fold state', () => {
  const host = tab();
  const fold = key => createPreference('hk_whale_folded_' + key, ['0', '1'], host);
  fold('one').select('1');
  createPortraitPreference(host).select('standard');
  assert.equal(fold('one').getSnapshot().value, '1');
  assert.equal(fold('two').getSnapshot().value, '0');
});
