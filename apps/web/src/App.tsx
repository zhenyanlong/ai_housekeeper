import { useCallback, useEffect, useState } from 'react';
import { Activity, CalendarDays, House, LogOut, MessageCircle, Package, Users, X } from 'lucide-react';
import type { FamilySummary, HousekeeperBridge } from '@housekeeper/shared';
import { apiFetch, getStoredToken, nativeBridge, setStoredToken, openFamilyEvents, clearLocalReminders } from './api';
import { Brand, errorText, type Tab, useResource } from './ui';
import { AuthView, type Session } from './components/AuthView';
import { HomeView, type DashboardData } from './components/HomeView';
import { ChatView } from './components/ChatView';
import { InventoryView } from './components/InventoryView';
import { ScheduleView, useReminders } from './components/ScheduleView';
import { FamilyView } from './components/FamilyView';
import { ProgressPage } from './components/ProgressPage';
import { WhaleCompanion } from './components/WhaleCompanion';
import { ThemeButton } from './components/ThemePicker';

const tabs = [
  { id: 'home', label: '首页', icon: House },
  { id: 'chat', label: '管家', icon: MessageCircle },
  { id: 'inventory', label: '物品', icon: Package },
  { id: 'schedule', label: '日程', icon: CalendarDays },
  { id: 'family', label: '家庭', icon: Users },
] as const;
const titles = { home: '家庭概览', chat: '管家对话', inventory: '家庭物品', schedule: '家庭日程', family: '我的家庭', progress: '运行状态' };
const isProgress = () => window.location.pathname === '/progress';
type Platform = Awaited<ReturnType<HousekeeperBridge['getPlatformInfo']>>;

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(!!getStoredToken());
  const [error, setError] = useState('');
  const loadSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) return;
    const me = await apiFetch<Session>('/api/me');
    if (token === getStoredToken()) setSession(me);
  }, []);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === 'hk_family_changed' || event.key === 'hk_signed_in') window.location.replace('/');
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  useEffect(() => {
    if (!getStoredToken()) return;
    loadSession().catch(err => setError(errorText(err))).finally(() => setBooting(false));
  }, [loadSession]);

  const logout = async () => {
    if (getStoredToken()) {
      await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    }
    setStoredToken('');
    setSession(null);
    setError('');
    window.history.replaceState(null, '', '/');
    await clearLocalReminders().catch(() => undefined);
  };

  if (booting || error) return <main className="centered">
    <Brand />{error ? <><p role="alert">{error}</p><button className="btn primary" onClick={() => location.reload()}>重试</button>
      <button className="text-btn" onClick={logout}>返回登录</button></> : '正在加载家庭信息…'}
  </main>;
  const family = session?.families.find(f => f.id === session.activeFamilyId);
  if (!session || !family) return <AuthView onAuthed={setSession} />;
  // Reset all family-specific views and timers at one boundary.
  return <Workspace key={session.user.id + ':' + family.id} session={session} family={family}
    reload={loadSession} logout={logout} />;
}

function Workspace({ session, family, reload, logout }: {
  session: Session; family: FamilySummary; reload: () => Promise<void>; logout: () => Promise<void>;
}) {
  const { user, families } = session;
  const [tab, setTab] = useState<Tab>('home');
  const [progress, setProgress] = useState(isProgress);
  const [platform, setPlatform] = useState<Platform>();
  const [prompt, setPrompt] = useState('');
  const [toast, notify] = useState('');
  const [connected, setConnected] = useState(false);
  const [revisions, setRevisions] = useState({ inventory: 0, schedule: 0, chat: 0, family: 0 });
  const dashboard = useResource<DashboardData>('/api/family/dashboard');
  const handleReminder = useReminders(!!platform?.supportsNativeReminder, revisions.schedule, notify);
  const scheduleChanged = () => {
    dashboard.reload();
    if (!connected) setRevisions(prev => ({ ...prev, schedule: prev.schedule + 1 }));
  };

  function open(next: Tab | 'progress') {
    if ((next === 'progress') !== isProgress()) {
      window.history.pushState(null, '', next === 'progress' ? '/progress' : '/');
    }
    setProgress(next === 'progress');
    if (next !== 'progress') setTab(next);
    if (next !== 'chat') setPrompt('');
    if (next === 'home') dashboard.reload();
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    nativeBridge.getPlatformInfo().then(setPlatform).catch(() => {});
    const pop = () => setProgress(isProgress());
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => notify(''), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const stream = openFamilyEvents();
    const refresh = (key: keyof typeof revisions) => {
      setRevisions(previous => ({ ...previous, [key]: previous[key] + 1 }));
      if (key !== 'chat') dashboard.reload();
    };
    stream.onopen = () => {
      setConnected(true);
      dashboard.reload();
      setRevisions(prev => ({ inventory: prev.inventory + 1, schedule: prev.schedule + 1, chat: prev.chat + 1, family: prev.family + 1 }));
    };
    stream.onerror = () => setConnected(false);
    stream.addEventListener('inventory_updated', () => refresh('inventory'));
    stream.addEventListener('schedule_updated', () => refresh('schedule'));
    stream.addEventListener('cron_updated', () => refresh('schedule'));
    stream.addEventListener('memory_updated', () => refresh('family'));
    stream.addEventListener('chat_message', () => refresh('chat'));
    stream.addEventListener('notification', event => {
      try {
        const { payload } = JSON.parse((event as MessageEvent).data);
        if (!payload?.title) return;
        notify([payload.title, payload.body].filter(Boolean).join(' · '));
        if (!handleReminder(payload.scheduleId, payload.dueAt)) {
          void nativeBridge.showNotification(payload.title, payload.body || '').catch(() => {});
        }
        dashboard.reload();
      } catch { /* Ignore malformed events and continue receiving updates. */ }
    });
    return () => stream.close();
  }, [dashboard.reload, handleReminder]);

  const nav = tabs.map(({ id, label, icon: Icon }) => (
    <button key={id} aria-current={!progress && tab === id ? 'page' : undefined} onClick={() => open(id)}>
      <Icon size={21} />{label}
    </button>
  ));
  return <div className={'app-shell' + (user.elderMode ? ' elder-mode' : '')}>
    <aside className="sidebar">
      <Brand />
      <nav aria-label="主导航">{nav}</nav>
      <div className="side-footer">
        <button onClick={() => open('progress')} aria-current={progress ? 'page' : undefined}><Activity size={19} />运行状态</button>
        <button onClick={logout}><LogOut size={19} />退出登录</button>
      </div>
    </aside>
    <main className="main">
      <header className="topbar">
        <div className="whale-title">
          <WhaleCompanion userId={user.id} dashboard={dashboard.data} navigate={open} />
          <h1>{titles[progress ? 'progress' : tab]}</h1>
        </div>
        <div className="profile">
          <button className="connection" title="查看运行状态" onClick={() => open('progress')}
            aria-label={connected ? '实时同步，查看运行状态' : '正在连接，查看运行状态'}>
            <span className={connected ? 'dot online' : 'dot'} /><span>{connected ? '实时同步' : '正在连接'}</span>
          </button>
          <ThemeButton />
          <button className="identity" onClick={() => open('family')} title="管理家庭" aria-label={'管理家庭，' + family.name}>
            <span className="avatar">{Array.from(user.displayName)[0]}</span><strong>{family.name}</strong>
          </button>
        </div>
      </header>
      <div className="content">
        {progress ? <ProgressPage onEnterApp={() => open(tab)} /> : <>
          {tab === 'home' && <HomeView user={user} family={family} dashboard={dashboard} scheduleChanged={scheduleChanged} notify={notify}
            onQuickAsk={text => { setPrompt(text); open('chat'); }} open={open} />}
          {tab === 'chat' && <ChatView pendingPrompt={prompt} notify={notify} revision={revisions.chat}
            onClearPendingPrompt={() => setPrompt('')} onDataMutated={dashboard.reload} family={family} />}
          {tab === 'inventory' && <InventoryView onChanged={dashboard.reload} revision={revisions.inventory} notify={notify} />}
          {tab === 'schedule' && <ScheduleView onChanged={scheduleChanged} revision={revisions.schedule}
            notify={notify} native={!!platform?.supportsNativeReminder} />}
          {tab === 'family' && <FamilyView user={user} families={families} family={family} reload={reload}
            notify={notify} revision={revisions.family} logout={logout} platform={platform} />}
        </>}
      </div>
    </main>
    <nav className="mobile-nav" aria-label="移动端导航">{nav}</nav>
    {toast && <div className="toast" role="status"><span>{toast}</span>
      <button className="icon-btn" aria-label="关闭提示" onClick={() => notify('')}><X size={16} /></button>
    </div>}
  </div>;
}
