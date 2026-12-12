import { createPreference } from './preferences.mjs';

export const themes = {
  green: { name: '森野绿', colors: '绿白', mark: '/mark.svg', scene: '/garden.svg', manifest: '/manifest.json' },
  blue: { name: '海盐蓝', colors: '蓝白', mark: '/mark-blue.svg', scene: '/coast.svg', manifest: '/manifest-blue.json' },
};

export function createThemePreference(bridge, host = window) {
  const key = 'hk_theme';
  const allowed = Object.keys(themes);
  const local = createPreference(key, allowed, host);
  let revision = 0;
  let writing = false;
  let writes = Promise.resolve();

  function select(theme) {
    if (!allowed.includes(theme)) return;
    const id = ++revision;
    local.select(theme);
    // A slow Windows bridge must not commit a previous click after a newer one.
    writing = true;
    writes = writes.then(async () => {
      try {
        if (id === revision) await bridge.setTheme(theme);
      } finally {
        if (id === revision) writing = false;
      }
    }).catch(() => {}); // Browser-only mode still keeps the local preference.
    return writes;
  }

  async function refresh() {
    if (writing) return;
    const id = ++revision;
    const saved = await bridge.getTheme().catch(() => null);
    if (!saved || id !== revision) return;
    if (allowed.includes(saved.theme)) {
      if (saved.theme !== local.getSnapshot().value) local.select(saved.theme);
    } else if (saved.theme === '') {
      // On shell upgrade, keep the previous web choice. Leave a new install unset.
      let previous;
      try { previous = host.localStorage.getItem(key); } catch { return; }
      if (allowed.includes(previous)) await select(previous);
    }
  }

  return { ...local, select, refresh };
}
