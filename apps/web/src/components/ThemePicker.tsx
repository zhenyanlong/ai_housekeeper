import { useState } from 'react';
import { Check, ChevronDown, Palette } from 'lucide-react';
import type { ThemeName } from '@housekeeper/shared';
import { selectTheme, useAppearance } from '../appearance';
import { themes } from '../theme.mjs';
import { Dialog } from '../ui';
import './theme-picker.css';

const names = Object.keys(themes) as ThemeName[];

function ThemeChoices() {
  const { value, temporary } = useAppearance();
  return <>
    <div className="theme-choices" role="group" aria-label="选择配色">
      {names.map(key => {
        const option = themes[key];
        return <button key={key} type="button" className="theme-option" data-theme={key}
          aria-pressed={key === value} onClick={() => selectTheme(key)}>
          <span className="theme-sample" aria-hidden="true">
            <img src={option.scene} alt="" />
            <span className="theme-check">{key === value && <Check size={15} />}</span>
          </span>
          <span className="theme-caption"><strong>{option.name}</strong><small>{option.colors}</small></span>
        </button>;
      })}
    </div>
    <small className="theme-note" role="status">
      {temporary ? '浏览器无法保存配色，刷新后可能需要重新选择。' : '只更改本机配色，家人的设备不受影响。'}
    </small>
  </>;
}

export function ThemeButton() {
  const [open, setOpen] = useState(false);
  const { theme } = useAppearance();
  return <>
    <button type="button" className="theme-trigger" aria-haspopup="dialog" aria-expanded={open}
      aria-label={'切换主题配色，当前为' + theme.name} title="切换主题配色" onClick={() => setOpen(true)}>
      <Palette size={19} /><span>{theme.name}</span><ChevronDown size={14} />
    </button>
    {open && <Dialog title="主题配色" onClose={() => setOpen(false)}><ThemeChoices /></Dialog>}
  </>;
}

export function ThemeSettings() {
  return <section className="card">
    <div className="section-title"><h2><Palette />主题配色</h2></div>
    <ThemeChoices />
  </section>;
}
