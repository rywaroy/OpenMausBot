import { ChevronDown, Laptop, Server, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { reloadWorkspace } from "@/lib/session";
import { api } from "@/state/api";
import { useSessionState } from "./SidebarProfileMenu";
import { EnterpriseAdmin } from "./EnterpriseAdmin";
import { WorkspaceAccountSettings } from "./WorkspaceAccountSettings";

export function WorkspaceSwitcher({ compact }: { compact: boolean }) {
  const session = useSessionState();
  const dialog = useRef<HTMLDialogElement>(null);
  const [remote, setRemote] = useState<string>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const local = session?.kind === "loopback" && session.workspaceId;
  const service = session?.kind === "session" && session.workspaceMode === "service" && session.workspaceUsername;
  useEffect(() => {
    if (!service) return;
    void api<{ selected?: { name: string } }>("/api/workspace/mode").then(result => setRemote(result.selected?.name));
  }, [service]);
  if (!local && !service) return null;
  const row = compact ? "ui-icon-button mx-auto" : "mx-2 flex w-[calc(100%-1rem)] items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink hover:bg-control";
  if (service) {
    const label = t("enterprise.remoteWorkspace", { name: remote || service });
    return <div className="rounded-lg bg-control py-1 text-ink">
      <div className={row} title={label}><Server size={17} className="shrink-0" />{!compact && <span className="truncate">{label}</span>}</div>
      {remote && <button type="button" title={t("enterprise.backLocal")} aria-label={t("enterprise.backLocal")} className={row}
        onClick={async () => {
          try {
            await api("/api/workspace/places", { method: "POST", body: JSON.stringify({ target: null }) });
            reloadWorkspace();
          } catch { setError(true); }
        }}><Laptop size={17} />{!compact && t("enterprise.backLocal")}</button>}
      {error && <p role="alert" className="px-2 text-sm text-danger">{t("enterprise.server")}</p>}
    </div>;
  }
  return <>
    <button type="button" className={row} title={t("enterprise.localWorkspace")} aria-label={t("enterprise.localWorkspace")}
      onClick={() => { setOpen(true); dialog.current!.showModal(); }}>
      <Laptop size={17} />{!compact && <>{t("enterprise.localWorkspace")}<ChevronDown className="ml-auto" size={15} /></>}
    </button>
    <EnterpriseAdmin compact={compact} row={row} />
    <dialog ref={dialog} aria-label={t("enterprise.localWorkspace")} onClose={() => setOpen(false)}
      className="m-auto max-h-[85dvh] w-[min(440px,92vw)] space-y-4 overflow-auto rounded-2xl border border-hairline bg-panel p-5 text-ink shadow-2xl backdrop:bg-black/40">
      <div className="flex items-center gap-2">
        <Laptop size={18} /><h2 className="font-semibold">{t("enterprise.localWorkspace")}</h2>
        <button type="button" className="ui-icon-button ml-auto" aria-label={t("enterprise.closeWorkspace")} onClick={() => dialog.current?.close()}><X size={17} /></button>
      </div>
      <p className="text-sm text-ink-secondary">{t("enterprise.localHelp")}</p>
      {open && <WorkspaceAccountSettings />}
    </dialog>
  </>;
}
