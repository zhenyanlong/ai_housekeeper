import { useState } from 'react';
import { ArrowRight, ArrowUp, BellRing, BookHeart, CalendarDays, Check, ChevronRight, Package, Sparkles, Users } from 'lucide-react';
import type { FamilySummary, InventoryItem, MemoryItem, ScheduleItem, UserProfile } from '@housekeeper/shared';
import { apiFetch } from '../api';
import { Dictate, displayTime, Loading, localDate, type Notify, type Tab, useAction } from '../ui';

export interface DashboardData {
  upcomingSchedules: ScheduleItem[];
  alertInventory: InventoryItem[];
  pinnedMemories: MemoryItem[];
  latestCron: { id: string; name: string; lastRunAt: string; lastResult: string } | null;
  members: Array<{ id: string; displayName: string; avatarEmoji: string; role: string }>;
  monthUsage: { totalTokens: number; callCount: number };
  notifications: Array<{ id: string; title: string; body: string; createdAt: string }>;
}

export function HomeView({ user, family, dashboard, scheduleChanged, onQuickAsk, open, notify }: {
  user: UserProfile;
  family: FamilySummary;
  dashboard: { data?: DashboardData; error?: string; reload: () => void };
  onQuickAsk: (text: string) => void;
  open: (tab: Tab) => void;
  notify: Notify;
  scheduleChanged: () => void;
}) {
  const [query, setQuery] = useState('');
  const { data, reload } = dashboard;
  const { busy, run } = useAction(notify);
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const complete = (s: ScheduleItem) => run(async () => {
    await apiFetch('/api/schedules/' + s.id, { method: 'PATCH', body: JSON.stringify({ status: 'done' }) });
    scheduleChanged();
    notify('已完成「' + s.title + '」');
  });
  return <div className="stack">
    <section className="hero">
      <img className="scenery" src="/garden.svg" alt="" />
      <div className="hero-copy">
        <div className="date">{now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</div>
        <h2>{greeting}，{user.displayName}</h2>
        <form className="composer" onSubmit={e => { e.preventDefault(); if (query.trim()) onQuickAsk(query.trim()); }}>
          <Sparkles size={20} />
          <input aria-label="向家庭管家提问" placeholder="问问管家，或记下一件事…" value={query}
            onChange={e => setQuery(e.target.value)} />
          <Dictate notify={notify} onText={text => setQuery(previous => previous + text)} />
          <button className="icon-btn primary" disabled={!query.trim()} aria-label="发送到家庭对话"><ArrowUp size={22} /></button>
        </form>
        <div className="suggestions">
          <span>全家可见</span>
          {['最近有什么安排？', '需要补货吗？'].map(text =>
            <button key={text} onClick={() => onQuickAsk(text)}>{text}</button>)}
        </div>
      </div>
    </section>
    {!data ? <Loading {...dashboard} /> : <>
      <div className="grid">
        <section className="card">
          <div className="section-title">
            <h2><CalendarDays />近期日程</h2>
            <button className="text-btn" onClick={() => open('schedule')}>全部日程<ChevronRight /></button>
          </div>
          {data.upcomingSchedules.length ? data.upcomingSchedules.map(s =>
            <div key={s.id} className="row">
              <button className="tick" disabled={busy} aria-label={'完成' + s.title} title="标为完成" onClick={() => complete(s)}><Check size={15} /></button>
              <div className="grow"><strong>{s.title}</strong><small>{s.assigneeName}</small></div>
              <time className={Date.parse(s.dueAt) < Date.now() ? 'danger' : ''}>{displayTime(s.dueAt)}</time>
            </div>) : <Empty icon={<CalendarDays />} text="还没有待办日程" action="添加日程" go={() => open('schedule')} />}
        </section>
        <section className="card">
          <div className="section-title">
            <h2><Package />物品提醒</h2>
            <button className="text-btn" onClick={() => open('inventory')}>全部物品<ChevronRight /></button>
          </div>
          {data.alertInventory.length ? data.alertInventory.map(item => <div key={item.id} className="row">
            <span className="mini-icon"><Package size={17} /></span>
            <div className="grow"><strong>{item.name}</strong>
              <small>剩余 {item.quantity} {item.unit}{item.location && ' · ' + item.location}{item.expiresAt && ' · ' + item.expiresAt + ' 到期'}</small>
            </div>
            <span className="tag amber">{item.expiresAt && item.expiresAt < localDate().slice(0, 10) ? '已过期' :
              item.quantity <= item.lowStockThreshold ? '待补货' : '即将到期'}</span>
          </div>) : <Empty icon={<Package />} text="暂无临期或缺货提醒" action="管理物品" go={() => open('inventory')} />}
        </section>
      </div>
      {data.latestCron && <details className="card">
        <summary><BellRing size={18} /> {data.latestCron.name} · {displayTime(data.latestCron.lastRunAt)}</summary>
        <p className="pre">{data.latestCron.lastResult}</p>
      </details>}
      <div className="grid">
        <section className="card">
          <div className="section-title">
            <h2><BookHeart />家庭记忆</h2>
            <button className="text-btn" disabled={busy} onClick={() => run(async () => {
              await apiFetch('/api/memories/dreaming', { method: 'POST' });
              reload();
              notify('家庭记忆已整理');
            })}><Sparkles />整理记忆</button>
          </div>
          {data.pinnedMemories.map(m => <div key={m.id} className="row">
            <div><strong>{m.title}</strong><small className="pre">{m.content}</small></div>
          </div>)}
          {!data.pinnedMemories.length && <p className="muted">在家庭对话里告诉管家，哪些事值得记住。</p>}
        </section>
        <section className="card">
          <div className="section-title">
            <h2><Users />我的家庭</h2>
            <button className="text-btn" onClick={() => open('family')}>家庭设置<ChevronRight /></button>
          </div>
          <div className="actions">{data.members.map(m => <div className="member" key={m.id}>
            <span className="avatar">{Array.from(m.displayName)[0]}</span>
            {m.displayName}{m.role === 'owner' && <small>户主</small>}
          </div>)}</div>
          <div className="row muted"><span className="grow">{family.hasApiKey ? 'DeepSeek 本月用量' : '本地模式'} · {data.monthUsage.callCount} 次调用</span>
            <span>{data.monthUsage.totalTokens.toLocaleString()} Token</span>
          </div>
        </section>
      </div>
      {data.notifications.length > 0 && <details className="card"><summary>最近通知</summary>
        {data.notifications.map(item => <div className="row" key={item.id}><div className="grow">
          <strong>{item.title}</strong><small>{displayTime(item.createdAt)}</small><p className="pre">{item.body}</p>
        </div></div>)}
      </details>}
    </>}
  </div>;
}

function Empty({ icon, text, action, go }: { icon: React.ReactNode; text: string; action: string; go: () => void }) {
  return <div className="empty"><div className="mini-icon">{icon}</div><p>{text}</p>
    <button className="text-btn" onClick={go}>{action}<ArrowRight /></button>
  </div>;
}
