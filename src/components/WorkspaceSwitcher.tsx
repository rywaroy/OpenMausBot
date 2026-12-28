import { ChevronRight, CircleUserRound, Laptop, LogIn, Server, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { reloadWorkspace } from "@/lib/session";
import { api, ApiError } from "@/state/api";
import { EnterpriseAdmin } from "./EnterpriseAdmin";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";
import { useSessionState } from "./SidebarProfileMenu";
import { WorkspaceAccountSettings } from "./WorkspaceAccountSettings";

type Access = { email?: string; admin?: boolean; entries: { name: string; email: string }[] };

export function WorkspaceSwitcher({ compact }: { compact: boolean }) {
  const session = useSessionState();
  const dialog = useRef<HTMLDialogElement>(null);
  const [remote, setRemote] = useState<string>();
  const [access, setAccess] = useState<Access>();
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const local = session?.kind === "loopback" && session.workspaceId;
  const service = session?.kind === "session" && session.workspaceMode === "service" && session.workspaceUsername;
  useEffect(() => {
    if (!service) return;
    void api<{ selected?: { name: string } }>("/api/workspace/mode").then(result => setRemote(result.selected?.name));
  }, [service]);
  useEffect(() => {
    if (!local) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      void api<Access>("/api/workspace/places", { signal: controller.signal }).then(setAccess).catch(error => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) setAccess({ entries: [] });
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
    };
  }, [local, revision]);

  async function select(target: string | null) {
    setBusy(true);
    setError(false);
    try {
      await api("/api/workspace/places", { method: "POST", body: JSON.stringify({ target }) });
      reloadWorkspace();
    } catch {
      setError(true);
      setBusy(false);
    }
  }

  if (!local && !service) return null;
  const row = compact ? "ui-icon-button mx-auto" : "mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-secondary hover:bg-control hover:text-ink";
  const failure = error && <p role="alert" className="px-2 text-sm text-danger">{t("enterprise.loginFailed")}</p>;
  if (service) {
    const label = t("enterprise.remoteWorkspace", { name: remote || service });
    return <div className="flex flex-col rounded-lg bg-control py-1 text-ink">
      <div className={row} title={label}><Server size={17} className="shrink-0" />{!compact && <span className="truncate">{label}</span>}</div>
      {remote && <button type="button" title={t("enterprise.backLocal")} aria-label={t("enterprise.backLocal")} className={row}
        disabled={busy} onClick={() => void select(null)}><Laptop size={17} />{!compact && t("enterprise.backLocal")}</button>}
      {failure}
    </div>;
  }
  const places = access?.entries ?? [];
  const manage = (name: string) => t("enterprise.manageTeam", { name });
  const signedOut = access && !access.email;
  const title = t(signedOut ? "enterprise.signIn" : "enterprise.account");
  const Icon = signedOut ? LogIn : CircleUserRound;
  return <div className="flex flex-col">
    {access?.admin && <EnterpriseAdmin compact={compact} row={row} onClose={() => setRevision(n => n + 1)} />}
    {places.length === 1 && <button type="button" className={row} disabled={busy} title={manage(places[0].name)}
      aria-label={manage(places[0].name)} onClick={() => void select(places[0].email)}>
      <Server size={17} className="shrink-0" />{!compact && <span className="truncate">{manage(places[0].name)}</span>}
    </button>}
    {places.length > 1 && <SidebarPopoverMenu width={260} triggerClassName={row} triggerTitle={t("enterprise.teams")}
      ariaLabel={t("enterprise.teams")} triggerLabel={t("enterprise.teams")}
      items={places.map(place => ({ key: place.email, label: manage(place.name), subtitle: place.email,
        disabled: busy, onSelect: () => void select(place.email) }))}
      renderTrigger={() => <><Server size={17} />{!compact && <>{t("enterprise.teams")}<ChevronRight size={15} className="ms-auto rtl:rotate-180" /></>}</>} />}
    {failure}
    <button type="button" className={row} title={access?.email ? `${title} · ${access.email}` : title} aria-label={title} aria-haspopup="dialog"
      onClick={() => { setOpen(true); dialog.current!.showModal(); }}>
      <Icon size={17} className="shrink-0" />{!compact && <><span className="shrink-0">{title}</span>{access?.email &&
        <span className="ms-auto min-w-0 truncate text-xs text-ink-tertiary">{access.email}</span>}</>}
    </button>
    <dialog ref={dialog} aria-label={title} onClose={() => setOpen(false)}
      className="m-auto max-h-[85dvh] w-[min(440px,92vw)] space-y-4 overflow-auto rounded-2xl border border-hairline bg-panel p-5 text-ink shadow-2xl backdrop:bg-black/40">
      <div className="flex items-center gap-2">
        <Icon size={18} /><h2 className="font-semibold">{title}</h2>
        <button type="button" className="ui-icon-button ml-auto" aria-label={t("enterprise.closeAccount")} onClick={() => dialog.current?.close()}><X size={17} /></button>
      </div>
      {open && <WorkspaceAccountSettings inDialog />}
      <p className="text-sm text-ink-secondary">{t("enterprise.localHelp")}</p>
    </dialog>
  </div>;
}
