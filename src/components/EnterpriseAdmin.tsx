import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Building2, Check, Plus, Search, Server, Users, X } from "lucide-react";
import type { EnterpriseMember, EnterpriseState, EnterpriseWorkspace } from "../../shared/enterprise";
import { t } from "@/lib/i18n";
import { reloadWorkspace } from "@/lib/session";
import { api, ApiError } from "@/state/api";

const path = "/api/workspace/admin";
const field = "w-full rounded-lg border border-hairline bg-panel px-3 py-2 text-sm text-ink";
type Edit = { kind: "member"; value?: EnterpriseMember } | { kind: "workspace"; value?: EnterpriseWorkspace };
type Prompt = { text: string; label: string; body: Record<string, unknown> };

export function EnterpriseAdmin({ compact, row }: { compact: boolean; row: string }) {
  const [allowed, setAllowed] = useState(false);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ admin?: boolean }>("/api/workspace/places", { signal: controller.signal })
      .then(data => setAllowed(!!data.admin)).catch(() => setAllowed(false));
    return () => controller.abort();
  }, []);
  if (!allowed) return null;
  return <>
    <button type="button" className={row} aria-label={t("enterpriseAdmin.title")} title={t("enterpriseAdmin.title")}
      onClick={() => { setOpen(true); dialog.current!.showModal(); }}>
      <Building2 size={17} />{!compact && t("enterpriseAdmin.title")}
    </button>
    <dialog ref={dialog} aria-label={t("enterpriseAdmin.title")} onClose={() => setOpen(false)}
      className="m-auto w-[min(760px,95vw)] rounded-2xl border border-hairline bg-panel text-ink shadow-2xl backdrop:bg-black/40">
      {open && <AdminPanel close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

function AdminPanel({ close }: { close: () => void }) {
  const [data, setData] = useState<EnterpriseState>();
  const [people, setPeople] = useState(false);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Edit>();
  const [prompt, setPrompt] = useState<Prompt>();
  const [secret, setSecret] = useState<{ name: string; password: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (busy || edit || prompt) return;
    const controller = new AbortController();
    const refresh = () => void api<EnterpriseState>(path, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setData(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError(t("enterpriseAdmin.failed"));
    });
    refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [busy, edit, prompt]);

  function navigate(next?: Edit) {
    setEdit(next);
    setError("");
    setPrompt(undefined);
    setSecret(undefined);
    setSaved(false);
  }

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const { password, ...result } = await api<EnterpriseState>(path, { method: "POST", body: JSON.stringify(body) });
      setData(result);
      navigate();
      setSaved(true);
      if (password) setSecret({ name: result.members.find(m => m.email === body.email)?.username ?? "", password });
    } catch (e) {
      const code = e instanceof ApiError && e.body?.error;
      setError(t(code === "duplicate" ? "enterpriseAdmin.duplicate" : code === "admins" ? "enterpriseAdmin.choose" :
        e instanceof ApiError && e.status === 400 ? "enterpriseAdmin.invalid" : "enterpriseAdmin.failed"));
    } finally { setBusy(false); }
  }

  async function enter(target: string) {
    setBusy(true);
    try {
      await api("/api/workspace/places", { method: "POST", body: JSON.stringify({ target }) });
      reloadWorkspace();
    } catch { setBusy(false); setError(t("enterprise.loginFailed")); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name")).trim();
    const email = String(form.get("email")).trim().toLowerCase();
    if (edit?.kind === "member") {
      void save({ action: edit.value ? "editMember" : "addMember", email, name, admin: form.has("admin"),
        username: form.get("username"), department: form.get("department") });
    } else {
      const admins = form.getAll("admins");
      if (!admins.length) return setError(t("enterpriseAdmin.choose"));
      void save({ action: edit?.value ? "editWorkspace" : "addWorkspace", email, name, admins,
        description: form.get("description"), official: form.has("official"), running: form.has("running") });
    }
  }

  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase().trim());
  const members = data?.members.filter(m => matches([m.email, m.name, m.username, m.department].join(" "))) ?? [];
  const places = data?.workspaces.filter(w => matches([w.email, w.name, w.description, ...w.admins].join(" "))) ?? [];
  const title = !edit ? t("enterpriseAdmin.title") : edit.kind === "member"
    ? t(edit.value ? "enterpriseAdmin.editMember" : "enterpriseAdmin.addMember")
    : t(edit.value ? "enterpriseAdmin.editPlace" : "enterpriseAdmin.addPlace");
  const buttons = "flex flex-wrap items-center gap-2";
  return <div className="flex max-h-[88dvh] flex-col text-sm">
    <header className="flex items-center gap-3 border-b border-hairline px-5 py-4">
      {edit || prompt ? <button className="ui-icon-button" aria-label={t("enterprise.back")} onClick={() => navigate()}><ArrowLeft size={17} /></button> : <Building2 size={19} />}
      <h2 className="text-base font-semibold">{title}</h2>
      {saved && !edit && !prompt && <span role="status" className={buttons}><Check size={15} />{t("enterpriseAdmin.saved")}</span>}
      <button className="ui-icon-button ml-auto" aria-label={t("common.close")} onClick={close}><X size={17} /></button>
    </header>
    {error && <p className="px-5 pt-3 text-danger" role="alert">{error}</p>}
    <div className="min-h-0 overflow-auto p-5">
      {!data ? <p>{t("enterprise.working")}</p> : prompt ? <div className="space-y-5">
        <p>{prompt.text}</p>
        <div className={buttons + " justify-end"}>
          <button className="ui-button" onClick={() => navigate()}>{t("common.cancel")}</button>
          <button className="ui-button ui-button-primary" disabled={busy} onClick={() => void save(prompt.body)}>{prompt.label}</button>
        </div>
      </div> : edit ? <form onSubmit={submit}><fieldset className="space-y-4" disabled={busy}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1"><span>{t("enterpriseAdmin.name")}</span>
            <input className={field} name="name" required maxLength={80} defaultValue={edit.value?.name} /></label>
          <label className="space-y-1"><span>{t(people ? "enterprise.email" : "enterpriseAdmin.address")}</span>
            <input className={field} name="email" type="email" required readOnly={!!edit.value} defaultValue={edit.value?.email} /></label>
        </div>
        {edit.kind === "member" ? <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1"><span>{t("enterprise.username")}</span>
              <input className={field} name="username" readOnly={!!edit.value} required={!edit.value}
                pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*" maxLength={64} defaultValue={edit.value?.username} />
              {!edit.value && <span className="text-xs text-ink-secondary">{t("enterpriseAdmin.usernameHelp")}</span>}</label>
            <label className="space-y-1"><span>{t("enterpriseAdmin.department")}</span>
              <input className={field} name="department" maxLength={80} defaultValue={edit.value?.department} /></label>
          </div>
          <label className={buttons}><input type="checkbox" name="admin" defaultChecked={edit.value?.admin}
            disabled={edit.value?.email === data.self} />{t("enterpriseAdmin.admin")}</label>
          {edit.value?.email === data.self && <input type="hidden" name="admin" value="on" />}
          <p className="text-ink-secondary">{t("enterpriseAdmin.adminHelp")}</p>
        </> : <>
          <label className="block space-y-1"><span>{t("enterpriseAdmin.description")}</span>
            <input className={field} name="description" maxLength={300} defaultValue={edit.value?.description} /></label>
          <fieldset>
            <legend className="font-medium">{t("enterpriseAdmin.admins")}</legend>
            <p className="my-2 text-ink-secondary">{t("enterpriseAdmin.scope")}</p>
            <div className="grid max-h-48 gap-2 overflow-auto rounded-xl border border-hairline bg-card p-3 sm:grid-cols-2">
              {data.members.filter(m => !m.disabled).map(m => <label key={m.email} className={buttons + " break-all"}>
                <input type="checkbox" name="admins" value={m.email} defaultChecked={edit.value ? edit.value.admins.includes(m.email) : m.email === data.self} />
                <span>{m.name} <span className="text-xs text-ink-secondary">{m.email}</span></span>
              </label>)}
            </div>
          </fieldset>
          <label className={buttons}><input type="checkbox" name="official" defaultChecked={edit.value?.official ?? true} />{t("enterpriseAdmin.official")}</label>
          {!edit.value && <>
            <label className={buttons}><input type="checkbox" name="running" defaultChecked />{t("enterpriseAdmin.runNow")}</label>
            <p className="text-ink-secondary">{t("enterpriseAdmin.model")}</p>
          </>}
        </>}
        <div className={buttons + " justify-end"}>
          <button type="button" className="ui-button" onClick={() => navigate()}>{t("common.cancel")}</button>
          <button type="submit" className="ui-button ui-button-primary">{t(busy ? "enterprise.working" : "common.save")}</button>
        </div>
      </fieldset></form> : <div className="space-y-4">
        <div className={buttons}>
          {[false, true].map(tab => <button key={String(tab)} aria-pressed={tab === people}
            className={"ui-button gap-2 " + (people === tab ? "bg-control font-medium" : "text-ink-secondary")}
            onClick={() => { navigate(); setPeople(tab); setQuery(""); }}>
            {tab ? <Users size={16} /> : <Server size={16} />}
            {t(tab ? "enterpriseAdmin.members" : "enterpriseAdmin.places")} {tab ? data.members.length : data.workspaces.length}
          </button>)}
          <button className="ui-button ui-button-primary ml-auto gap-2" onClick={() => navigate({ kind: people ? "member" : "workspace" })}>
            <Plus size={16} />{t(people ? "enterpriseAdmin.addMember" : "enterpriseAdmin.addPlace")}
          </button>
        </div>
        {secret && <div role="status" className="space-y-2 rounded-xl border border-hairline bg-card p-4">
          <p>{t("enterpriseAdmin.secret", { name: secret.name })}</p>
          <code className="select-all break-all text-base">{secret.password}</code>
          <button className="ui-icon-button float-right" aria-label={t("common.close")} onClick={() => setSecret(undefined)}><X size={15} /></button>
        </div>}
        <label className="flex items-center gap-2 rounded-lg border border-hairline bg-card px-3 py-2">
          <Search size={15} className="text-ink-secondary" />
          <input type="search" className="min-w-0 flex-1 bg-transparent" placeholder={t("enterpriseAdmin.search")}
            aria-label={t("enterpriseAdmin.search")} value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <fieldset disabled={busy} className="divide-y divide-hairline">
          {(people ? members : places).length === 0 && <p className="py-6 text-center text-ink-secondary">{t("enterpriseAdmin.empty")}</p>}
          {people ? members.map(m => <div key={m.email} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 space-y-1 break-all">
              <p className="font-semibold">{m.name} <span className="text-xs font-normal text-ink-secondary">{m.admin && t("enterpriseAdmin.admin") + " · "}{t(m.disabled ? "enterpriseAdmin.disabled" : "enterpriseAdmin.enabled")}</span></p>
              <p className="text-xs text-ink-secondary">{[m.username, m.email, m.department].filter(Boolean).join(" · ")}</p>
            </div>
            <div className={buttons}>
              <button className="ui-button" onClick={() => navigate({ kind: "member", value: m })}>{t("enterpriseAdmin.editMember")}</button>
              {m.email !== data.self && <>
                {m.username && <button className="ui-button" onClick={() => setPrompt({ text: t("enterpriseAdmin.resetAsk", { name: m.name }),
                  label: t("enterpriseAdmin.reset"), body: { action: "resetPassword", email: m.email } })}>{t("enterpriseAdmin.reset")}</button>}
                <button className="ui-button" onClick={() => m.disabled ? void save({ action: "disable", email: m.email, disabled: false }) :
                  setPrompt({ text: t("enterpriseAdmin.disableAsk", { name: m.name }), label: t("enterpriseAdmin.disable"),
                    body: { action: "disable", email: m.email, disabled: true } })}>{t(m.disabled ? "enterpriseAdmin.enable" : "enterpriseAdmin.disable")}</button>
              </>}
            </div>
          </div>) : places.map(w => <div key={w.email} className="space-y-3 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 break-all">
                <h3 className="text-base font-semibold">{w.name}</h3>
                <p className="text-xs text-ink-secondary">{w.email}</p>
              </div>
              <span className="rounded-full bg-control px-3 py-1 text-xs font-medium">
                {t(w.archived ? "enterpriseAdmin.archived" : !w.running ? "enterpriseAdmin.stopped" : w.online ? "enterpriseAdmin.online" : "enterpriseAdmin.starting")}
              </span>
            </div>
            {w.description && <p className="break-words">{w.description}</p>}
            <p className="break-all text-ink-secondary">{t("enterpriseAdmin.admins")} · {w.admins.map(id => data.members.find(m => m.email === id)?.name ?? id).join(" / ")}</p>
            <div className={buttons}>
              {w.archived ? <button className="ui-button" onClick={() => void save({ action: "archive", email: w.email, archived: false })}>{t("enterpriseAdmin.restore")}</button> : <>
                {w.admins.includes(data.self) && <button className="ui-button ui-button-primary" disabled={!w.online} onClick={() => void enter(w.email)}>{t("enterprise.manage")}</button>}
                <button className="ui-button" onClick={() => navigate({ kind: "workspace", value: w })}>{t("enterpriseAdmin.editPlace")}</button>
                <button className="ui-button" onClick={() => w.running ? setPrompt({ text: t("enterpriseAdmin.stopAsk", { name: w.name }),
                  label: t("enterpriseAdmin.stop"), body: { action: "run", email: w.email, running: false } }) : void save({ action: "run", email: w.email, running: true })}>
                  {t(w.running ? "enterpriseAdmin.stop" : "enterpriseAdmin.start")}</button>
                {!w.running && <button className="ui-button" onClick={() => setPrompt({ text: t("enterpriseAdmin.archiveAsk", { name: w.name }),
                  label: t("enterpriseAdmin.archive"), body: { action: "archive", email: w.email, archived: true } })}>{t("enterpriseAdmin.archive")}</button>}
              </>}
            </div>
          </div>)}
        </fieldset>
      </div>}
    </div>
  </div>;
}
