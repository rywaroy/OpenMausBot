import { ArchiveRestore, ArrowUp, Check, Pencil, Pin, PinOff, Plus, Trash2, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DirectoryThread, DirectoryTurn, SavedAgent } from "../../shared/company-directory";
import { cn } from "@/lib/cn";
import { restoreComposerDraft, useDraft } from "@/lib/drafts";
import { activeLocale, t } from "@/lib/i18n";
import { listenLiveFrames } from "@/lib/live-events";
import { StreamingReplyContext } from "@/state/live-reply";
import { MAUS_COLOR_NAMES } from "@/lib/mascot";
import { randomUuid } from "@/lib/random-uuid";
import { sendsMessage, useSendKey } from "@/lib/send-key";
import { useShowThreads } from "@/lib/thread-preferences";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/api";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { AgentFlow } from "./AgentFlow";
import { BotAvatar } from "./Avatar";
import { SIMPLE_BOT_BUBBLE, SIMPLE_BUBBLE_MAX, SIMPLE_USER_BUBBLE } from "./chat-bubble";
import { ChatMarkdown } from "./ChatMarkdown";
import { WindowDragStrip } from "./DesktopCapabilities";
import { ChatBackdrop } from "./GlassScrollFrame";
import { CopyButton } from "./MessageActions";
import { useSharedClock } from "@/lib/shared-clock";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { ConversationPill, ConversationTitle, conversationActions, conversationItem } from "./ChatHeadPill";
import { ConfirmDialog } from "./ConfirmDialog";
import { RenameTitle } from "./RenameTitle";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";
import { Layer } from "./Layer";
import { SidebarThreadRow, useRelativeNow } from "./SidebarThreadRow";
import { UndoToast, useUndoToast } from "./UndoToast";
import { rowSelectedSurface } from "./SidebarRowMarkers";

const path = "/api/directory/chats";
const post = (body: object) => api(path, { method: "POST", body: JSON.stringify(body) });

type ThreadChange = { action: "rename"; title: string } | { action: "pinThread"; pinned: boolean }
  | { action: "archive"; archived: boolean } | { action: "delete" };

interface SavedAgents {
  change(target: string, threadId: string, update: ThreadChange): void;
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
  const [toast, setToast] = useUndoToast();
  const version = useRef(0);
  const lastThread = useRef(new Map<string, string>());
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = await api<SavedAgent[]>(path, { background: true });
      if (request === version.current) {
        for (const agent of next) agent.threads.sort((a, b) => Number(b.pinned) - Number(a.pinned));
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
        if (frame.kind === "directory.chat" && !frame.update && !frame.flow) void refresh();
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
    const visible = agent?.threads.filter(thread => !thread.archivedAt);
    const unread = visible?.find(thread => thread.unread);
    dispatch({ type: "showDirectoryChat", target, threadId: threadId ?? unread?.threadId ??
      lastThread.current.get(target) ?? visible?.[0]?.threadId ?? randomUuid() });
  };
  const previous = useRef(agents);
  useEffect(() => {
    const before = previous.current;
    previous.current = agents;
    if (!current) return;
    const { target, threadId } = current;
    const agent = agents.find(a => a.id === target);
    const old = before.find(a => a.id === target)?.threads.find(row => row.threadId === threadId);
    if (!agent) return;
    const selected = agent.threads.find(row => row.threadId === threadId);
    if (selected?.archivedAt || (old && !selected)) {
      const next = agent.threads.find(row => !row.archivedAt);
      dispatch({ type: "showDirectoryChat", target, threadId: next?.threadId ?? randomUuid() });
    }
  }, [agents, current, dispatch]);
  const change = async (target: string, threadId: string, update: ThreadChange) => {
    try {
      await post({ target, threadId, ...update });
      if (update.action === "delete") restoreComposerDraft(`directory:${target}:${threadId}`, { text: "", attachments: [] });
      if (update.action === "archive" && update.archived) {
        setToast({ text: t("sidebar.threads.hidden"), undo: () => change(target, threadId, { action: "archive", archived: false }) });
      }
      if (update.action === "archive" && !update.archived) {
        setToast(null);
        await refresh();
        open(target, threadId);
      }
    } catch { setFailed(true); }
  };
  return <SavedContext.Provider value={{ agents: enabled ? agents : [], failed, refresh, open, change }}>
    {children}
    <UndoToast toast={toast} onDone={() => setToast(null)} />
  </SavedContext.Provider>;
}

function SavedAvatar({ agent, size }: { agent: SavedAgent; size: number }) {
  const color = MAUS_COLOR_NAMES[agent.id.charCodeAt(agent.id.length - 1) % MAUS_COLOR_NAMES.length];
  return <BotAvatar bot={{ name: agent.name, color }} size={size} state={agent.online === false ? "sleeping" : "idle"} />;
}

function SavedThreadRows({ agent, current, onSelect }: { agent: SavedAgent; current: string; onSelect: (id: string) => void }) {
  const { change } = useSavedAgents();
  const now = useRelativeNow();
  return agent.threads.filter(row => !row.archivedAt).map(row =>
    <SidebarThreadRow key={row.threadId} ownerId={null} task={{ ...row, busy: row.status === "working" }}
      locale={activeLocale()} current={current === row.threadId} now={now}
      onSelect={() => onSelect(row.threadId)}
      onRename={(_, title) => change(agent.id, row.threadId, { action: "rename", title })}
      onDelete={() => change(agent.id, row.threadId, { action: "delete" })}
      onArchive={() => change(agent.id, row.threadId, { action: "archive", archived: true })}
      onPin={(_, pinned) => change(agent.id, row.threadId, { action: "pinThread", pinned })} />);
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
      const unread = agent.threads.some(thread => !thread.archivedAt && thread.unread);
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
        {selected && showThreads && !compact &&
          <SavedThreadRows agent={agent} current={current.threadId} onSelect={id => choose(agent.id, id)} />}
      </div>;
    })}
    {failed && <p role="alert" className="text-xs text-danger">{t("plans.offline")}</p>}
  </section>;
}

function SavedAgentInfo({ agent, close }: { agent: SavedAgent; close: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, close);
  return <Layer modal>
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("chat.aboutBot", { name: agent.name })}
        className="ui-modal w-full max-w-sm border border-hairline bg-panel p-5 text-ink shadow-2xl">
        <div className="flex items-center gap-3">
          <SavedAvatar agent={agent} size={36} />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{agent.name}</h2>
            <p className="truncate text-xs text-ink-secondary">{[agent.workspace, t(agent.online === false ? "discover.offline" : "devicesPage.status.online")].filter(Boolean).join(" · ")}</p>
          </div>
          <button aria-label={t("common.close")} onClick={close} className="ui-icon-button"><X size={18} /></button>
        </div>
        <p className="mt-4 max-h-[55dvh] overflow-auto text-sm text-ink-secondary [overflow-wrap:anywhere]">{agent.description}</p>
      </div>
    </div>
  </Layer>;
}

function SavedChatHead({ agent, thread }: { agent: SavedAgent; thread?: DirectoryThread }) {
  const { open, change } = useSavedAgents();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mode, setMode] = useState<"rename" | "delete" | "about" | null>(null);
  const now = useSharedClock(30_000, menuOpen);
  const conversation = thread?.title ?? t("task.untitledConversation");
  const working = thread?.status === "working";
  const onToggle = () => setMode("about");
  const items = agent.threads.filter(row => !row.archivedAt).map(row =>
    conversationItem({ ...row, working: row.status === "working" }, row.title, row.updatedAt, now, row.threadId === thread?.threadId,
      () => open(agent.id, row.threadId)));
  if (!thread) items.unshift({ key: "draft", label: conversation, checked: true, trailing: <Check size={16} />, onSelect: () => {} });
  items[0].heading = t("botPanel.conversations.title");
  const extra: SidebarMenuItem[] = [];
  if (thread) {
    extra.push({ key: "rename-thread", label: t("task.renameAria"), icon: <Pencil size={16} />, onSelect: () => setMode("rename") });
    extra.push({ key: "delete-thread", label: t("task.deleteAria"), icon: <Trash2 size={16} className="text-danger" />,
      disabled: working, onSelect: () => setMode("delete") });
  }
  const archived = agent.threads.filter(row => row.archivedAt);
  if (archived.length) extra.push({
    key: "archived", label: t("task.archived"), icon: <ArchiveRestore size={16} />, separatorBefore: true, onSelect: () => {},
    submenu: archived.map(row => ({
      key: row.threadId, label: row.title, subtitle: t("task.unarchive"),
      onSelect: () => change(agent.id, row.threadId, { action: "archive", archived: false }),
    })),
  });
  items.push(...conversationActions({
    name: agent.name, pinned: thread?.pinned, onAbout: onToggle, extra,
    onPin: thread && (() => change(agent.id, thread.threadId, { action: "pinThread", pinned: !thread.pinned })),
    onArchive: thread && !working ? () => change(agent.id, thread.threadId, { action: "archive", archived: true }) : undefined,
    onNew: () => open(agent.id, randomUuid()),
  }));
  return <>
    <ConversationPill face={<SavedAvatar agent={agent} size={28} />} open={mode === "about"} onToggle={onToggle}
      profileLabel={t("chat.openProfileAria", { name: agent.name })} items={items} menuOpen={menuOpen} setMenuOpen={setMenuOpen}
      triggerLabel={[t("chat.showConversations", { name: agent.name }), conversation].join(", ")}
      details={<ConversationTitle name={agent.name} conversation={conversation} working={working ? t("chat.activity.working") : null} />}
      nameField={thread && mode === "rename" && <RenameTitle value={thread.title} startEditing maxLength={80}
        inputClassName="h-[39px] w-[200px] max-w-full rounded-e-full ps-1 pe-3 text-[14px] font-medium"
        onEditingChange={editing => { if (!editing) setMode(null); }}
        onCommit={title => change(agent.id, thread.threadId, { action: "rename", title })} />} />
    {mode === "about" && <SavedAgentInfo agent={agent} close={() => setMode(null)} />}
    {thread && <ConfirmDialog open={mode === "delete"} title={t("task.deleteConfirm")} body={t("task.deleteBody", { title: thread.title })}
      confirmLabel={t("task.deleteAria")} confirmDisabled={working} onCancel={() => setMode(null)}
      onConfirm={() => { setMode(null); change(agent.id, thread.threadId, { action: "delete" }); }} />}
  </>;
}

export function DirectoryChat({ target, threadId }: { target: string; threadId: string }) {
  const { agents, open, failed } = useSavedAgents();
  const agent = agents.find(a => a.id === target);
  const thread = agent?.threads.find(row => row.threadId === threadId && !row.archivedAt);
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
  const [flow, setFlow] = useState<Pick<DirectoryTurn, "id" | "flow">>();
  const latest = turns.at(-1);
  const partial = latest?.partial ?? "";
  useEffect(() => listenLiveFrames({
    onMissedFrames: () => setReload(n => n + 1),
    onFrame(frame) {
      if (frame.kind !== "directory.chat") return;
      if (frame.flow?.target === target && frame.flow.threadId === threadId) {
        setFlow({ id: frame.flow.id, flow: frame.flow.entry });
      }
      if (!frame.update) return;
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
  }, [turns, live, flow]);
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
      <SavedChatHead agent={agent} thread={thread} />
      <button type="button" title={newThread} aria-label={newThread} className="ui-icon-button shrink-0" onClick={() => open(target, randomUuid())}><Plus size={18} /></button>
    </header>
    <div ref={log} role="log" aria-label={agent.name} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      {!thread && <div className="chat-column flex h-full flex-col items-center justify-center gap-3 text-center">
        <SavedAvatar agent={agent} size={64} />
        <h2 className="max-w-full truncate text-xl font-semibold">{agent.name}</h2>
        <p className="max-w-md text-sm text-ink-secondary [overflow-wrap:anywhere]">{agent.description}</p>
      </div>}
      <div className="chat-column flex w-full flex-col gap-5">
        {turns.map(turn => {
          const entry = flow?.id === turn.id && !turn.reply ? flow.flow : turn.flow;
          return <div key={turn.id} className="flex flex-col gap-5">
            <div className="group flex items-center justify-end gap-1">
              <CopyButton text={turn.message} />
              <div dir="auto" title={new Date(turn.at).toLocaleString()} className={cn("chat-text whitespace-pre-wrap [overflow-wrap:anywhere]", SIMPLE_BUBBLE_MAX, SIMPLE_USER_BUBBLE)}>{turn.message}</div>
            </div>
            <AgentFlow entries={[{ caller: t("chat.you"),
              trace: entry?.trace ?? [{ event: "execute", agent: agent.name, workspace: agent.workspace, depth: 1 }],
              status: turn.reply ? "done" : turn.id === lastId && working ? "working" : "failed" }]} />
            {turn.reply || (turn.id === lastId && thread?.status !== "failed" && live) ? <div className="group flex items-center gap-1">
              <div className={cn("min-w-0 [overflow-wrap:anywhere]", SIMPLE_BUBBLE_MAX, SIMPLE_BOT_BUBBLE)}>
                <StreamingReplyContext value={!turn.reply}><ChatMarkdown text={turn.reply ?? live} /></StreamingReplyContext>
              </div>
              {turn.reply && <CopyButton text={turn.reply} />}
            </div> : <p role="status" className="text-sm text-ink-secondary">{t(turn.id === lastId && thread?.status !== "failed" ? "sidebar.preview.working" : "discover.replyFailed")}</p>}
          </div>;
        })}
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
