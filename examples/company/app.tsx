import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowUp, ArrowUpRight, BookOpen, Check, ChevronDown, CircleCheck, Copy, Languages, Laptop, Menu, MessageSquare, Moon, Network, Plane, Plus, Server, SlidersHorizontal, Sun, X } from "lucide-react";
import type { Turn } from "./provider.ts";
import logo from "../../public/app-icon.svg";
import "../../src/styles.css";
import "./style.css";

type Service = { id: string; name: string; tool: string; description: string; sample: string; enabled: boolean };
type State = {
  busy: boolean;
  threads: { id: string; title: string; turns: Turn[] }[];
  catalog: Service[];
  company: string;
  personal: string;
};

function Mark({ tool }: { tool: string }) {
  const Icon = tool === "translate" ? Languages : tool === "flights" ? Plane : BookOpen;
  return <span className={"mark " + tool}><Icon size={19} aria-hidden /></span>;
}

function Mascot() {
  return <svg className="mascot" viewBox="0 0 240 104" aria-hidden>
    <path d="M20 73c11-39 65-40 55-13-6 16-38-8-11-30C94 5 129 15 148 30s42 37 65 2" stroke="var(--color-hairline)" fill="none" strokeDasharray="3 6" strokeLinecap="round" strokeWidth="1.8" />
    <g transform="translate(120 60) rotate(-7)" stroke="var(--color-ink)" strokeWidth="3.5" strokeLinejoin="round">
      <circle cx="-29" cy="-15" r="16" fill="var(--color-app)" />
      <circle cx="29" cy="-15" r="16" fill="var(--color-app)" />
      <path d="M-36 10Q-34-23 0-23T36 10Q38 30 0 30T-36 10" fill="var(--color-app)" />
      <path d="M-12-1v8M12-1v8" strokeLinecap="round" strokeWidth="5" />
      <path d="M-4 14Q0 19 5 14" fill="none" strokeLinecap="round" strokeWidth="2.8" />
      <path d="M-28 12l7 1m40 1 7-1" stroke="var(--identity-coral)" strokeLinecap="round" />
    </g>
    <path d="M183 29l40-19-11 37-10-14-9 9 2-13z" fill="var(--identity-blue)" />
    <path d="M194 30l22-14-14 17-9 9z" fill="var(--color-app)" opacity=".7" />
    <path d="M73 7q1 11 12 12-11 1-12 12-1-11-12-12 11-1 12-12M176 61q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9" fill="var(--identity-orange)" />
  </svg>;
}

function Transcript({ turn, retry }: { turn: Turn; retry: () => void }) {
  const [copied, setCopied] = useState(false);
  return <article>
    <div className="question">{turn.question}</div>
    <div className="author"><img src={logo} alt="" />个人助手<small>{turn.codex ? "Codex" : "本机"}</small></div>
    <details className="trace" onToggle={event => {
      if (event.currentTarget.open) event.currentTarget.closest("article")!.scrollIntoView({ block: "nearest" });
    }}>
      <summary><Network size={15} aria-hidden />{turn.finished ? (turn.service ? "协作记录 · " + turn.service : turn.codex ? "Codex 处理记录" : "本机处理记录") : turn.events.at(-1)?.label || "正在处理"}
        {turn.finished && <small>{((turn.finished - turn.started) / 1000).toFixed(1)} 秒</small>}
        <ChevronDown size={14} aria-hidden />
      </summary>
      <ol>{turn.events.map((event, i) => <li key={i}>
        <CircleCheck size={15} aria-hidden /><details open={event.label.startsWith("请求")}>
          <summary>{event.label}<ChevronDown size={13} aria-hidden /></summary>
          <p>{event.detail}</p>
        </details>
        <small>{((event.at - turn.started) / 1000).toFixed(2)} s</small>
      </li>)}</ol>
    </details>
    <div className="answer" aria-live="polite">{turn.error || turn.answer}</div>
    {turn.error && <button className="retry" onClick={retry}>重新发送</button>}
    {turn.answer && <button className="copy" aria-label="复制回答" title="复制回答" onClick={async () => {
      await navigator.clipboard.writeText(turn.answer!);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }}>{copied ? <Check size={16} /> : <Copy size={16} />}</button>}
  </article>;
}

function App() {
  const [state, setState] = useState<State>();
  const [threadId, setThread] = useState<string>();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [dark, setDark] = useState(localStorage.skin === "midnight");
  const [codex, setCodex] = useState(false);
  const [menu, setMenu] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const thread = state?.threads.find(t => t.id === threadId);
  const busy = !!pending || !!state?.busy;
  const turns = thread?.turns ?? [];
  const empty = !turns.length && !pending;

  useEffect(() => {
    localStorage.skin = document.documentElement.dataset.skin = dark ? "midnight" : "daylight";
  }, [dark]);
  useEffect(() => {
    void update();
  }, []);
  useEffect(() => {
    if (!state?.busy) return;
    const timer = setTimeout(() => void update(), 300);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [threadId, turns.length, turns.at(-1)?.finished, pending]);

  async function update(action?: { type: string; [key: string]: unknown }) {
    try {
      const response = await fetch("/demo", action ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) } : {});
      if (!response.ok) throw new Error();
      const next: State = await response.json();
      setState(next);
      if (action?.type === "ask") {
        setDraft("");
        if (!threadId) setThread(next.threads[0].id);
      } else if (!state && next.threads.length) {
        setThread(next.threads.find(t => !t.turns.at(-1)?.finished)?.id ?? next.threads[0].id);
      }
      setError("");
    } catch {
      setError("连接失败，请检查本地演示服务。");
    } finally {
      if (action?.type === "ask") setPending("");
    }
  }

  function send(question: string) {
    if (busy || !question.trim()) return;
    setPending(question.trim());
    void update({ type: "ask", thread: threadId, question: question.trim(), codex });
  }
  function select(id?: string) {
    setThread(id);
    setMenu(false);
    setDraft("");
    input.current?.focus();
  }
  function manage() {
    setMenu(false);
    dialog.current?.showModal();
  }

  if (!state) return <div role="status">{error ? <button onClick={() => void update()}>连接失败，点击重试</button> : "连接中…"}</div>;
  const available = state.catalog.filter(s => s.enabled);
  const composer = <div className="composer-area">
    <div className="compose">
      <textarea ref={input} rows={2} maxLength={1000} aria-label="发送消息" placeholder="给个人助手发消息…" value={draft}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send(draft);
          }
        }} />
      <div className="tools">
        <label><Laptop size={16} aria-hidden />
          <select aria-label="处理方式" value={codex ? "codex" : "local"} disabled={busy} onChange={e => setCodex(e.target.value === "codex")}>
            <option value="local">本地语义匹配</option><option value="codex">Codex 在线</option>
          </select><ChevronDown size={13} aria-hidden />
        </label>
        <button className="send" aria-label="发送" disabled={!draft.trim() || busy} onClick={() => send(draft)}><ArrowUp size={20} /></button>
      </div>
    </div>
    {codex && <p className="notice">本条消息将发送给 Codex，使用本机已登录的账号。</p>}
    {error && <button className="error" onClick={() => void update()}>{error} 点击重连</button>}
  </div>;

  return <div className="company-app" onKeyDown={e => { if (e.key === "Escape") setMenu(false); }}>
    {menu && <button className="scrim" aria-label="收起侧栏" onClick={() => setMenu(false)} />}
    <aside className={menu ? "expanded" : ""}>
      <div className="brand"><img src={logo} alt="" />OpenMausBot</div>
      <button className="new-chat" onClick={() => select()}><Plus size={17} aria-hidden />新对话</button>
      <section className="directory">
        <div className="group-title">企业服务<button title="管理服务" aria-label="管理服务" onClick={manage}><SlidersHorizontal size={15} /></button></div>
        {available.map(s => <button className="peer" key={s.id} onClick={() => { setDraft(s.sample); setMenu(false); input.current?.focus(); }}>
          <Mark tool={s.tool} /><span>{s.name}<small>{s.description}</small></span>
        </button>)}
        {!available.length && <button className="muted" onClick={manage}>发布企业服务</button>}
      </section>
      <div className="group-title">最近对话</div>
      <nav aria-label="最近对话">
        {!state.threads.length && <p className="muted">暂无对话</p>}
        {state.threads.map(t => <button key={t.id} className={threadId === t.id ? "selected" : ""} onClick={() => select(t.id)}>
          <MessageSquare size={15} aria-hidden /><span>{t.title}</span>
        </button>)}
      </nav>
      <div className="profile"><strong>林</strong><span>林晓<small>演示账号</small></span>
        <button aria-label={dark ? "切换浅色" : "切换深色"} onClick={() => setDark(!dark)}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
      </div>
    </aside>

    <main>
      <header><button aria-label="打开侧栏" className="mobile" onClick={() => setMenu(true)}><Menu size={19} /></button>
        <h1>个人助手</h1>
        <button className="connected" data-error={!!error} onClick={manage}><i />{error ? "连接中断" : "企业服务已连接"}</button>
      </header>
      {empty ? <div className="welcome"><div className="column">
        <Mascot />
        <h2>你好，林晓</h2>
        <p>今天想让我帮你做什么？</p>
        {composer}
        <div className="starters">
          {available.map(s => <button key={s.id} onClick={() => send(s.sample)} disabled={busy}>
            <span><Mark tool={s.tool} />{s.name}<ArrowUpRight size={15} aria-hidden /></span>
            <p>{s.sample}</p>
          </button>)}
        </div>
      </div></div> : <>
        <div className="transcript" ref={scroller}><div className="column">
          {turns.map(turn => <Transcript key={turn.started} turn={turn} retry={() => send(turn.question)} />)}
          {pending && <div className="question">{pending}</div>}
        </div></div>
        <div className="column">{composer}</div>
      </>}
      <footer>本地演示 · 企业资料与航班使用模拟数据</footer>
    </main>

    <dialog ref={dialog} aria-labelledby="services-title">
      <div className="dialog-title"><h2 id="services-title">企业服务</h2><button aria-label="关闭" onClick={() => dialog.current?.close()}><X size={18} /></button></div>
      <p className="sub">模拟管理员 · 变更会立即更新企业目录</p>
      {state.catalog.map((s, index) => <div key={s.id} className="pub">
        <Mark tool={s.tool} /><span>{s.name}<small>{s.description}</small></span>
        <button aria-label={s.name + (s.enabled ? "下架" : "发布")} disabled={busy} onClick={() => void update({ type: "publish", index, enabled: !s.enabled })}>
          {s.enabled ? "下架" : "发布"}
        </button>
      </div>)}
      <div className="nodes"><p><Laptop size={16} />个人助手<small>{state.personal}</small></p><p><Server size={16} />企业服务器<small>{state.company}</small></p></div>
      <small>当前为隔离演示环境，重启后重置服务与对话。</small>
    </dialog>
  </div>;
}
createRoot(document.getElementById("root")!).render(<App />);
