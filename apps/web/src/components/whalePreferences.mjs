// The first allowed value is the default. Never interpret stored strings as URLs.
export function createPreference(key, choices, host = window) {
  const listeners = new Set();
  let snapshot = { value: choices[0], temporary: false };

  function update(value, temporary) {
    const next = choices.includes(value) ? value : choices[0];
    if (snapshot.value === next && snapshot.temporary === temporary) return;
    snapshot = { value: next, temporary };
    listeners.forEach(listener => listener());
  }

  function read() {
    try {
      update(host.localStorage.getItem(key), false);
    } catch {
      update(snapshot.value, true);
    }
  }
  function changed(event) {
    if (event.key === key || event.key === null) read();
  }
  read();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (!listeners.size) {
        host.addEventListener('storage', changed);
        if (!snapshot.temporary) read();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) host.removeEventListener('storage', changed);
      };
    },
    select(value) {
      if (!choices.includes(value)) return;
      let temporary = false;
      try {
        host.localStorage.setItem(key, value);
      } catch {
        temporary = true;
      }
      update(value, temporary);
    },
  };
}

export function createPortraitPreference(host = window) {
  return createPreference('hk_whale_portrait', ['chibi', 'standard'], host);
}
