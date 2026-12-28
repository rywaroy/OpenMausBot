import { ArrowUp, Pin, PinOff, Plus } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DirectoryTurn, SavedAgent } from "../../shared/company-directory";
import { cn } from "@/lib/cn";
import { useDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { listenLiveFrames } from "@/lib/live-events";
import { StreamingReplyContext } from "@/state/live-reply";
import { MAUS_COLOR_NAMES } from "@/lib/mascot";
import { randomUuid } from "@/lib/random-uuid";
import { sendsMessage, useSendKey } from "@/lib/send-key";
import { useShowThreads } from "@/lib/thread-preferences";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/api";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { BotAvatar } from "./Avatar";
import { SIMPLE_BOT_BUBBLE, SIMPLE_BUBBLE_MAX, SIMPLE_USER_BUBBLE } from "./chat-bubble";
import { ChatMarkdown } from "./ChatMarkdown";
import { WindowDragStrip } from "./DesktopCapabilities";
import { ChatBackdrop } from "./GlassScrollFrame";
import { CopyButton } from "./MessageActions";
import { Select } from "./Select";
import { rowSelectedSurface } from "./SidebarRowMarkers";

const path = "/api/directory/chats";
const post = (body: object) => api(path, { method: "POST", body: JSON.stringify(body) });

interface SavedAgents {
  agents: SavedAgent[];
  failed: boolean;
  refresh(): Promise<void>;
  open(target: string, threadId?: string): void;
}

const SavedContext = createContext<SavedAgents | null>(null);
export const useSavedAgents = () => useContext(SavedContext)!;

export function SavedAgentsProvider({ children }: { children: ReactNode }) {
  const owner = useOwnerOrAdmin();
  const enabled = useStoreSelector(s => s.config?.companyDirectory) && owner;
  const current = useStoreSelector(s => s.activeView === "directory-chat" ? s.directoryChat : undefined);
  const dispatch = useStoreDispatch();
  const [agents, setAgents] = useState<SavedAgent[]>([]);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const lastThread = useRef(new Map<string, string>());
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = await api<SavedAgent[]>(path, { background: true });
      if (request === version.current) {
        setAgents(next);
        setFailed(false);
      }
    } catch {
      if (request === version.current) setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const unsubscribe = listenLiveFrames({
      onFrame(frame) {
        if (frame.kind === "directory.chat" && !frame.update) void refresh();
      },
      onMissedFrames: refresh,
    });
    return () => {
      unsubscribe();
      version.current++;
    };
  }, [enabled, refresh]);
  useEffect(() => {
    if (current) lastThread.current.set(current.target, current.threadId);
  }, [current]);
  const open = (target: string, threadId?: string) => {
    const agent = agents.find(a => a.id === target);
    const unread = agent?.threads.find(thread => thread.unread);
    dispatch({ type: "showDirectoryChat", target, threadId: threadId ?? unread?.threadId ??
      lastThread.current.get(target) ?? agent?.threads[0]?.threadId ?? randomUuid() });
  };
  return <SavedContext.Provider value={{ agents: enabled ? agents : [], failed, refresh, open }}>{children}</SavedContext.Provider>;
}

function SavedAvatar({ agent, size }: { agent: SavedAgent; size: number }) {
  const color = MAUS_COLOR_NAMES[agent.id.charCodeAt(agent.id.length - 1) % MAUS_COLOR_NAMES.length];
  return <BotAvatar bot={{ name: agent.name, color }} size={size} state={agent.online === false ? "sleeping" : "idle"} />;
}

export function SavedAgentRows({ agents, compact, onOpened }: { agents: SavedAgent[]; compact: boolean; onOpened?: () => void }) {
  const current = useStoreSelector(s => s.activeView === "directory-chat" ? s.directoryChat : undefined);
  const { open } = useSavedAgents();
  const showThreads = useShowThreads();
  const [failed, setFailed] = useState(false);
  const choose = (target: string, threadId?: string) => { open(target, threadId); onOpened?.(); };
  const pin = async (agent: SavedAgent) => {
    setFailed(false);
    try {
      await post({ action: "pin", target: agent.id, pinned: !agent.pinned });
    } catch { setFailed(true); }
  };
  return <section aria-label={t("discover.savedAgents")} className="flex flex-col gap-0.5">
    {!compact && <h3 className="px-2 pb-1 pt-2 text-xs font-medium text-ink-secondary">{t("discover.savedAgents")}</h3>}
    {agents.map(agent => {
      const selected = current?.target === agent.id;
      const working = agent.threads.some(thread => thread.status === "working");
      const unread = agent.threads.some(thread => thread.unread);
      const detail = [agent.workspace, agent.online === false && t("discover.offline")].filter(Boolean).join(" · ");
      const label = [agent.name, detail].filter(Boolean).join(" · ");
      const pinLabel = t(agent.pinned ? "sidebar.bot.unpin" : "sidebar.bot.pin");
      return <div key={agent.id}>
        <div className={cn("group relative flex items-center rounded-xl", selected ? rowSelectedSurface : "hover:bg-ink/[0.06]")}>
          <button type="button" aria-pressed={selected} aria-label={label} title={label} onClick={() => choose(agent.id)}
            className={cn("flex min-h-[54px] min-w-0 flex-1 items-center gap-2.5 rounded-xl p-2 text-start", compact && "justify-center px-0")}>
            <span className="relative shrink-0">
              <SavedAvatar agent={agent} size={36} />
              {(working || unread) && <span role="status" aria-label={t(working ? "chat.activity.working" : "task.unread")}
                className={cn("absolute bottom-0 end-0 size-2.5 rounded-full border-2 border-panel", working ? "bg-success" : "bg-accent")} />}
            </span>
            {!compact && <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{agent.name}</span>
              {detail && <span className="block truncate text-xs text-ink-secondary">{detail}</span>}
            </span>}
          </button>
          {!compact && <button type="button" title={pinLabel} aria-label={pinLabel} aria-pressed={agent.pinned} onClick={() => void pin(agent)}
            className={cn("ui-icon-button me-1 shrink-0 text-ink-secondary", !agent.pinned && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100")}>
            {agent.pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>}
        </div>
        {selected && showThreads && !compact && agent.threads.length > 1 && agent.threads.map(thread =>
          <button key={thread.threadId} onClick={() => choose(agent.id, thread.threadId)} aria-current={current.threadId === thread.threadId}
            className="flex w-full items-center gap-2 rounded-lg py-2 pe-3 ps-12 text-start text-[13px] text-ink-secondary hover:bg-control aria-current:bg-raised aria-current:text-ink">
            <span className="truncate">{thread.title}</span>
            {thread.unread && <span aria-label={t("task.unread")} className="size-2 shrink-0 rounded-full bg-accent" />}
          </button>)}
      </div>;
    })}
    {failed && <p role="alert" className="text-xs text-danger">{t("plans.offline")}</p>}
  </section>;
}

export function DirectoryChat({ target, threadId }: { target: string; threadId: string }) {
  const { agents, open, failed } = useSavedAgents();
  const agent = agents.find(a => a.id === target);
  const thread = agent?.threads.find(row => row.threadId === threadId);
  const [turns, setTurns] = useState<DirectoryTurn[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [draft, setDraft] = useDraft(`directory:${target}:${threadId}`);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const sendKey = useSendKey();
  const online = agent?.online !== false;
  const working = thread?.status === "working";
  const lastId = thread?.lastId;
  const [stream, setStream] = useState<{ id: number; offset: number; text: string }>();
  const latest = turns.at(-1);
  const partial = latest?.partial ?? "";
  useEffect(() => listenLiveFrames({
    onMissedFrames: () => setReload(n => n + 1),
    onFrame(frame) {
      if (frame.kind !== "directory.chat" || !frame.update) return;
      const { target: agentId, threadId: chat, id, offset, delta } = frame.update;
      if (agentId !== target || chat !== threadId) return;
      setStream(previous => {
        if (previous?.id === id && previous.offset + previous.text.length === offset) {
          return { ...previous, text: previous.text + delta };
        }
        return { id, offset, text: delta };
      });
    },
  }), [target, threadId]);
  const live = stream && stream.id === lastId && stream.offset + stream.text.length > partial.length
    ? partial.slice(0, stream.offset) + stream.text : partial;
  const loaded = !lastId || (latest?.id === lastId && (thread.status !== "done" || latest.reply !== null));
  useEffect(() => {
    if (!lastId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<DirectoryTurn[]>(path + "?" + new URLSearchParams({ target, threadId }), { signal })
      .then(rows => { setTurns(rows); setLoadFailed(false); })
      .catch(() => { if (!signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [target, threadId, lastId, working, reload]);
  useEffect(() => {
    if (!thread?.unread || !loaded || working) return;
    const read = () => {
      if (!document.hidden) void post({ action: "read", target, threadId, through: lastId }).catch(() => setLoadFailed(true));
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [target, threadId, thread?.unread, lastId, loaded, working, reload]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, live]);
  useLayoutEffect(() => {
    if (!field.current) return;
    field.current.style.height = "auto";
    field.current.style.height = field.current.scrollHeight + "px";
  }, [draft]);
  useEffect(() => { field.current?.focus(); }, [threadId]);
  const send = async () => {
    if (!draft.trim() || sending || working || !online) return;
    setSending(true);
    setSendFailed(false);
    try {
      await post({ action: "send", target, threadId, message: draft });
      setDraft("");
    } catch { setSendFailed(true); }
    finally { setSending(false); field.current?.focus(); }
  };
  if (!agent) return <main role="status" className="flex flex-1 items-center justify-center text-sm text-ink-secondary">{t(failed ? "plans.offline" : "discover.unavailable")}</main>;
  const placeholder = online ? t("composer.placeholder.ask", { name: agent.name }) : t("discover.offline");
  const newThread = t("sidebar.newThreadIn", { name: agent.name });
  return <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-app text-ink">
    <ChatBackdrop />
    <WindowDragStrip />
    <header className="relative flex min-h-16 shrink-0 items-center justify-center gap-2 px-4 py-2 max-md:ps-14">
      <SavedAvatar agent={agent} size={36} />
      <div className="min-w-0 max-w-[60%]">
        <h2 className="truncate text-sm font-semibold">{agent.name}</h2>
        <p className="truncate text-xs text-ink-secondary">{[agent.workspace, t(online ? "devicesPage.status.online" : "discover.offline")].filter(Boolean).join(" · ")}</p>
      </div>
      {agent.threads.length > 0 && <Select variant="pill" size="sm" className="max-w-[32%]" aria-label={t("task.switch")}
        value={threadId} onChange={e => open(target, e.target.value)}>
        {!thread && <option value={threadId}>{t("task.untitledConversation")}</option>}
        {agent.threads.map(row => <option key={row.threadId} value={row.threadId}>{row.title}{row.unread ? " · " + t("task.unread") : ""}</option>)}
      </Select>}
      <button type="button" title={newThread} aria-label={newThread} className="ui-icon-button shrink-0" onClick={() => open(target, randomUuid())}><Plus size={18} /></button>
    </header>
    <div ref={log} role="log" aria-label={agent.name} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      {!thread && <div className="chat-column flex h-full flex-col items-center justify-center gap-3 text-center">
        <SavedAvatar agent={agent} size={64} />
        <h2 className="max-w-full truncate text-xl font-semibold">{agent.name}</h2>
        <p className="max-w-md text-sm text-ink-secondary [overflow-wrap:anywhere]">{agent.description}</p>
      </div>}
      <div className="chat-column flex w-full flex-col gap-5">
        {turns.map(turn => <div key={turn.id} className="flex flex-col gap-5">
          <div className="group flex items-center justify-end gap-1">
            <CopyButton text={turn.message} />
            <div dir="auto" title={new Date(turn.at).toLocaleString()} className={cn("chat-text whitespace-pre-wrap [overflow-wrap:anywhere]", SIMPLE_BUBBLE_MAX, SIMPLE_USER_BUBBLE)}>{turn.message}</div>
          </div>
          {turn.reply || (turn.id === lastId && thread?.status !== "failed" && live) ? <div className="group flex items-center gap-1">
            <div className={cn("min-w-0 [overflow-wrap:anywhere]", SIMPLE_BUBBLE_MAX, SIMPLE_BOT_BUBBLE)}>
              <StreamingReplyContext value={!turn.reply}><ChatMarkdown text={turn.reply ?? live} /></StreamingReplyContext>
            </div>
            {turn.reply && <CopyButton text={turn.reply} />}
          </div> : <p role="status" className="text-sm text-ink-secondary">{t(turn.id === lastId && thread?.status !== "failed" ? "sidebar.preview.working" : "discover.replyFailed")}</p>}
        </div>)}
        {!loaded && !loadFailed && <p role="status" className="text-sm text-ink-secondary">{t("discover.loading")}</p>}
      </div>
    </div>
    <div data-tour="composer" className="chat-column-dock relative w-full px-4 pb-4">
      {(loadFailed || failed || sendFailed) && <p role="alert" className="mb-2 text-center text-sm text-danger">
        {t(sendFailed ? "discover.sendFailed" : "plans.offline")}
        {loadFailed && <button type="button" className="ui-button ui-button-sm ms-2" onClick={() => setReload(n => n + 1)}>{t("sidebar.people.retry")}</button>}
      </p>}
      <form onSubmit={e => { e.preventDefault(); void send(); }} className="flex items-end gap-2 rounded-[26px] border border-hairline bg-composer p-2 ps-5 focus-within:border-ink-tertiary">
        <textarea dir="auto" ref={field} rows={1} maxLength={20000} disabled={!online} readOnly={sending} value={draft}
          aria-label={placeholder} placeholder={placeholder} onChange={e => setDraft(e.target.value)}
          className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-[22px] outline-none"
          onKeyDown={e => {
            if (sendsMessage(e.nativeEvent, sendKey) && !window.matchMedia("(pointer: coarse)").matches) {
              e.preventDefault();
              void send();
            }
          }} />
        <button type="submit" disabled={!online || sending || working || !draft.trim()} aria-label={t("chat.send")}
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink disabled:opacity-40 max-md:size-11"><ArrowUp size={18} /></button>
      </form>
    </div>
  </main>;
}
