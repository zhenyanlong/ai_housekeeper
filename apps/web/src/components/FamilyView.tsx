import { useState } from 'react';
import { BookHeart, Check, Download, KeyRound, LogOut, Settings2, Users } from 'lucide-react';
import type { FamilySummary, HousekeeperBridge, UserProfile } from '@housekeeper/shared';
import { apiFetch, clearLocalReminders, nativeBridge } from '../api';
import { Loading, localDate, type Notify, useAction, useResource } from '../ui';
import { ServerPicker } from './ServerPicker';
import { PortraitSettings } from './WhalePortrait';
import { ThemeSettings } from './ThemePicker';

export function FamilyView({ user, families, family, reload, notify, revision, logout, platform }: {
  user: UserProfile;
  families: FamilySummary[];
  family: FamilySummary;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
  notify: Notify;
  revision: number;
  platform?: Awaited<ReturnType<HousekeeperBridge['getPlatformInfo']>>;
}) {
  const { busy, run } = useAction(notify);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(family.defaultModel);
  const [file, setFile] = useState('');
  const bootstrap = useResource<{ localOnly: boolean }>('/api/bootstrap');
  const files = useResource<{ files: { relativePath: string }[] }>('/api/family/repo/files', revision);
  const preview = useResource<{ content: string }>(file ? '/api/family/repo/file?path=' + encodeURIComponent(file) : '', revision);
  const owner = family.role === 'owner';
  const switchTo = (path: string, params: object) => run(async () => {
    await apiFetch('/api/families' + path, { method: 'POST', body: JSON.stringify(params) });
    await clearLocalReminders();
    // Session cookies are shared across tabs. Invalidate every previous family view.
    localStorage.setItem('hk_family_changed', String(Date.now()));
    window.location.replace('/');
  });
  const settings = (clear = false) => run(async () => {
    if (clear && !confirm('确认清除全家使用的 DeepSeek 密钥？')) return;
    await apiFetch('/api/family/settings', {
      method: 'PATCH', body: JSON.stringify(clear ? { clearApiKey: true } : { apiKey: apiKey.trim() || undefined, defaultModel: model }),
    });
    setApiKey('');
    await reload();
    notify('家庭管家设置已更新');
  });
  const backup = () => run(async () => {
    const data = await apiFetch('/api/family/repo/export', { method: 'POST' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    link.download = family.name + '-家庭备份-' + localDate().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    files.reload();
    notify('家庭备份已生成，请妥善保管下载文件');
  });

  return <div className="stack">
    <section className="card">
      <div className="section-title"><h2><Users />{family.name}</h2><span className="tag">{owner ? '户主' : '成员'} · {family.memberCount} 人</span></div>
      {owner && family.inviteCode && <details className="row-details">
        <summary>邀请家人</summary>
        <p>家庭邀请码　<strong>{family.inviteCode}</strong></p>
        <small>仅发给信任的家人。持码者可加入并查看共享内容。</small>
      </details>}
      {families.length > 1 && <div className="actions">
        {families.map(f => <button key={f.id} className="btn" disabled={busy || f.id === family.id}
          onClick={() => switchTo('/switch', { familyId: f.id })}>{f.id === family.id && <Check size={16} />}{f.name}</button>)}
      </div>}
      <div className="grid">
        <form className="actions" onSubmit={e => { e.preventDefault(); switchTo('/join', Object.fromEntries(new FormData(e.currentTarget))); }}>
          <input className="grow" required name="inviteCode" placeholder="输入其他家庭的邀请码" aria-label="家庭邀请码" />
          <button className="btn" disabled={busy}>加入家庭</button>
        </form>
        <form className="actions" onSubmit={e => { e.preventDefault(); switchTo('', Object.fromEntries(new FormData(e.currentTarget))); }}>
          <input className="grow" required name="name" placeholder="输入新家庭名称" aria-label="新家庭名称" />
          <button className="btn" disabled={busy}>创建家庭</button>
        </form>
      </div>
    </section>
    <ThemeSettings />
    <PortraitSettings />
    {!bootstrap.data ? <Loading {...bootstrap} /> : bootstrap.data.localOnly ? <section className="card">
      <div className="section-title">
        <h2><Settings2 />管家模式</h2>
        <span className="tag">免费</span>
      </div>
      <p className="muted">当前仅使用本地规则处理家庭事务，不会调用收费模型。</p>
    </section> : <section className="card">
      <div className="section-title">
        <h2><KeyRound />DeepSeek 设置</h2>
        <span className="tag">{family.hasApiKey ? '已配置 ' + (family.maskedApiKey || '') : '本地模式'}</span>
      </div>
      <p className="muted">全家共享管家额度，密钥由户主管理。{family.hasApiKey ? ' 当前模型为 ' + family.defaultModel + '。' : '配置密钥后可使用在线模型。'}</p>
      {owner && <form className="form-grid" onSubmit={e => { e.preventDefault(); settings(); }}>
        <label>API 密钥<input type="password" autoComplete="off" placeholder={family.hasApiKey ? '留空保留现有密钥' : '输入 DeepSeek API Key'}
          value={apiKey} onChange={e => setApiKey(e.target.value)} /></label>
        <label>默认模型<select value={model} onChange={e => setModel(e.target.value)}>
          {Array.from(new Set(['deepseek-flash', 'deepseek-v4-pro', family.defaultModel])).map(m => <option key={m}>{m}</option>)}
        </select></label>
        <div className="actions full">
          <button className="btn primary" disabled={busy}>保存设置</button>
          <button className="btn" type="button" disabled={busy || (!apiKey.trim() && !family.hasApiKey)} onClick={() => run(async () => {
            const result = await apiFetch<{ ok: boolean; error?: string }>('/api/family/verify-key', {
              method: 'POST', body: JSON.stringify({ apiKey: apiKey.trim() || undefined }),
            });
            notify(result.ok ? '密钥验证通过' : result.error || '密钥验证失败');
          })}>验证密钥</button>
          {family.hasApiKey && <button className="text-btn danger" type="button" disabled={busy} onClick={() => settings(true)}>清除密钥</button>}
        </div>
      </form>}
    </section>}
    <section className="card">
      <div className="section-title"><h2><BookHeart />共享资料</h2>
        {owner && <button className="btn" disabled={busy} onClick={backup}><Download size={16} />导出家庭备份</button>}
      </div>
      {owner && <p className="muted">备份包含家庭共享消息和附件，不含私密对话。</p>}
      {!files.data ? <Loading {...files} /> : <div className="actions">
        {files.data.files.filter(f => f.relativePath.startsWith('memory/')).map(({ relativePath: path }) =>
          <button key={path} className={'btn ' + (file === path ? 'soft' : '')} onClick={() => setFile(file === path ? '' : path)}>
            {path.endsWith('family_memories.md') ? '家庭记忆' : path.endsWith('inventory_snapshot.md') ? '物品快照' : path}
          </button>)}
      </div>}
      {file && (preview.data ? <pre className="pre">{preview.data.content}</pre> : <Loading {...preview} />)}
    </section>
    <section className="card">
      <div className="section-title"><h2><Settings2 />{user.displayName} 的设置</h2>
        <button className="text-btn danger" onClick={logout}><LogOut />退出登录</button>
      </div>
      <div className="actions">
        <button className="btn" disabled={busy} aria-pressed={user.elderMode} onClick={() => run(async () => {
          await apiFetch('/api/me/preferences', { method: 'PATCH', body: JSON.stringify({ elderMode: !user.elderMode }) });
          await reload();
        })}>{user.elderMode ? '关闭大字模式' : '开启大字模式'}</button>
        <button className="btn" disabled={busy} onClick={() => run(async () => {
          const result = await nativeBridge.checkOtaUpdate(window.location.origin);
          notify(result.hasUpdate ? '发现新版 ' + result.latestVersion : '当前已是最新版 ' + result.currentVersion);
        })}>检查更新</button>
        {platform && <small>{platform.platform} · v{platform.webBundleVersion}</small>}
      </div>
      <ServerPicker disabled={busy} />
    </section>
  </div>;
}
