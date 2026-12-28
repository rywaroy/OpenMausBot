import { ArrowLeft, ArrowUpRight, Bot, Building2, ChevronRight, Compass, Search, Star, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isPublished, type CollaborationEvent, type DirectoryEntry, type DirectoryPage } from "../../shared/company-directory";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { startComposerDraft } from "@/lib/drafts";
import { useShowThreads } from "@/lib/thread-preferences";
import { newChatThreadId } from "@/state/new-chat";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { openBot, type Bot as LocalBot } from "@/state/store";
import { SavedAgentRows, useSavedAgents } from "./DirectoryChat";
import { api } from "@/state/api";

const tabs = ["all", "favorites", "company", "person", "agent", "capability", "activity"] as const;
const icons = { person: UserRound, company: Building2, agent: Bot };
const pageSize = 20;
type Props = { botId: string; onOpened?: () => void; start: (prompt: string) => void };

export function CapabilityDirectory({ personal, compact, query, noMatch, onOpened }: {
  personal: LocalBot; compact: boolean; query: string; noMatch: boolean; onOpened?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const owner = useOwnerOrAdmin();
  const { agents } = useSavedAgents();
  const rows = agents.filter(agent => !query || [agent.name, agent.workspace, agent.description].join(" ").toLowerCase().includes(query));
  const starter = useRef("");
  const dispatch = useStoreDispatch();
  const fresh = useStoreSelector(s => s.newChat?.botId === personal.id);
  const showThreads = useShowThreads();
  const start = (prompt: string) => {
    if (!fresh) openBot(dispatch, personal, showThreads);
    const threadId = fresh ? newChatThreadId(personal.id) : personal.threadId;
    startComposerDraft(`bot:${personal.id}:${threadId}`, prompt, [starter.current]);
    starter.current = prompt;
    onOpened?.();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('main [data-tour="composer"] textarea')?.focus());
  };
  if (noMatch && !rows.length) return <div className="px-3 py-6 text-center text-[13px] text-ink-secondary">{t("sidebar.noMatch", { query })}</div>;
  if (!owner) return null;
  return <>
    {!query && <button onClick={() => setOpen(true)} title={t("discover.title")} aria-label={t("discover.title")} aria-haspopup="dialog"
      className={compact ? "ui-icon-button mx-auto" : "mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-secondary hover:bg-control hover:text-ink"}>
      <Compass size={17} />{!compact && t("discover.title")}
    </button>}
    {open && <DirectoryDialog botId={personal.id} start={start} onOpened={onOpened} close={() => setOpen(false)} />}
    {rows.length > 0 && <SavedAgentRows agents={rows} compact={compact} onOpened={onOpened} />}
  </>;
}

export function Collaborators({ botId }: { botId: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="ui-button mb-3 w-full" onClick={() => setOpen(true)} aria-haspopup="dialog">
      <Star size={15} />{t("discover.collaborators")}
    </button>
    {open && <DirectoryDialog botId={botId} close={() => setOpen(false)} />}
  </>;
}

function DirectoryDialog({ botId, start, close, onOpened }: Partial<Props> & { botId: string; close: () => void }) {
  const saved = useSavedAgents();
  const searchLabel = t(start ? "discover.search" : "discover.collaboratorSearch");
  const title = t(start ? "discover.title" : "discover.collaborators");
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useModalDialog(dialog, close);
  const [kind, setKind] = useState<(typeof tabs)[number]>(start ? "all" : "agent");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState<DirectoryEntry["owner"]>();
  const [offset, setOffset] = useState(0);
  const previous = useRef({ query: "", offset: 0 });
  const [page, setPage] = useState<DirectoryPage>();
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pinning, setPinning] = useState(false);
  const activity = kind === "activity";
  const path = "/api/bots/" + botId + "/directory";
  const pin = async (entry: DirectoryEntry) => {
    setPinning(true);
    try {
      await api(path, { method: "PUT", body: JSON.stringify({ target: entry.target, saved: !entry.saved }) });
      if (start) await saved.refresh();
      setOffset(0);
      setRetry(n => n + 1);
    } catch {
      setOffline(true);
    } finally {
      setPinning(false);
    }
  };
  useEffect(() => { input.current?.focus(); }, [owner]);
  useEffect(() => {
    if (activity) return;
    const control = new AbortController();
    const { signal } = control;
    setOffline(false);
    setPage(undefined);
    const params = new URLSearchParams({ kind: owner ? "agent" : kind === "favorites" ? "published" : kind, query, offset: String(offset), limit: String(pageSize) });
    if (kind === "favorites") params.set("saved", "1");
    if (!query && !offset) params.set("refresh", "1");
    if (owner) params.set("owner", owner.email);
    const timer = window.setTimeout(() => {
      void api<DirectoryPage>(path + "?" + params, { signal })
        .then(data => { if (!signal.aborted) setPage(data); })
        .catch(() => { if (!signal.aborted) setOffline(true); });
    }, query ? 180 : 0);
    return () => { window.clearTimeout(timer); control.abort(); };
  }, [activity, path, kind, owner, query, offset, retry]);

  const choose = (entry: DirectoryEntry) => {
    if (!start) return void pin(entry);
    if (entry.kind === "person") {
      previous.current = { query, offset };
      setOwner(entry.owner);
      setOffset(0);
      setQuery("");
      return;
    }
    close();
    if (entry.saved && entry.target) {
      saved.open(entry.target);
      onOpened?.();
      return;
    }
    const name = kind === "capability" && !owner ? entry.name + " · " + entry.capabilities[0] : entry.name;
    start(!isPublished(entry) && entry.owner ? t("discover.ask", { name: entry.owner.name, email: entry.owner.email, agent: name }) : t("plans.useService", { name }));
  };

  return createPortal(<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3" data-thread-overlay
    onMouseDown={e => { if (e.currentTarget === e.target) close(); }}>
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
      className="ui-modal flex h-[min(640px,90dvh)] w-full max-w-[620px] flex-col overflow-hidden border border-hairline bg-panel text-ink shadow-2xl">
      <div className="flex shrink-0 items-center gap-3 px-5 pb-3 pt-4">
        {owner ? <button className="ui-icon-button" onClick={() => { setOwner(undefined); setQuery(previous.current.query); setOffset(previous.current.offset); }} aria-label={t("discover.back")}><ArrowLeft size={18} /></button> : <Compass size={20} />}
        <div className="min-w-0 grow">
          <h2 className="truncate text-base font-semibold">{owner ? t("discover.owned", { name: owner.name }) : title}</h2>
          {owner && <p className="truncate text-xs text-ink-secondary">{[owner.department, owner.email].filter(Boolean).join(" · ")}</p>}
        </div>
        <button aria-label={t("common.close")} onClick={close} className="ui-icon-button"><X size={18} /></button>
      </div>
      {!activity && <label className="mx-5 flex shrink-0 items-center gap-2 rounded-xl border border-hairline bg-card px-3 py-2.5 text-ink-secondary focus-within:border-focus">
        <Search size={16} />
        <input ref={input} type="search" maxLength={200} value={query} className="min-w-0 grow bg-transparent text-sm text-ink outline-none"
          placeholder={owner ? t("discover.filter") : searchLabel} aria-label={searchLabel}
          onChange={event => { setQuery(event.target.value); setOffset(0); }} />
      </label>}
      {!owner && <div className="flex shrink-0 flex-wrap gap-1 px-4 pt-3">
        {tabs.filter(tab => start || tab === "agent" || tab === "favorites").map(tab => <button key={tab} aria-pressed={kind === tab} onClick={() => { setKind(tab); setOffset(0); }}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink-secondary hover:bg-control aria-pressed:bg-control aria-pressed:font-medium aria-pressed:text-ink">{t(`discover.${tab}`)}</button>)}
      </div>}
      {activity ? <Activity /> : <>
      <div className="mt-3 min-h-0 grow overflow-y-auto border-t border-hairline px-3 py-2" aria-busy={!page && !offline}>
        {offline ? <div className="flex flex-col items-center gap-3 p-8 text-sm text-ink-secondary" role="alert">
          {t("plans.offline")}<button className="ui-button" onClick={() => setRetry(n => n + 1)}>{t("sidebar.people.retry")}</button>
        </div> : !page || !page.entries.length ? <p role="status" className="p-8 text-center text-sm text-ink-secondary">
          {t(!page ? "discover.loading" : owner && !query ? "discover.noAgents" : kind === "favorites" && !query ? "discover.noSaved" : "discover.empty")}
        </p> : page.entries.map((entry, index) => {
          const Icon = icons[entry.kind];
          const person = entry.kind === "person";
          const label = entry.owner ? (person ? [entry.owner.department, entry.owner.email].filter(Boolean).join(" · ") : [entry.owner.name, entry.owner.official && t("discover.company")].filter(Boolean).join(" · ")) : t("discover.agent");
          const pinLabel = t(start ? entry.saved ? "discover.unpin" : "discover.pin" : entry.saved ? "discover.unlink" : "discover.link", { name: entry.name });
          return <div key={index} className="flex items-center gap-1">
            <button onClick={() => choose(entry)} disabled={start ? !person && entry.online === false : pinning}
              className="group flex min-w-0 grow disabled:opacity-60 items-center gap-3 rounded-xl px-3 py-3 text-start hover:bg-control focus-visible:bg-control">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-hairline bg-card text-ink-secondary"><Icon size={19} /></span>
              <span className="min-w-0 grow">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 truncate text-sm font-medium">{entry.name}</span>
                  <span className="truncate text-xs text-ink-secondary">{label}</span>
                  {entry.online === false && <span className="text-xs text-ink-secondary">{t("discover.offline")}</span>}
                  {(entry.match === "semantic" || entry.match === "hybrid") && <span className="text-xs text-ink-secondary">{t("discover.semantic")}</span>}
                </span>
                <span className="mt-0.5 block break-words text-[13px] text-ink-secondary">{person ? t("discover.view") : entry.capabilities.join(" · ")}</span>
              </span>
              {person ? <ChevronRight className="shrink-0 text-ink-tertiary" size={16} /> : start && <ArrowUpRight className="shrink-0 text-ink-tertiary group-hover:text-ink" size={16} />}
            </button>
            {isPublished(entry) && <button title={pinLabel} aria-label={pinLabel} aria-pressed={entry.saved} disabled={pinning}
              className="ui-icon-button me-1 shrink-0 text-ink-secondary aria-pressed:text-ink" onClick={() => void pin(entry)}>
              <Star size={17} fill={entry.saved ? "currentColor" : "none"} />
            </button>}
          </div>;
        })}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-hairline px-5 py-3 text-xs text-ink-secondary">
        <span>{t(!start ? "discover.collaboratorHelp" : kind === "favorites" ? "discover.savedHelp" : "discover.directHelp")}</span>
        {page && page.total > pageSize && <div className="flex shrink-0 items-center gap-2">
          <button disabled={!offset} className="ui-button ui-button-sm" onClick={() => setOffset(offset - pageSize)}>{t("discover.prev")}</button>
          {1 + offset / pageSize} / {Math.ceil(page.total / pageSize)}
          <button disabled={offset + pageSize >= page.total} className="ui-button ui-button-sm" onClick={() => setOffset(offset + pageSize)}>{t("discover.next")}</button>
        </div>}
      </div>
      </>}
    </div>
  </div>, document.body);
}

function Activity() {
  const [items, setItems] = useState<{ id: number; time: number; trace: CollaborationEvent[] }[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    void api<NonNullable<typeof items>>("/api/directory/activity", { signal: control.signal }).then(setItems)
      .catch(() => { if (!control.signal.aborted) setError(true); });
    return () => control.abort();
  }, []);
  return <div className="mt-3 min-h-0 grow overflow-y-auto border-t border-hairline px-5 text-sm">
    {!items?.length && <p role="status" className="py-8 text-center text-ink-secondary">
      {t(error ? "plans.offline" : items ? "discover.noActivity" : "discover.loading")}
    </p>}
    {items?.map(item => <section key={item.id} className="space-y-2 border-b border-hairline py-4">
      <time className="text-xs text-ink-secondary">{new Date(item.time).toLocaleString()}</time>
      {item.trace.map((event, i) => <div key={i} style={{ marginInlineStart: (event.depth - 1) * 18 }}>
        {event.event === "execute" ? <div className="flex flex-wrap items-center gap-2 break-words">
          <Bot size={16} /><span className="font-medium">{event.agent}</span>
          <span className="text-xs text-ink-secondary">{event.workspace}</span>
        </div> : <p className="ps-6 text-[13px] text-ink-secondary">
          {t(event.event === "semantic" ? "discover.semantic" : "discover.lookup")} · {event.matches?.join(" · ") || t("discover.empty")}
        </p>}
      </div>)}
    </section>)}
  </div>;
}
