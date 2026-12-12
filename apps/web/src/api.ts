import { WEB_BUNDLE_VERSION as version, type HousekeeperBridge, type NativeReminderPayload, type ThemeName } from '@housekeeper/shared';
import { normalizeServerAddress } from './components/serverAddress.mjs';

type Host = Record<string, (...args: string[]) => unknown>;
declare global {
  interface Window { HousekeeperBridge?: Host }
}

// Only the signed-in marker is readable by JavaScript. The session stays in an HttpOnly cookie.
try { localStorage.removeItem('hk_auth_token'); } catch { /* Storage may be disabled. */ }
let sessionMarker: string | undefined;
export function getStoredToken() {
  if (sessionMarker !== undefined) return sessionMarker;
  try { return localStorage.getItem('hk_signed_in') || ''; }
  catch { return ''; }
}
export function setStoredToken(token: string) {
  try {
    if (token) localStorage.setItem('hk_signed_in', 'yes');
    else localStorage.removeItem('hk_signed_in');
    sessionMarker = undefined;
  } catch {
    sessionMarker = token ? 'yes' : '';
  }
}
export const openFamilyEvents = () => new EventSource('/api/events');

export async function apiFetch<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {

  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  headers['X-Housekeeper'] = 'web';
  if (init.body && !(init.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    if (res.status === 401 && getStoredToken() && !path.startsWith('/api/auth/')) {
      setStoredToken('');
      void clearLocalReminders();
      window.location.replace('/');
    }
    const errMsg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `请求失败 (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

const bridgeToken = new URLSearchParams(location.hash.slice(1)).get('hkBridge');
if (bridgeToken && /^[a-f0-9]{64}$/.test(bridgeToken)) {
  sessionStorage.setItem('hk_win', bridgeToken);
  history.replaceState(null, '', location.pathname + location.search);
}

async function invoke<T>(method: string, args: string[], endpoint: string, body?: unknown): Promise<T | null> {
  try {
    const host = window.HousekeeperBridge;
    if (host) {
      if (typeof host[method] !== 'function') return null;
      const result = await host[method](...args);
      return typeof result === 'string' ? JSON.parse(result) as T : result as T;
    }
    const token = sessionStorage.getItem('hk_win');
    if (!token) return null;
    const res = await fetch('http://127.0.0.1:3199/bridge/' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Bridge-Token': token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(endpoint === 'server' ? 120000 : 2500),
    });
    return res.ok ? await res.json() as T : null;
  } catch { return null; }
}

export async function clearLocalReminders() {
  await invoke('clearReminders', [], 'reminder/clear', {});
}

export async function switchWindowsServer(input: string): Promise<{ ok: boolean }> {
  if (window.HousekeeperBridge || !sessionStorage.getItem('hk_win')) return { ok: false };
  const origin = normalizeServerAddress(input);
  const response = await invoke<{ ok: boolean; token?: string }>('changeServer', [], 'server', { origin });
  if (!response?.ok || !response.token || !/^[a-f0-9]{64}$/.test(response.token)) return { ok: false };
  sessionStorage.removeItem('hk_win');
  location.replace(origin + '/#hkBridge=' + response.token);
  return { ok: true };
}

type Platform = Awaited<ReturnType<HousekeeperBridge['getPlatformInfo']>>;
type Result = { ok: boolean; nativeId?: string; exact?: boolean };
export const nativeBridge: HousekeeperBridge = {
  getTheme() {
    return invoke<{ theme: ThemeName | '' }>('getTheme', [], 'theme');
  },
  setTheme(theme) {
    return invoke<{ ok: boolean }>('setTheme', [theme], 'theme', { theme });
  },
  async getPlatformInfo() {
    const info = await invoke<Platform>('getPlatformInfo', [], 'platform');
    if (info && ['android', 'harmonyos', 'windows'].includes(info.platform)) {
      return { ...info, webBundleVersion: version };
    }
    return { platform: 'web', shellVersion: 'browser', webBundleVersion: version,
      supportsNativeReminder: false, supportsOtaHotUpdate: true };
  },
  async showNotification(title, body) {
    const result = await invoke<Result>('showNotification', [title, body], 'notify', {title, body});
    if (result?.ok) return result;
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body });
        return { ok: true };
      }
    } catch { /* System notifications are optional. */ }
    return { ok: false };
  },
  async scheduleLocalReminder(payload: NativeReminderPayload) {
    if (!(Date.parse(payload.triggerAtIso) > Date.now())) return { ok: false };
    return await invoke<Result>('scheduleLocalReminder', [JSON.stringify(payload)], 'reminder/schedule', payload)
      ?? { ok: false };
  },
  async cancelLocalReminder(id) {
    return await invoke<Result>('cancelLocalReminder', [id], 'reminder/cancel', {id}) ?? { ok: false };
  },
  async checkOtaUpdate() {
    const manifest = await apiFetch<{ webBundleVersion: string; changelog: string }>('/api/ota/manifest', {cache:'no-store'});
    const hasUpdate = manifest.webBundleVersion !== version;
    if (hasUpdate && window.confirm('发现新版 ' + manifest.webBundleVersion + '，现在刷新？未保存的内容会丢失。')) {
      window.location.reload();
    }
    return { hasUpdate, currentVersion: version, latestVersion: manifest.webBundleVersion, changelog: manifest.changelog };
  },
  async setDebugViewport() { return { ok: false }; },
};
