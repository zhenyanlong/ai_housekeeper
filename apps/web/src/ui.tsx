import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert, Mic, Square, X } from 'lucide-react';
import { apiFetch } from './api';
import { APP_NAME } from '@housekeeper/shared';
import { useAppearance } from './appearance';

export type Tab = 'home' | 'chat' | 'inventory' | 'schedule' | 'family';
export type Notify = (message: string) => void;
export const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';

export function localDate(date = new Date()) {
  const time = date.getTime() - date.getTimezoneOffset() * 60_000;
  return new Date(time).toISOString().slice(0, 16);
}

export function displayTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const time = localDate(date);
  const today = localDate();
  const day = time.slice(0, 10) === today.slice(0, 10) ? '今天'
    : time.slice(0, 4) === today.slice(0, 4) ? time.slice(5, 10).replace('-', '月') + '日'
    : time.slice(0, 10);
  return day + ' ' + time.slice(11);
}

export function useResource<T>(url: string, revision = 0) {
  const [snapshot, setSnapshot] = useState<{ url: string; data?: T; error?: string }>();
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce(value => value + 1), []);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    apiFetch<T>(url, { signal }).then(data => {
      if (!signal.aborted) setSnapshot({ url, data });
    }).catch(error => {
      if (!signal.aborted) setSnapshot({ url, error: errorText(error) });
    });
    return () => controller.abort();
  }, [url, revision, nonce]);
  // Keep previous results while refreshing, never across a change of resource.
  const result = snapshot?.url === url ? snapshot : undefined;
  return { data: result?.data, error: result?.error, reload };
}

export function useAction(notify: Notify) {
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  async function run(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      notify(errorText(error));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}

export function Loading({ error, reload }: { error?: string; reload: () => void }) {
  return error ? <div className="error" role="alert"><CircleAlert size={17} />{error}
    <button className="text-btn" onClick={reload}>重试</button>
  </div> : <p role="status" className="muted">正在加载…</p>;
}

export function Brand() {
  const { theme } = useAppearance();
  return <div className="brand"><img src={theme.mark} alt="" width="40" height="40" />{APP_NAME}</div>;
}

export function Scenery() {
  const { theme } = useAppearance();
  return <img className="scenery" src={theme.scene} alt="" />;
}

export function Dialog({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="section-title">
      <h2>{title}</h2>
      <button className="icon-btn" onClick={onClose} aria-label="关闭"><X /></button>
    </div>
    {children}
  </dialog>;
}

interface SpeechInput {
  lang: string;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: () => void;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechConstructor = new () => SpeechInput;

export function Dictate({ onText, notify }: { onText: (text: string) => void; notify: Notify }) {
  const host = window as Window & { SpeechRecognition?: SpeechConstructor; webkitSpeechRecognition?: SpeechConstructor };
  const Speech = host.SpeechRecognition || host.webkitSpeechRecognition;
  const current = useRef<SpeechInput>();
  const [active, setActive] = useState(false);
  useEffect(() => () => {
    const recording = current.current;
    current.current = undefined;
    recording?.abort();
  }, []);
  if (!Speech) return null;
  const toggle = () => {
    if (current.current) {
      current.current.stop();
      return;
    }
    const rec = current.current = new Speech();
    rec.lang = 'zh-CN';
    rec.onresult = e => {
      const text = e.results[0]?.[0]?.transcript;
      if (current.current === rec && text) onText(text);
    };
    rec.onend = () => {
      if (current.current === rec) {
        setActive(false);
        current.current = undefined;
      }
    };
    rec.onerror = () => {
      if (current.current === rec) notify('语音识别失败，请检查浏览器权限或改用文字输入');
      rec.onend();
    };
    try {
      setActive(true);
      rec.start();
    } catch {
      rec.onerror();
    }
  };
  const label = active ? '结束录音' : '语音输入';
  return <button type="button" aria-label={label} title={label} aria-pressed={active}
    className={active ? 'icon-btn danger' : 'icon-btn'} onClick={toggle}>
    {active ? <Square size={16} fill="currentColor" /> : <Mic size={19} />}
  </button>;
}
