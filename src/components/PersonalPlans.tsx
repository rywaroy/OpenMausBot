import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Building2, CalendarClock, ChevronRight, CircleUserRound, Plus, RefreshCw, Send, Users, X } from "lucide-react";
import { api } from "@/state/api";
import { currentTaskBot } from "@/state/store";
import { useStoreSelector } from "@/state/store-select";
import { intlLocale, t } from "@/lib/i18n";
import { isOwnerOrAdmin, readSessionState } from "@/lib/session";
import { overlaps, type Agenda, type Appointment, type Plan, type PlanAction } from "../../shared/personal-plans";

const button = "ui-button ui-button-sm";
const primary = button + " ui-button-primary";
const input = "w-full rounded-lg border border-hairline bg-panel px-3 py-2 text-sm text-ink";
const box = "rounded-xl border border-hairline bg-card p-4 space-y-3";
const tabs = ["agents", "people", "services", "inbox", "invite", "message", "calendar"] as const;
type Tab = typeof tabs[number];
type Action = PlanAction | { kind: "discard" } | { kind: "remove"; id: string } | { kind: "block"; title: string; slot: Appointment };
type Service = { id: string; name: string; capabilities: string[] };
type Directory = { people: Agenda["people"]; services: Service[]; pending: number };
type Props = { directory?: boolean; botId: string; busy: boolean; onOpen: (id: string) => void; onAsk: (text: string) => void };

function nextSlot(): Appointment {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(12, 0, 0, 0);
  return { start: date.getTime(), minutes: 60, place: "" };
}

function when({ start, minutes, place }: Appointment) {
  return [new Date(start).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "short" }),
    new Date(start + minutes * 60000).toLocaleTimeString(intlLocale(), { timeStyle: "short" }), place].filter(Boolean).join(" · ");
}

function Slot({ slot, update }: { slot: Appointment; update: (s: Appointment) => void }) {
  const local = slot.start - new Date(slot.start).getTimezoneOffset() * 60000;
  return <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
    <label>{t("plans.start")}<input type="datetime-local" required className={input} value={slot.start ? new Date(local).toISOString().slice(0, 16) : ""}
      onChange={e => update({ ...slot, start: e.target.value ? new Date(e.target.value).getTime() : 0 })} /></label>
    <label>{t("plans.minutes")}<input type="number" required className={input} min={5} max={1440} value={slot.minutes || ""}
      onChange={e => update({ ...slot, minutes: Number(e.target.value) })} /></label>
    <input aria-label={t("plans.place")} placeholder={t("plans.place")} className={input + " col-span-2"} maxLength={160} value={slot.place} onChange={e => update({ ...slot, place: e.target.value })} />
  </div>;
}

function AgentList({ botId, onOpen, onAsk }: Omit<Props, "busy">) {
  const bots = useStoreSelector(s => s.bots);
  const instances = useStoreSelector(s => s.instances);
  const [id, setId] = useState("");
  const [question, setQuestion] = useState("");
  return <div className="space-y-2">
    <p className="text-ink-secondary">{t("plans.route")}</p>
    {bots.filter(b => !b.hidden).map(profile => {
      const bot = currentTaskBot(profile);
      return <div key={bot.id} className={box}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 grow">
            <strong>{bot.name}</strong>
            {bot.description && <p className="text-xs text-ink-secondary">{bot.description}</p>}
            <div className="break-words text-xs text-ink-secondary">{instances.find(i => i.instanceId === bot.modelSelection.instanceId)?.displayName}{bot.modelSelection.model !== "agent-default" && " · " + bot.modelSelection.model}</div>
          </div>
          {bot.id === botId ? <span className="text-xs">{t("plans.current")}</span> : <>
            <button className={button} onClick={() => onOpen(bot.id)}>{t("plans.chatWith")}</button>
            <button className={button} aria-expanded={id === bot.id} onClick={() => { setQuestion(""); setId(id === bot.id ? "" : bot.id); }}>{t("plans.delegate")}</button>
          </>}
        </div>
        {id === bot.id && <form onSubmit={e => {
          e.preventDefault();
          onAsk(t("plans.request", { name: bot.name, text: question }));
        }} className="space-y-2">
          <textarea aria-label={t("plans.delegate")} className={input} placeholder={t("plans.work")} value={question} onChange={e => setQuestion(e.target.value)} />
          <button className={primary} disabled={!question.trim()}>{t("plans.query")}</button>
        </form>}
      </div>;
    })}
  </div>;
}

function Conversation({ data, item, save, open, ask }: {
  data: Agenda; item: Plan; save: (action: Action) => void; open: Props["onOpen"]; ask: Props["onAsk"];
}) {
  const mine = item.from === data.self.id;
  const other = mine ? item.to : item.from;
  const name = data.people.find(p => p.id === other)?.name ?? other;
  const turn = item.next === data.self.id;
  const active = item.state !== "declined" && item.state !== "cancelled";
  const [reply, setReply] = useState("");
  const [alternate, setAlternate] = useState<Appointment>();
  const ref = { id: item.id, revision: item.history.length };
  const busy = (s: Appointment) => data.privateEntries.some(e => overlaps(e, s)) ||
    data.items.some(p => p.id !== item.id && p.booked && overlaps(p.booked, s));
  const times = item.slots.map(s => when(s) + (busy(s) ? " · " + t("plans.busy") : ""));
  const lines = item.history.map(h => (h.by === data.self.id ? data.self.name : name) + " · " +
    (h.text ?? t(`plans.${h.kind}`)) + (h.slot ? " · " + when(h.slot) : ""));
  return <article className={box}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <span>{t(mine ? "plans.to" : "plans.from", { name })}</span>
      <span className="rounded-full bg-control px-2 py-1 text-xs">{t(`plans.${item.state}`)} {item.next && t(turn ? "plans.turn" : "plans.wait")}</span>
    </header>
    {item.state !== "chat" && <h3 className="text-base font-semibold">{item.title}</h3>}
    <div className="space-y-1 whitespace-pre-wrap break-words text-ink-secondary">{lines.map((line, i) => <p key={i}>{line}</p>)}</div>
    {active && item.state !== "chat" && <>
      {item.slots.map((slot, i) => <div className="flex flex-wrap items-center justify-between gap-2" key={i}>
        <span>{times[i]}</span>
        {turn && <button className={primary} disabled={busy(slot)} onClick={() => save(item.state === "invited" ? { kind: "offer", slot, ...ref } : { kind: "confirm", ...ref })}>
          {t(item.state === "invited" ? "plans.offer" : "plans.confirm")}
        </button>}
      </div>)}
      <div className="flex flex-wrap gap-2">
        {(turn || item.state === "confirmed") && <button className={button} onClick={() => setAlternate(alternate ? undefined : { ...item.slots[0]!, start: Math.ceil(Math.max(Date.now(), item.slots[0]!.start) / 60000) * 60000 + 3600000 })}>{t("plans.change")}</button>}
        {turn && <button className={button} onClick={() => save({ kind: "decline", ...ref })}>{t("plans.decline")}</button>}
        {(mine || item.booked) && <button className={button} onClick={() => save({ kind: "cancel", ...ref })}>{t("plans.cancel")}</button>}
      </div>
      {alternate && <form className="space-y-2" onSubmit={e => { e.preventDefault(); save({ kind: "offer", slot: alternate, ...ref }); }}>
        <Slot slot={alternate} update={setAlternate} />
        <button disabled={busy(alternate)} className={primary}>{t(busy(alternate) ? "plans.busy" : "plans.offer")}</button>
      </form>}
    </>}
    {active && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); save({ kind: "reply", text: reply, ...ref }); }}>
      <input className={input} maxLength={2000} placeholder={t("plans.reply")} aria-label={t("plans.reply")} value={reply} onChange={e => setReply(e.target.value)} />
      <button className={button} disabled={!reply.trim()}>{t("plans.reply")}</button>
    </form>}
    <div className="flex flex-wrap gap-3 text-xs text-ink-secondary">
      {active && <button className="hover:underline" onClick={() => ask([t("plans.analyze"), item.title, ...lines, ...times].join("\n"))}>{t("plans.ask", { name: data.self.name })}</button>}
      {!data.remote && <button className="hover:underline" onClick={() => open(other)}>{t("plans.switch", { name })}</button>}
    </div>
  </article>;
}

export function PersonalPlans({ botId, busy, onOpen, onAsk, directory = false }: Props) {
  const path = "/api/bots/" + botId + "/personal-plans";
  const dialog = useRef<HTMLDialogElement>(null);
  const engine = useStoreSelector(s => {
    const bot = s.bots.find(b => b.id === botId);
    if (!bot) return;
    const chosen = currentTaskBot(bot).modelSelection;
    return s.instances.find(i => i.instanceId === chosen.instanceId)?.displayName;
  });
  const [owner, setOwner] = useState(false);
  const [summary, setSummary] = useState({ pending: 0, draft: false });
  const [opened, setOpened] = useState(false);
  const [data, setData] = useState<Agenda>();
  const [tab, setTab] = useState<Tab>("agents");
  const [to, setTo] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [slots, setSlots] = useState(() => [nextSlot()]);
  const [services, setServices] = useState<Service[]>();
  const [roster, setRoster] = useState<Directory>();
  const [selected, setSelected] = useState("");
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const session = await readSessionState();
      if (!active || !isOwnerOrAdmin(session)) return;
      setOwner(true);
      if (directory) {
        const result = await api<Directory>(path + "?directory", { background: true });
        if (active) { setRoster(result); setOffline(false); }
        return;
      }
      const status = await api<typeof summary>(path + "?summary", { background: true });
      if (active) setSummary(status);
    };
    const update = () => { if (!document.hidden) void refresh().catch(e => { if (active) { setOffline(true); setError(e.message); } }); };
    update();
    const interval = window.setInterval(update, 60000);
    return () => { active = false; window.clearInterval(interval); };
  }, [busy, path, directory]);

  function select(next: Tab, draft?: Agenda["draft"]) {
    setTab(next);
    setSelected("");
    setError("");
    setTo(draft?.to ?? (tab === "people" ? selected : ""));
    setTitle(draft?.title ?? "");
    setSlots([draft?.slot ?? nextSlot()]);
    setText("");
    if (next === "services") {
      setServices(undefined);
      void api<Service[]>(path + "?services").then(setServices, e => setError(e.message));
    }
  }
  async function load(action?: Action, opening = false) {
    setSaving(true);
    setError("");
    try {
      const updated = await api<Agenda>(path, action && { method: "POST", body: JSON.stringify(action) });
      setData(updated);
      setSummary({ pending: updated.items.filter(p => p.next === updated.self.id).length, draft: !!updated.draft });
      if (action) select(action.kind === "block" || action.kind === "remove" ? "calendar" : "inbox");
      else if (opening) {
        if (updated.draft) select("invite", updated.draft);
        else if (updated.items.length) select("inbox");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const close = () => dialog.current?.close();
  const ask = (message: string) => { close(); onAsk(message); };
  if (!owner) return null;
  function show(next: Tab, id = "") {
    dialog.current!.showModal();
    setOpened(true);
    select(next);
    setSelected(id);
    void load(undefined, !directory);
  }
  const calendar = data && [...data.privateEntries, ...data.items.flatMap(p => p.booked ? [{ ...p.booked, title: p.title, id: p.id }] : [])].sort((a, b) => a.start - b.start);
  return <>
    {directory ? <div className="mx-1 space-y-2">
      <button className="flex w-full items-center gap-2 rounded-lg p-2 text-sm hover:bg-control" onClick={() => show("inbox")}>
        <CalendarClock size={16} />{t("plans.inbox")}
        {!!roster?.pending && <strong className="rounded-full bg-ink px-2 text-xs text-panel">{roster.pending}</strong>}
        <ChevronRight size={14} className="ms-auto text-ink-secondary" />
      </button>
      {offline && <p className="px-2 text-xs text-ink-secondary">{t("plans.offline")}</p>}
      {roster && <>
        {roster.people.length > 0 && <section>
          <button className="flex w-full items-center gap-2 px-2 py-1.5 text-xs font-medium text-ink-secondary" onClick={() => show("people")}>
            <Users size={14} />{t("plans.people")}<span className="ms-auto">{roster.people.length}</span>
          </button>
          {roster.people.map(person => <button key={person.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-control" onClick={() => show("people", person.id)}>
            <CircleUserRound size={17} /><span className="truncate">{person.name}</span><ChevronRight size={14} className="ms-auto text-ink-secondary" />
          </button>)}
        </section>}
        <section>
          <button className="flex w-full items-center gap-2 px-2 py-1.5 text-xs font-medium text-ink-secondary" onClick={() => show("services")}>
            <Building2 size={14} />{t("plans.services")}<span className="ms-auto">{roster.services.length}</span>
          </button>
          {roster.services.map(service => <button key={service.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start hover:bg-control" onClick={() => show("services", service.id)}>
            <span className="min-w-0 grow"><span className="block truncate text-sm">{service.name}</span>
              <span className="block truncate text-xs text-ink-secondary">{service.capabilities[0]}</span></span>
            <ChevronRight size={14} className="shrink-0 text-ink-secondary" />
          </button>)}
        </section>
        <div className="pt-2 ps-2 text-xs text-ink-secondary">{t("plans.privateAgents")}</div>
      </>}
    </div> : <div className="pointer-events-auto mb-1 flex w-fit">
      <button type="button" className="flex items-center gap-1.5 rounded-full px-3 py-1 text-xs text-ink-secondary hover:bg-control hover:text-ink" onClick={() => show("agents")}><CalendarClock size={15} />{t("plans.open")}{engine && <span className="text-ink-tertiary">· {engine}</span>}
        {summary.draft ? <strong>{t("plans.draft")}</strong> : !!summary.pending && <strong>{summary.pending}</strong>}
      </button>
    </div>}
    {createPortal(<dialog onClose={() => setOpened(false)} ref={dialog} aria-label={t("plans.open")} className="m-auto max-h-[85dvh] w-[min(94vw,38rem)] rounded-2xl border border-hairline bg-panel text-sm text-ink shadow-xl backdrop:bg-black/30">
      <header className="sticky top-0 z-10 space-y-3 bg-panel p-4">
        <div className="flex items-center gap-2">
          <CalendarClock size={19} /><h2 className="grow text-base font-semibold">{data?.self.name} · {t("plans.open")}</h2>
          <button className={button} aria-label={t("plans.refresh")} disabled={saving} onClick={() => tab === "services" ? select(tab) : void load()}><RefreshCw size={15} /></button>
          <button className={button} aria-label={t("plans.close")} onClick={close}><X size={16} /></button>
        </div>
        {data && <p className="text-xs text-ink-secondary">{t(data.remote ? "plans.remote" : "plans.local")}</p>}
        <nav className="flex flex-wrap gap-1">{tabs.filter(k => (k !== "services" || data?.company) && (k !== "people" || data?.remote)).map(k =>
          <button key={k} aria-pressed={tab === k} className={tab === k ? primary : button} onClick={() => select(k, k === "invite" ? data?.draft : undefined)}>{t(`plans.${k}`)}</button>)}</nav>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </header>
      {opened && tab === "agents" && <div className="px-4 pb-4"><AgentList botId={botId} onOpen={id => { close(); onOpen(id); }} onAsk={ask} /></div>}
      {data && tab !== "agents" && <fieldset disabled={saving} className="min-w-0 space-y-3 px-4 pb-4">
        {tab === "people" && data.people.filter(p => !selected || selected === p.id).map(p => <article key={p.id} className={box}>
          <div className="flex items-center gap-3">
            <CircleUserRound size={25} />
            <div><h3 className="font-semibold">{t("plans.person", { name: p.name })}</h3><p className="text-xs text-ink-secondary">{p.id}</p></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={primary} onClick={() => { select("invite"); setTo(p.id); }}><CalendarClock size={15} />{t("plans.invite")}</button>
            <button className={button} onClick={() => { select("message"); setTo(p.id); }}><Send size={15} />{t("plans.message")}</button>
          </div>
          {data.items.filter(item => item.from === p.id || item.to === p.id).map(item =>
            <Conversation key={item.id + item.history.length} data={data} item={item} save={load} ask={ask} open={onOpen} />)}
        </article>)}
        {tab === "inbox" && (data.items.length ? data.items.map(item =>
          <Conversation key={item.id + item.history.length} data={data} item={item} save={load} ask={ask} open={id => { close(); onOpen(id); }} />)
          : <p className={box}>{t("plans.empty")}</p>)}
        {tab === "calendar" && <>
          <p className="text-ink-secondary">{t("plans.private")}</p>
          {calendar?.length ? calendar.map(entry => <div className={box} key={entry.id}>
            <strong>{entry.title}</strong><p>{when(entry)}</p>
            {data.privateEntries.includes(entry) && <button className={button} onClick={() => void load({ kind: "remove", id: entry.id })}>{t("plans.remove")}</button>}
          </div>) : <p>{t("plans.none")}</p>}
          <h3 className="font-semibold">{t("plans.event")}</h3>
        </>}
        {tab === "services" && <>
          {services?.length === 0 && <p>{t("plans.noServices")}</p>}
          {services?.filter(service => !selected || selected === service.id).map(service => <form key={service.id} className={box} onSubmit={e => {
            e.preventDefault();
            ask(t("plans.consult", { name: service.name, text: String(new FormData(e.currentTarget).get("question")) }));
          }}>
            <strong>{service.name}</strong><p>{service.capabilities.join(" · ")}</p>
            <textarea name="question" className={input} required rows={4} placeholder={t("plans.servicePrompt", { name: service.name })} aria-label={service.name} />
            <button className={primary}><Send size={14} />{t("plans.askService")}</button>
          </form>)}
        </>}
        {(tab === "invite" || tab === "message" || tab === "calendar") && <form className={box} onSubmit={e => {
          e.preventDefault();
          void load(tab === "calendar" ? { kind: "block", slot: slots[0]!, title } : tab === "invite" ? { kind: "invite", to, title, slots } : { kind: "message", to, text });
        }}>
          {tab === "invite" && data.draft && <div className="flex items-center justify-between"><strong>{t("plans.draft")}</strong><button className={button} type="button" onClick={() => void load({ kind: "discard" })}>{t("plans.discard")}</button></div>}
          {tab !== "calendar" && <select className={input} required aria-label={t("plans.choose")} value={to} onChange={e => setTo(e.target.value)}>
            <option value="">{t("plans.choose")}</option>
            {data.people.map(p => <option key={p.id} value={p.id}>{p.name}{data.remote && " · " + p.id}</option>)}
          </select>}
          {tab === "message" ? <textarea className={input} required maxLength={2000} aria-label={t("plans.message")} value={text} onChange={e => setText(e.target.value)} /> : <>
            <input required maxLength={120} className={input} aria-label={t("plans.subject")} placeholder={t("plans.subject")} value={title} onChange={e => setTitle(e.target.value)} />
            {slots.map((slot, i) => <div key={i} className="space-y-1">
              <Slot slot={slot} update={s => setSlots(slots.map((old, j) => i === j ? s : old))} />
              {tab === "invite" && calendar?.some(entry => overlaps(slot, entry)) && <p className="text-danger">{t("plans.busy")}</p>}
              {i > 0 && <button type="button" className={button} onClick={() => setSlots(slots.filter((_, j) => i !== j))}>{t("plans.remove")}</button>}
            </div>)}
          </>}
          <div className="flex justify-end gap-2">
            {tab === "invite" && slots.length < 4 && <button className={button} type="button" onClick={() => {
              const last = slots.at(-1)!;
              setSlots([...slots, { ...last, start: last.start + last.minutes * 60000 }]);
            }}><Plus size={14} />{t("plans.add")}</button>}
            <button className={primary} disabled={tab === "invite" && slots.some(s => calendar?.some(e => overlaps(e, s)))}>{t(tab === "calendar" ? "plans.save" : "plans.send")}</button>
          </div>
        </form>}
      </fieldset>}
    </dialog>, document.body)}
  </>;
}
