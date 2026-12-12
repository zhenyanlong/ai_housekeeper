import { useState } from 'react';
import { Minus, Package, Pencil, Plus, Search, ShoppingCart, Trash2 } from 'lucide-react';
import { apiFetch } from '../api';
import { Dialog, errorText, Loading, localDate, type Notify, useAction, useResource } from '../ui';
import type { InventoryItem } from '@housekeeper/shared';

export function InventoryView({ onChanged, revision, notify }: {
  onChanged: () => void; revision: number; notify: Notify;
}) {
  const inventory = useResource<{ items: InventoryItem[] }>('/api/inventory', revision);
  const items = inventory.data?.items || [];
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [shopping, setShopping] = useState(false);
  const [editor, edit] = useState<InventoryItem | 'add'>();
  const [error, setError] = useState('');
  const { busy, run } = useAction(notify);
  const item = editor === 'add' ? undefined : editor;
  const categories = Array.from(new Set(['日用品', '药品', '食品', '家电耗材', '证件', '其他', ...items.map(i => i.category)]));
  const filtered = items.filter(i => (!category || i.category === category)
    && (!shopping || i.quantity <= i.lowStockThreshold)
    && [i.name, i.location, i.notes, i.category].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const refresh = () => { inventory.reload(); onChanged(); };
  const change = (record: InventoryItem, delta?: number) => run(async () => {
    if (!delta && !confirm('确认从家庭物品中删除「' + record.name + '」？')) return;
    await apiFetch('/api/inventory/' + record.id, {
      method: delta ? 'PATCH' : 'DELETE',
      body: delta ? JSON.stringify({ quantity: Math.max(0, record.quantity + delta), expiresAt: record.expiresAt }) : undefined,
    });
    refresh();
  });
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    run(async () => {
      try {
        await apiFetch(item ? '/api/inventory/' + item.id : '/api/inventory', {
          method: item ? 'PATCH' : 'POST',
          body: JSON.stringify({ ...values, expiresAt: values.expiresAt || null,
            quantity: Number(values.quantity), lowStockThreshold: Number(values.lowStockThreshold) }),
        });
        edit(undefined);
        refresh();
        notify('已保存家庭物品');
      } catch (err) { setError(errorText(err)); }
    });
  };
  return <div className="stack">
    <section className="card">
      <div className="section-title">
        <h2><Package />物品清单 · {items.length}</h2>
        <button className="btn primary" onClick={() => { edit('add'); setError(''); }}><Plus size={17} />添加物品</button>
      </div>
      <div className="actions">
        <div className="field grow wide"><Search /><input type="search" aria-label="搜索物品" value={search}
          onChange={e => setSearch(e.target.value)} placeholder="搜物品、位置或备注" /></div>
        <select className="compact" aria-label="筛选分类" value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">全部分类</option>{categories.map(c => <option key={c}>{c}</option>)}
        </select>
        <button className={'btn ' + (shopping ? 'soft' : '')} aria-pressed={shopping} onClick={() => setShopping(!shopping)}>
          <ShoppingCart size={16} />待补货
        </button>
      </div>
    </section>
    {!inventory.data ? <Loading {...inventory} /> : !filtered.length ?
      <p className="empty">{items.length ? '没有符合筛选条件的物品' : '还没有物品，先为家里添加一件吧。'}</p>
      : <div className="grid">{filtered.map(record => <article key={record.id} className="card">
        <div className="row">
          <div className="grow">
            <h3>{record.name}</h3><small>{record.category} · {record.location || '未记录位置'}</small>
          </div>
          {record.quantity <= record.lowStockThreshold && <span className="tag amber">待补货</span>}
          <button className="icon-btn" aria-label={'编辑' + record.name} onClick={() => { edit(record); setError(''); }}><Pencil size={17} /></button>
        </div>
        {record.expiresAt && <small className={record.expiresAt < localDate().slice(0, 10) ? 'danger' : 'muted'}>{record.expiresAt} 到期</small>}
        {record.notes && <p className="muted">{record.notes}</p>}
        <div className="row">
          <button className="icon-btn" aria-label={'删除' + record.name} disabled={busy} onClick={() => change(record)}><Trash2 size={17} /></button>
          <div className="grow" />
          <button className="btn" aria-label={'减少' + record.name} disabled={busy || !record.quantity} onClick={() => change(record, -1)}><Minus size={16} /></button>
          <strong>{record.quantity} {record.unit}</strong>
          <button className="btn" aria-label={'增加' + record.name} disabled={busy} onClick={() => change(record, 1)}><Plus size={16} /></button>
        </div>
      </article>)}</div>}
    {editor && <Dialog title={item ? '编辑物品' : '添加物品'} onClose={() => edit(undefined)}>
      <form className="form-grid" onSubmit={save}>
        <label>物品名称<input name="name" defaultValue={item?.name} placeholder="例如，洗衣液" required /></label>
        <label>分类<select name="category" defaultValue={item?.category}>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>数量<input name="quantity" type="number" min="0" step="any" defaultValue={item?.quantity ?? 1} required /></label>
        <label>单位<input name="unit" defaultValue={item?.unit || '件'} required /></label>
        <label>存放位置<input name="location" defaultValue={item?.location} placeholder="例如，阳台柜子" /></label>
        <label>到期日<input name="expiresAt" type="date" defaultValue={item?.expiresAt || ''} /></label>
        <label>补货提醒余量<input name="lowStockThreshold" type="number" min="0" step="any" defaultValue={item?.lowStockThreshold ?? 1} required /></label>
        <label>备注<input name="notes" defaultValue={item?.notes} /></label>
        {error && <p className="error full" role="alert">{error}</p>}
        <button className="btn primary full" disabled={busy}>保存</button>
      </form>
    </Dialog>}
  </div>;
}
