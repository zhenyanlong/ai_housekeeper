import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, Expand, Waves } from 'lucide-react';
import { Dialog } from '../ui';
import { createPortraitPreference } from './whalePreferences.mjs';
import './whale.css';

const preference = createPortraitPreference();
const art = {
  chibi: { label: 'Q 版', src: '/whale-chibi.png' },
  standard: { label: '标准比例', src: '/whale-standard.png' },
};
type Portrait = keyof typeof art;

function usePortrait() {
  return useSyncExternalStore(preference.subscribe, preference.getSnapshot);
}

export function WhalePortrait({ variant, decorative = false }: { variant?: Portrait; decorative?: boolean }) {
  const { value } = usePortrait();
  const active = variant ?? value;
  const { label, src } = art[active];
  const [failed, setFailed] = useState<Portrait>();
  return failed === active ? <Waves aria-label="立绘加载失败" /> :
    <img key={active} src={src} alt={decorative ? '' : '鲸鱼娘' + label + '立绘'} data-style={active}
      className="whale-art" draggable={false} onError={() => setFailed(active)} />;
}

export function PortraitPicker({ gallery = false }: { gallery?: boolean }) {
  const { value, temporary } = usePortrait();
  return <>
    <div className={gallery ? 'whale-picker gallery' : 'whale-picker'} role="group" aria-label="选择鲸鱼娘立绘">
      {(['chibi', 'standard'] as const).map(variant =>
        <button type="button" key={variant} aria-pressed={variant === value} onClick={() => preference.select(variant)}>
          {gallery && <WhalePortrait variant={variant} decorative />}
          <span>{variant === value && <Check size={15} />}{art[variant].label}</span>
        </button>)}
    </div>
    {temporary && <small role="status">本机存储不可用，立绘选择仅在当前页面生效。</small>}
  </>;
}

export function PortraitViewer({ close }: { close: () => void }) {
  return <Dialog title="鲸鱼娘立绘" onClose={close}>
    <div className="whale-viewer"><WhalePortrait /></div>
    <PortraitPicker />
  </Dialog>;
}

export function WelcomePortrait() {
  const [open, setOpen] = useState(false);
  return <>
    <button className="whale-welcome" type="button" aria-label="查看和切换鲸鱼娘立绘" title="切换立绘"
      onClick={() => setOpen(true)}><WhalePortrait decorative /></button>
    {open && <PortraitViewer close={() => setOpen(false)} />}
  </>;
}

function IllustrationCredits() {
  const [text, setText] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetch('/whale-credits.txt', { signal }).then(async response => {
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) throw new Error();
      const content = await response.text();
      if (!signal.aborted) setText(content.trim() || '暂无插画来源信息');
    }).catch(() => {
      if (!signal.aborted) setText('暂时无法读取插画来源，请收起后重新打开。');
    });
    return () => controller.abort();
  }, []);
  return <pre className="pre">{text || '正在读取…'}</pre>;
}

export function PortraitSettings() {
  const [open, setOpen] = useState(false);
  const [credits, setCredits] = useState(false);
  return <section className="card whale-settings">
    <div className="section-title">
      <h2><Waves />鲸鱼娘立绘</h2>
      <button className="text-btn" type="button" onClick={() => setOpen(true)}><Expand />放大查看</button>
    </div>
    <PortraitPicker gallery />
    <small>选择会同步到本机此站点的登录页和管家气泡。</small>
    <details onToggle={event => setCredits(event.currentTarget.open)}>
      <summary>插画来源</summary>
      {credits && <IllustrationCredits />}
    </details>
    {open && <PortraitViewer close={() => setOpen(false)} />}
  </section>;
}
