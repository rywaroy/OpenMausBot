import { Building2, ChevronRight, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { isOwnerOrAdmin, readSessionState } from "@/lib/session";
import { api } from "@/state/api";

type Entry = { id: string; name: string; capabilities: string[] };
type Directory = { services: Entry[]; people: Entry[] };

export function CapabilityDirectory({ botId, start }: { botId: string; start: (prompt: string) => void }) {
  const [data, setData] = useState<Directory>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (document.hidden || !isOwnerOrAdmin(await readSessionState())) return;
      const directory = await api<Directory>("/api/bots/" + botId + "/capabilities", { background: true });
      if (active) { setData(directory); setOffline(false); }
    };
    const update = () => void refresh().catch(() => { if (active) setOffline(true); });
    update();
    const timer = window.setInterval(update, 10000);
    document.addEventListener("visibilitychange", update);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [botId]);

  if (offline) return <p className="px-2 text-xs text-ink-secondary">{t("plans.offline")}</p>;
  if (!data) return null;
  return <div className="space-y-3 px-2 py-2">
    {(["people", "services"] as const).map(group => {
      const services = group === "services";
      const Icon = services ? Building2 : Users;
      const entries = data[group].filter(agent => agent.capabilities.length);
      return entries.length > 0 && <section key={group}>
        <h3 className="flex items-center gap-2 px-2 py-1.5 text-xs font-medium text-ink-secondary">
          <Icon size={14} />{t(services ? "plans.services" : "plans.people")}
        </h3>
        {entries.map(entry => <button key={entry.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-start text-sm hover:bg-control"
          onClick={() => start(t(services ? "plans.useService" : "plans.usePerson", { name: entry.name }))}>
          <span className="min-w-0 grow">
            <span className="block truncate">{entry.name}</span>
            {entry.capabilities.map(c => <span key={c} className="block truncate text-xs text-ink-secondary" title={c}>{c}</span>)}
          </span>
          <ChevronRight size={14} className="shrink-0 text-ink-secondary" />
        </button>)}
      </section>;
    })}
    <div className="px-2 text-xs text-ink-secondary">{t("plans.privateAgents")}</div>
  </div>;
}
