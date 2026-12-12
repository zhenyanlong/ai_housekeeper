import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CalendarDays, Expand, MessageCircle, Minimize2, Waves, X } from 'lucide-react';
import type { DashboardData } from './HomeView';
import { displayTime, type Tab } from '../ui';
import { PortraitPicker, PortraitViewer, WhalePortrait } from './WhalePortrait';
import { createPreference } from './whalePreferences.mjs';

export function WhaleCompanion({ userId, dashboard, navigate }: {
  userId: string; dashboard?: DashboardData; navigate: (tab: Tab) => void;
}) {
  const folding = useMemo(() => createPreference('hk_whale_folded_' + userId, ['0', '1']), [userId]);
  const folded = useSyncExternalStore(folding.subscribe, folding.getSnapshot).value === '1';
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const next = dashboard?.upcomingSchedules[0];
  useEffect(() => { if (folded) setOpen(false); }, [folded]);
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
    folding.select(state ? '1' : '0');
    setOpen(false);
    trigger.current?.focus();
  };
  const go = (tab: Tab) => { setOpen(false); navigate(tab); };
  const label = folded ? '展开鲸鱼娘' : open ? '关闭管家气泡' : '打开鲸鱼娘气泡和立绘';
  return <div ref={root} className={'whale' + (folded ? ' folded' : '')}>
    <button ref={trigger} className="whale-trigger" aria-label={label} title={label}
      aria-expanded={open} onClick={() => folded ? fold(false) : setOpen(!open)}>
      {folded ? <Waves /> : <WhalePortrait decorative />}
    </button>
    {open && <section className="whale-bubble" aria-label="鲸鱼娘的气泡">
      <div className="whale-greeting">
        <strong>鲸鱼娘</strong>
        <button className="icon-btn" title="收起鲸鱼娘" aria-label="收起鲸鱼娘" onClick={() => fold(true)}><Minimize2 size={17} /></button>
        <button className="icon-btn" aria-label="关闭气泡" onClick={() => { setOpen(false); trigger.current?.focus(); }}><X size={18} /></button>
      </div>
      {next ? <p><small>{Date.parse(next.dueAt) < Date.now() ? '还没完成' : '下一条日程'} · {displayTime(next.dueAt)}</small>
        <span>{next.title}</span></p> : <p>{dashboard ? '暂时没有待办。要记点什么吗？' : '要看看日程，还是聊一会儿？'}</p>}
      <div className="actions">
        <button className="btn grow" onClick={() => go('schedule')}><CalendarDays size={17} />日程</button>
        <button className="btn primary grow" onClick={() => go('chat')}><MessageCircle size={17} />聊聊</button>
      </div>
      <button className="whale-preview" type="button" aria-label="放大查看鲸鱼娘立绘"
        onClick={() => { setOpen(false); setPreview(true); }}>
        <WhalePortrait decorative /><Expand size={16} />
      </button>
      <PortraitPicker />
    </section>}
    {preview && <PortraitViewer close={() => { setPreview(false); trigger.current?.focus(); }} />}
  </div>;
}
