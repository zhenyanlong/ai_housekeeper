import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, LockKeyhole, MessageCirclePlus, Sparkles, Users, Volume2 } from 'lucide-react';
import type { ChatMessageItem, ConversationItem, FamilySummary } from '@housekeeper/shared';
import { apiFetch } from '../api';
import { Dialog, Dictate, displayTime, errorText, Loading, type Notify, useResource } from '../ui';

interface ChatProps {
  pendingPrompt: string;
  onClearPendingPrompt: () => void;
  onDataMutated: () => void;
  notify: Notify;
  revision: number;
  family: FamilySummary;
}

// Keep all message content in React text nodes, including literal HTML and links.
function ReplyText({ text }: { text: string }) {
  return <>{text.split(/\r?\n/).map((line, index) => {
    const quote = /^>\s?/.test(line);
    const content = line.replace(/^>\s?/, '').replace(/^-\s+/, '• ');
    const parts = content.split(/\*\*([^*]+)\*\*/g).map((part, key) =>
      key % 2 ? <strong key={key}>{part}</strong> : part);
    return quote ? <blockquote key={index}>{parts}</blockquote>
      : <div key={index}>{line ? parts : <br />}</div>;
  })}</>;
}

export function ChatView(props: ChatProps) {
  const list = useResource<{ conversations: ConversationItem[] }>('/api/conversations', props.revision);
  const [selected, setSelected] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const conversations = list.data?.conversations;
  // An ask from the home screen must never be redirected to a recently opened private chat.
  const current = selected
    ? conversations?.find(c => c.id === selected)
    : conversations?.find(c => c.scope === 'family') || (!props.pendingPrompt ? conversations?.[0] : undefined);
  useEffect(() => {
    if (!selected && current) setSelected(current.id);
  }, [selected, current]);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    try {
      const result = await apiFetch<{ id: string }>('/api/conversations', {
        method: 'POST', body: JSON.stringify(data),
      });
      setSelected(result.id);
      setCreating(false);
      list.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return <section className="chat card">
    <div className="actions">
      <select className="grow" aria-label="选择对话" value={current?.id || ''}
        onChange={e => { props.onClearPendingPrompt(); setSelected(e.target.value); }}>
        {!current && <option value="" disabled>选择对话</option>}
        {conversations?.map(c => <option key={c.id} value={c.id}>
          {c.scope === 'private' ? '私密' : '家庭'} · {c.title}
        </option>)}
      </select>
      <button className="btn" onClick={() => { setError(''); setCreating(true); }}><MessageCirclePlus size={17} />新对话</button>
    </div>
    {!conversations ? <Loading {...list} /> : !current
      ? <p className="empty">请选择或新建一条家庭对话。</p>
      : <Thread key={current.id} {...props} conversation={current} />}
    {creating && <Dialog title="新对话" onClose={() => setCreating(false)}>
      <form className="stack" onSubmit={create}>
        <label>对话名称<input name="title" placeholder="例如，周末出行" required /></label>
        <label>可见范围<select name="scope">
          <option value="family">家庭共享 · 所有家人可见</option>
          {!props.pendingPrompt && <option value="private">私密对话 · 仅自己可见，家庭数据只读</option>}
        </select></label>
        {error && <p role="alert" className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>创建对话</button>
      </form>
    </Dialog>}
  </section>;
}

function Thread({ conversation, pendingPrompt, onClearPendingPrompt, onDataMutated, notify, revision, family }:
  ChatProps & { conversation: ConversationItem }) {
  const privateChat = conversation.scope === 'private';
  const path = '/api/conversations/' + conversation.id + '/messages';
  const history = useResource<{ messages: ChatMessageItem[] }>(path, privateChat ? 0 : revision);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState('');
  const [reasoning, setReasoning] = useState(false);
  const [error, setError] = useState('');
  const sent = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const messages = history.data?.messages;
  const last = messages?.at(-1);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [last?.id, sending]);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const send = async (text: string) => {
    if (!text.trim() || sending) return;
    setSending(text.trim());
    setDraft('');
    setError('');
    try {
      const result = await apiFetch<{ assistantMessage: ChatMessageItem }>(path, {
        method: 'POST', body: JSON.stringify({ content: text.trim(), useReasoner: reasoning }),
      });
      if (result.assistantMessage?.toolActions?.length) onDataMutated();
    } catch (err) {
      setError(errorText(err));
      setDraft(text);
    } finally {
      setSending('');
      history.reload();
    }
  };
  useEffect(() => {
    if (!pendingPrompt || privateChat || sent.current) return;
    sent.current = true;
    onClearPendingPrompt();
    void send(pendingPrompt);
  }, [pendingPrompt, privateChat]);
  const speak = (text: string) => {
    window.speechSynthesis.cancel();
    const voice = new SpeechSynthesisUtterance(text.replace(/^(?:>|-)\s+/gm, '').replace(/[*#`]/g, ''));
    voice.lang = 'zh-CN';
    window.speechSynthesis.speak(voice);
  };
  return <>
    <div className="actions muted">
      <span className="grow">{privateChat ? <><LockKeyhole size={15} /> 仅自己可见 · 只能查询家庭数据</>
        : <><Users size={16} /> 家庭共享 · 全家可见</>}</span>
      {family.hasApiKey
        ? <label className="check"><input type="checkbox" checked={reasoning} onChange={e => setReasoning(e.target.checked)} />深度思考</label>
        : <span className="tag">本地模式</span>}
    </div>
    <div className="messages" role="log" aria-label="对话记录" ref={scroll}>
      {!messages ? <Loading {...history} /> : !messages.length && !sending
        ? <div className="empty"><Sparkles /><h2>今天想了解什么？</h2>
          <button className="btn" onClick={() => setDraft('最近有什么安排？')}>最近有什么安排？</button>
          <button className="btn" onClick={() => setDraft('有哪些物品需要补货？')}>有哪些物品需要补货？</button>
        </div> : messages.map(m => <article className={m.role === 'user' ? 'message human' : 'message'} key={m.id}>
          <small>{m.senderName} · {displayTime(m.createdAt)}</small>
          <div className="bubble">
            {m.reasoningContent && <details><summary>思考过程</summary><ReplyText text={m.reasoningContent} /></details>}
            {m.role === 'assistant' ? <ReplyText text={m.content} /> : m.content}
            {m.toolActions?.map((action, i) => <details key={i}>
              <summary><Check size={16} /> 查看操作结果</summary>{action.result}
            </details>)}
          </div>
          {m.role === 'assistant' && 'speechSynthesis' in window &&
            <button className="text-btn" onClick={() => speak(m.content)}><Volume2 />朗读</button>}
        </article>)}
      {sending && <>
        {last?.content !== sending && <div className="message human"><div className="bubble">{sending}</div></div>}
        <small>管家正在回复…</small>
      </>}
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <form className="composer" onSubmit={e => { e.preventDefault(); void send(draft); }}>
      <input aria-label="输入消息" disabled={!!sending} value={draft} onChange={e => setDraft(e.target.value)}
        placeholder={privateChat ? '私密提问，仅自己可见' : '发送到家庭对话…'} />
      <Dictate notify={notify} onText={text => setDraft(old => old + text)} />
      <button className="icon-btn primary" aria-label="发送" disabled={!!sending || !draft.trim()}><ArrowUp /></button>
    </form>
  </>;
}
