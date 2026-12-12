import { Activity, ArrowLeft, RefreshCw } from 'lucide-react';
import { Loading, useResource } from '../ui';

interface Progress {
  project: { webBundleVersion: string };
  runtimeHealth: {
    status: string;
    uptimeSeconds: number;
    activeSseClients: number;
    stats: Record<string, number>;
  };
}

export function ProgressPage({ onEnterApp }: { onEnterApp: () => void }) {
  const result = useResource<Progress>('/api/progress');
  const health = result.data?.runtimeHealth;
  return <section className="card">
    <div className="section-title">
      <button className="text-btn" onClick={onEnterApp}><ArrowLeft />返回</button>
      <button className="btn" onClick={result.reload}><RefreshCw size={16} />刷新</button>
    </div>
    {!health ? <Loading {...result} /> : <>
      <div className="section-title"><h2><Activity />家庭服务</h2>
        <span className="tag">{health.status === 'healthy' ? '运行正常' : health.status}</span></div>
      <p className="muted">版本 {result.data?.project.webBundleVersion} · 已运行 {Math.floor(health.uptimeSeconds / 60)} 分钟 · 本家庭有 {health.activeSseClients} 个实时连接</p>
      {Object.entries({ userCount: '家庭成员', inventoryCount: '物品记录', scheduleCount: '日程', memoryCount: '家庭记忆', cronCount: '定时任务', totalTokens: '累计 Token' })
        .map(([key, label]) => <div className="row" key={key}><span className="grow">{label}</span>
          <strong>{health.stats[key].toLocaleString()}</strong></div>)}
    </>}
  </section>;
}
