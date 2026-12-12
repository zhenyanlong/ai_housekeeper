import { useState } from 'react';
import { ArrowRight, Server } from 'lucide-react';
import { apiFetch, clearLocalReminders, setStoredToken, switchWindowsServer } from '../api';
import { Dialog, errorText } from '../ui';
import { normalizeServerAddress } from './serverAddress.mjs';
import './server-picker.css';

const recentKey = 'hk_recent_server';

function recentAddress() {
  try {
    const saved = localStorage.getItem(recentKey);
    return saved ? normalizeServerAddress(saved) : '';
  } catch {
    return '';
  }
}

export function ServerPicker({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const change = async () => {
    setError('');
    const host = window.HousekeeperBridge;
    if (!host) {
      setOpen(true);
      return;
    }
    // The native app validates the address and changes its trusted WebView origin.
    if (typeof host.changeServer !== 'function') {
      setError('请从应用的原生设置切换服务器，或先更新应用。');
      return;
    }
    try {
      const response = await host.changeServer();
      const result = typeof response === 'string' ? JSON.parse(response) : response;
      if (result?.ok === false) setError('未能打开服务器设置，请从应用的原生设置切换。');
    } catch {
      setError('无法打开服务器设置，请从应用的原生设置切换。');
    }
  };
  return <>
    <div className="server-picker">
      <Server size={17} />
      <span className="grow">当前服务器 <bdi>{location.origin}</bdi></span>
      <button className="text-btn" type="button" disabled={disabled} onClick={change}>切换服务器</button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {open && <ServerDialog close={() => setOpen(false)} />}
  </>;
}

function ServerDialog({ close }: { close: () => void }) {
  const windows = !!sessionStorage.getItem('hk_win');
  const [recent, setRecent] = useState(recentAddress);
  const [remember, setRemember] = useState(true);
  const [input, setInput] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const sameHost = !!target && new URL(target).hostname === location.hostname;
  const review = (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const origin = normalizeServerAddress(input);
      if (origin === location.origin) throw new Error('当前已连接到这个服务器');
      setError('');
      setTarget(origin);
    } catch (err) {
      setError(errorText(err));
    }
  };
  const forget = () => {
    localStorage.removeItem(recentKey);
    if (input === recent) setInput('');
    setRecent('');
  };
  const confirm = async () => {
    if (!target || busy) return;
    setError('');
    setBusy(true);
    try {
      // HttpOnly cookies are shared by different ports on the same host.
      if (sameHost && !signedOut) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
        setStoredToken('');
        setSignedOut(true);
        await clearLocalReminders();
      }
      if (windows) {
        const result = await switchWindowsServer(target);
        if (!result.ok) throw new Error('桌面端未能打开目标服务器，请检查地址并重启启动器。');
      } else {
        if (remember) localStorage.setItem(recentKey, target);
        else forget();
        const link = document.createElement('a');
        link.href = target;
        link.rel = 'noreferrer';
        link.referrerPolicy = 'no-referrer';
        link.click();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return <Dialog title={target ? '确认切换服务器' : '切换服务器'} onClose={() => {
    if (busy) return;
    if (signedOut) window.location.replace('/');
    else close();
  }}>
    {!target ? <form className="stack server-form" onSubmit={review}>
      <label>服务器 IP 或域名
        <input required autoComplete="off" autoCapitalize="none" inputMode="url" spellCheck={false}
          placeholder="192.168.1.10:8443 或 home.example.com" value={input}
          onChange={e => { setInput(e.target.value); setError(''); }} />
      </label>
      <small>默认使用 HTTPS。可填写端口或完整根地址，服务器需提供有效证书。仅本机开发可使用 HTTP。</small>
      {windows ? <small>切换后，Windows 启动器将记住新服务器。</small> : <>
        {recent && <div className="actions">
          <small>最近使用</small>
          <button className="text-btn grow" type="button" onClick={() => { setInput(recent); setError(''); }}><bdi>{recent}</bdi></button>
          <button className="text-btn danger" type="button" onClick={forget}>清除</button>
        </div>}
        <label className="check"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
          在本机此站点记住最近地址</label>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn primary">核对地址<ArrowRight size={17} /></button>
    </form> : <div className="stack">
      <div><small>当前服务器</small><bdi>{location.origin}</bdi></div>
      <div><small>即将打开</small><strong><bdi>{target}</bdi></strong></div>
      <p className="muted">请确认你信任此服务器。切换只影响这台设备，账号和家庭资料不会迁移。</p>
      {sameHost && <p className="notice">同一主机的端口共享登录凭据。为保护账号，将先退出当前登录。</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => { setTarget(''); setError(''); }}>返回修改</button>
        <button type="button" className="btn primary grow" disabled={busy} onClick={confirm}>
          {busy ? '正在切换…' : '确认切换'}
        </button>
      </div>
    </div>}
  </Dialog>;
}
