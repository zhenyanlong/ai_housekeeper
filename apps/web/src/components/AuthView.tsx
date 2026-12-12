import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, UserRound } from 'lucide-react';
import { APP_NAME, type FamilySummary, type UserProfile } from '@housekeeper/shared';
import { apiFetch, setStoredToken } from '../api';
import { Brand, errorText, Loading, Scenery, useResource } from '../ui';
import { ThemeButton } from './ThemePicker';
import { ServerPicker } from './ServerPicker';
import { WelcomePortrait } from './WhalePortrait';

export interface Session {
  user: UserProfile;
  activeFamilyId: string;
  families: FamilySummary[];
}

interface Bootstrap {
  demo: boolean;
  canCreate: boolean;
  requiresSetupCode: boolean;
}

export function AuthView({ onAuthed }: { onAuthed: (session: Session) => void }) {
  const bootstrap = useResource<Bootstrap>('/api/bootstrap');
  const [register, setRegister] = useState(false);
  const [join, setJoin] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const joining = join || !bootstrap.data?.canCreate;
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (loading || (register && !bootstrap.data)) return;
    const form = new FormData(e.currentTarget);
    setLoading(true);
    setError('');
    try {
      const result = await apiFetch<Session & { token: string }>(
        register ? '/api/auth/register' : '/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ ...Object.fromEntries(form), elderMode: register ? form.has('elderMode') : undefined }),
        });
      const { token, ...session } = result;
      setStoredToken(token);
      onAuthed(session);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  };

  return <main className="auth">
    <section className="welcome">
      <div className="welcome-header"><Brand /><ThemeButton /></div>
      <div className="welcome-copy">
        <h1>家里的大小事，<br />一起记得。</h1>
        <p>和家人共享日程、管理物品，留住生活的点滴。</p>
      </div>
      <Scenery />
    </section>
    <section className="auth-area">
      <div className="auth-form">
        <WelcomePortrait />
        <h2>{register ? '创建账号' : '欢迎回家'}</h2>
        <p className="muted">{register ? '每位家庭成员都能拥有自己的账号。' : `登录${APP_NAME}，看看家里有什么新鲜事。`}</p>
        <ServerPicker disabled={loading} />
        {bootstrap.data?.demo && <p className="notice">当前为演示环境，请勿填写真实家庭信息。</p>}
        <form key={String(register)} className="stack" onSubmit={submit}>
          <label>用户名
            <span className="field"><UserRound /><input name="username" autoComplete="username" required placeholder="请输入用户名" /></span>
          </label>
          <label>密码
            <span className="field"><KeyRound /><input name="password" required
              autoComplete={register ? 'new-password' : 'current-password'}
              type={reveal ? 'text' : 'password'} minLength={register ? 10 : undefined}
              placeholder={register ? '至少 10 位' : '请输入密码'} />
              <button className="icon-btn" type="button" aria-label={reveal ? '隐藏密码' : '显示密码'}
                onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff /> : <Eye />}</button>
            </span>
          </label>
          {register && (!bootstrap.data ? <Loading {...bootstrap} /> : <>
            <label>家人怎么称呼你<input name="displayName" placeholder="选填，默认使用用户名" /></label>
            {bootstrap.data.canCreate && <div className="segmented" role="group" aria-label="选择家庭">
              <button type="button" aria-pressed={!joining} onClick={() => setJoin(false)}>创建新家庭</button>
              <button type="button" aria-pressed={joining} onClick={() => setJoin(true)}>加入已有家庭</button>
            </div>}
            {joining
              ? <label>家庭邀请码<input name="inviteCode" required autoComplete="off" placeholder="向家人索取邀请码" /></label>
              : <>
                <label>家庭名称<input name="familyName" placeholder="例如，向阳小屋" required /></label>
                {bootstrap.data.requiresSetupCode &&
                  <label>首次初始化码<input type="password" name="setupCode" required autoComplete="off" placeholder="由服务管理员提供" /></label>}
              </>}
            <label className="check"><input type="checkbox" name="elderMode" />启用大字模式</label>
          </>)}
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn primary submit" disabled={loading || (register && !bootstrap.data)}>
            {loading ? '请稍候…' : register ? '注册并进入' : '登录'}<ArrowRight size={18} />
          </button>
        </form>
        <div className="auth-switch">{register ? '已有账号？' : '还没有账号？'}
          <button className="text-btn" disabled={loading} onClick={() => {
            setRegister(!register);
            setReveal(false);
            setError('');
          }}>{register ? '返回登录' : '注册账号'}</button>
        </div>
      </div>
    </section>
  </main>;
}
