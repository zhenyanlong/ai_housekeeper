import { useEffect, useRef, useState } from 'react';
import { CalendarDays, MessageCircle, Minimize2, Waves, X } from 'lucide-react';
import type { DashboardData } from './HomeView';
import { displayTime, type Tab } from '../ui';
import './whale.css';

export function WhaleCompanion({ userId, dashboard, navigate }: {
  userId: string; dashboard?: DashboardData; navigate: (tab: Tab) => void;
}) {
  const key = 'hk_whale_folded_' + userId;
  const [folded, setFolded] = useState(() => localStorage.getItem(key) === '1');
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const next = dashboard?.upcomingSchedules[0];
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const fold = (state: boolean) => {
    setFolded(state);
    setOpen(false);
    if (state) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
    trigger.current?.focus();
  };
  const go = (tab: Tab) => { setOpen(false); navigate(tab); };
  const label = folded ? '唤回小澜' : open ? '关闭小澜的气泡' : '和小澜打招呼';
  return <div ref={root} className={'whale' + (folded ? ' folded' : '')}>
    <button ref={trigger} className="whale-trigger" aria-label={label} title={label}
      aria-expanded={open} onClick={() => folded ? fold(false) : setOpen(!open)}>
      {folded ? <Waves /> : <img src="/whale.svg" alt="" draggable={false} />}
    </button>
    {open && <section className="whale-bubble" aria-label="小澜的气泡">
      <div className="whale-greeting">
        <strong>嗨，我是小澜！</strong>
        <button className="icon-btn" title="收起小澜" aria-label="收起小澜" onClick={() => fold(true)}><Minimize2 size={17} /></button>
        <button className="icon-btn" aria-label="关闭气泡" onClick={() => { setOpen(false); trigger.current?.focus(); }}><X size={18} /></button>
      </div>
      {next ? <p><small>{Date.parse(next.dueAt) < Date.now() ? '还没完成' : '下一条日程'} · {displayTime(next.dueAt)}</small>
        <span>{next.title}</span></p> : <p>{dashboard ? '暂时没有待办。要记点什么吗？' : '要看看日程，还是聊一会儿？'}</p>}
      <div className="actions">
        <button className="btn grow" onClick={() => go('schedule')}><CalendarDays size={17} />日程</button>
        <button className="btn primary grow" onClick={() => go('chat')}><MessageCircle size={17} />聊聊</button>
      </div>
    </section>}
  </div>;
}
