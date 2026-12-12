import { useCallback, useEffect, useRef, useState } from 'react';
import { AlarmClock, Bell, Check, Clock3, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { apiFetch, clearLocalReminders, nativeBridge } from '../api';
import { Dialog, displayTime, errorText, Loading, localDate, type Notify, useAction, useResource } from '../ui';
import type { CronTaskItem, ScheduleItem } from '@housekeeper/shared';

const repeats = { none: '不重复', daily: '每天', weekly: '每周', monthly: '每月', custom_days: '自定义天数' };
type Schedules = { schedules: ScheduleItem[] };

// Reconcile on this device even when another family member or the assistant made the change.
export function useReminders(supported: boolean, revision: number, notify: Notify) {
  const queued = useRef(new Map<string, string>());
  const chain = useRef(Promise.resolve());
  useEffect(() => {
    if (!supported) return;
    chain.current = chain.current.then(async () => {
      await clearLocalReminders();
      queued.current.clear();
    });
  }, [supported]);
  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    const { signal } = controller;
    chain.current = chain.current.then(async () => {
      if (signal.aborted) return;
      const { schedules } = await apiFetch<Schedules>('/api/schedules', { signal });
      const upcoming = schedules.filter(s => s.status === 'pending' && !s.notifiedAt && Date.parse(s.dueAt) > Date.now());
      const ids = new Set(upcoming.map(s => s.id));
      let failed = false;
      for (const id of queued.current.keys()) {
        if (signal.aborted) return;
        if (!ids.has(id)) {
          if ((await nativeBridge.cancelLocalReminder(id)).ok) queued.current.delete(id);
          else failed = true;
        }
      }
      for (const s of upcoming) {
        if (signal.aborted) return;
        if (queued.current.get(s.id) === s.dueAt) continue;
        const result = await nativeBridge.scheduleLocalReminder({
          id: s.id, title: '家庭日程提醒（' + s.assigneeName + '）', body: s.title, triggerAtIso: s.dueAt,
        });
        if (result.ok) queued.current.set(s.id, s.dueAt);
        else failed = true;
      }
      if (failed && !signal.aborted) notify('部分本机提醒未能同步，请检查系统通知与闹钟权限。');
    }).catch(() => {
      if (!signal.aborted) notify('本机提醒同步失败，请重新连接后再试。');
    });
    return () => controller.abort();
  }, [supported, revision, notify]);
  return useCallback((id?: string, due?: string) => !!id && !!due && queued.current.get(id) === due, []);
}

export function ScheduleView({ onChanged, revision, notify, native }: {
  onChanged: () => void; revision: number; notify: Notify; native: boolean;
}) {
  const schedules = useResource<Schedules>('/api/schedules', revision);
  const cron = useResource<{ tasks: CronTaskItem[] }>('/api/cron-tasks', revision);
  const [editor, edit] = useState<'schedule' | 'cron'>();
  const [error, setError] = useState('');
  const [permission, setPermission] = useState(() => 'Notification' in window ? Notification.permission : undefined);
  const { busy, run } = useAction(notify);
  const refresh = () => { schedules.reload(); cron.reload(); onChanged(); };
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    setError('');
    run(async () => {
      try {
        if (editor === 'schedule') {
          const due = new Date(String(values.dueAt));
          if (!(due.getTime() > Date.now())) throw new Error('请选择未来的时间');
          values.dueAt = due.toISOString();
        }
        await apiFetch(editor === 'schedule' ? '/api/schedules' : '/api/cron-tasks', {
          method: 'POST', body: JSON.stringify(values),
        });
        edit(undefined);
        refresh();
        notify(editor === 'schedule' ? '家庭日程已保存' : '定时任务已保存');
      } catch (err) { setError(errorText(err)); }
    });
  };
  const change = (path: string, patch?: object) => run(async () => {
    if (!patch && !window.confirm('确认删除这条记录？家庭成员将无法再查看。')) return;
    await apiFetch(path, { method: patch ? 'PATCH' : 'DELETE', body: patch ? JSON.stringify(patch) : undefined });
    refresh();
  });
  const tasks = schedules.data?.schedules.slice().sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')
    || Date.parse(a.dueAt) - Date.parse(b.dueAt));
  return <div className="stack">
    <section className="card">
      <div className="section-title">
        <h2><AlarmClock />日程提醒</h2>
        <button className="btn primary" onClick={() => { edit('schedule'); setError(''); }}><Plus size={17} />添加日程</button>
      </div>
      <div className="actions muted">
        <span>{native ? '将自动尝试同步本机提醒，请允许系统通知。' : '网页打开并联网时可收到提醒，关闭网页后请回首页查看通知。'}</span>
        {!native && permission === 'default' && <button className="text-btn" onClick={() => run(async () => {
          setPermission(await Notification.requestPermission());
        })}><Bell size={16} />允许浏览器通知</button>}
      </div>
      {!tasks ? <Loading {...schedules} /> : !tasks.length ? <div className="empty">还没有日程，添加一项家庭待办吧。</div> :
        tasks.map(s => {
          const done = s.status === 'done';
          const path = '/api/schedules/' + s.id;
          return <div key={s.id} className="row">
            <button className={done ? 'tick checked' : 'tick'} disabled={busy}
              aria-label={(done ? '恢复' : '完成') + s.title} title={done ? '恢复待办' : '标为完成'}
              onClick={() => change(path, { status: done ? 'pending' : 'done' })}><Check size={15} /></button>
            <div className="grow"><strong>{s.title}</strong>
              <small>{displayTime(s.dueAt)} · {s.assigneeName} · {s.repeatRule === 'custom_days' ? '每 ' + s.repeatInterval + ' 天' : repeats[s.repeatRule]}</small>
              {s.description && <small>{s.description}</small>}
            </div>
            {(done || s.notifiedAt) && <span className="tag">{done ? '已完成' : '已提醒'}</span>}
            <button className="icon-btn" disabled={busy} aria-label={'删除' + s.title} onClick={() => change(path)}><Trash2 size={17} /></button>
          </div>;
        })}
    </section>
    <section className="card">
      <div className="section-title">
        <h2><Clock3 />定时任务</h2>
        <button className="btn" onClick={() => { edit('cron'); setError(''); }}><Plus size={17} />新建任务</button>
      </div>
      {!cron.data ? <Loading {...cron} /> : !cron.data.tasks.length ? <p className="muted">设置固定时间，自动汇总近期日程或物品情况。</p> :
        cron.data.tasks.map(task => {
          const path = '/api/cron-tasks/' + task.id;
          return <div key={task.id} className="row wrap">
            <div className="wide grow"><strong>{task.name}</strong><small>{task.prompt}</small>
              <small>{task.enabled ? '已启用' : '已暂停'} · 北京时间 · {task.cronExpr}</small>
            </div>
            <div className="actions">
              <button className="btn" disabled={busy} onClick={() => run(async () => {
                const response = await apiFetch<{ ok: boolean; result: string }>(path + '/run', { method: 'POST' });
                if (!response.ok) notify(response.result);
                refresh();
              })}><Play size={15} />运行</button>
              <button className="btn" disabled={busy} onClick={() => change(path, { enabled: !task.enabled })}>
                {task.enabled ? <><Pause size={15} />暂停</> : '启用'}
              </button>
              <button className="icon-btn" aria-label={'删除' + task.name} disabled={busy} onClick={() => change(path)}><Trash2 size={17} /></button>
            </div>
            {task.lastResult && <details className="line"><summary>上次运行 {task.lastRunAt && displayTime(task.lastRunAt)}</summary>
              <p className="pre">{task.lastResult}</p></details>}
          </div>;
        })}
    </section>
    {editor && <Dialog title={editor === 'schedule' ? '添加日程' : '新建定时任务'} onClose={() => edit(undefined)}>
      <form className="stack" onSubmit={save}>
        {editor === 'schedule' ? <>
          <label>日程名称<input required name="title" placeholder="例如，给绿植浇水" /></label>
          <label>提醒时间（本地时间）<input name="dueAt" type="datetime-local" required min={localDate()}
            defaultValue={localDate(new Date(Date.now() + 3600_000))} /></label>
          <div className="form-grid">
            <label>提醒对象<input name="assigneeName" defaultValue="全家人" required /></label>
            <label>重复<select name="repeatRule">
              <option value="none">不重复</option><option value="daily">每天</option>
              <option value="weekly">每周</option><option value="monthly">每月</option>
            </select></label>
          </div>
          <label>备注<textarea name="description" rows={2} placeholder="选填" /></label>
        </> : <>
          <label>任务名称<input name="name" placeholder="例如，家庭早报" required /></label>
          <label>执行时间（北京时间，Cron 表达式）<input name="cronExpr" required defaultValue="30 7 * * *" />
            <small>按分、时、日、月、星期填写。默认每天 07:30 运行。</small>
          </label>
          <label>交给管家的任务<textarea name="prompt" required placeholder="汇总今天的日程和需要补货的物品" /></label>
          <p className="muted">本地模式支持日程、库存、家庭记忆和早报。</p>
        </>}
        {error && <p role="alert" className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>保存</button>
      </form>
    </Dialog>}
  </div>;
}
