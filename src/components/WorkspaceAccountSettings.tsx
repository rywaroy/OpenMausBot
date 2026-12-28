import { useWorkspaceExit } from "./use-workspace-exit";
import { reloadWorkspace, workspaceModeLabel } from "@/lib/session";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { SettingsGroup } from "./SettingsPrimitives";

const path = "/api/workspace/account";
type Account = { local?: boolean; directory?: string; managed?: string; mode?: string; origin?: string; email?: string; online: boolean; connected: boolean; revoked?: boolean };
const field = "w-full min-w-0 rounded-lg border border-hairline bg-panel px-3 py-2 text-sm text-ink";
const errors = ["wrongPassword", "invalid", "member", "bound", "code", "wait", "busy"] as const;

export function WorkspaceAccountSettings() {
  const workspaceExit = useWorkspaceExit();
  const [account, setAccount] = useState<Account>();
  const [places, setPlaces] = useState<{ name: string; email: string; url: string }[]>([]);
  const [origin, setOrigin] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api<Account>(path, { signal: controller.signal }).then(data => {
      setAccount(data);
      setEmail(data.email ?? "");
      setOrigin(data.origin ?? "");
    }).catch(e => {
      if (!controller.signal.aborted && e.status !== 404 && e.status !== 403) setError(t("enterprise.server"));
    });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!account?.connected || busy) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void api<Account>(path, { signal: controller.signal }).then(setAccount).catch(() => setAccount(old => old && { ...old, online: false }));
    }, 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [account?.connected, busy]);

  useEffect(() => {
    if (!account?.local || !account.connected || !account.online) return;
    const controller = new AbortController();
    void api<{ entries: typeof places }>("/api/workspace/places", { signal: controller.signal })
      .then(result => setPlaces(result.entries)).catch(() => {
        if (!controller.signal.aborted) setError(t("enterprise.server"));
      });
    return () => controller.abort();
  }, [account?.local, account?.connected, account?.online, account?.email]);

  async function enter(target: string) {
    setBusy(true);
    try {
      await api("/api/workspace/places", { method: "POST", body: JSON.stringify({ target }) });
      reloadWorkspace();
    } catch {
      setError(t("enterprise.loginFailed"));
      setBusy(false);
    }
  }

  async function submit(action: "start" | "verify" | "logout" | "password", credentials?: FormData) {
    setError("");
    setBusy(true);
    try {
      const data = await api<Account>(path, { method: "POST", body: JSON.stringify({ action, username: credentials?.get("username"), password: credentials?.get("password"), origin: origin.trim(), email: email.trim(), code }) });
      if (account?.local && action !== "start") return reloadWorkspace();
      setCode("");
      setSent(action === "start");
      if (action !== "start") {
        setAccount(data);
        setOrigin(data.origin ?? "");
        setEmail(data.email ?? "");
        if (data.revoked === false) setError(t("enterprise.localLogout"));
      }
    } catch (e) {
      const key = errors.find(k => e instanceof ApiError && e.body?.error === k);
      setError(t(key ? `enterprise.${key}` : "enterprise.server"));
    } finally {
      setBusy(false);
    }
  }

  if (!account && !error) return null;
  return <SettingsGroup label={t("enterprise.title")} block="enterprise">
    <div className="space-y-3 rounded-xl border border-hairline bg-card p-4 text-sm text-ink">
      {account?.managed ? <>
        <p className="font-medium">{account.managed} · {workspaceModeLabel(account.mode)}</p>
        {workspaceExit.dialog}
        <p className="break-words text-ink-secondary">{account.email} · {t(account.online ? "enterprise.online" : "enterprise.reconnecting")}</p>
        <button type="button" className="ui-button" onClick={() => void workspaceExit.leave()}>
          {t("enterprise.switch")}
        </button>
      </> : account?.connected ? <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 break-words">
            <p className="font-medium">{account.email ?? t("enterprise.linked")}</p>
            <p className="text-ink-secondary">{account.origin}</p>
          </div>
          <span role="status">{t(account.online ? "enterprise.online" : "enterprise.reconnecting")}</span>
        </div>
        {account.local && places.length > 0 && <div className="space-y-2 border-t border-hairline pt-3">
          <p className="font-medium">{t("enterprise.remoteList")}</p>
          <p className="text-xs text-ink-secondary">{t("enterprise.remoteHelp")}</p>
          {places.map(place => <button type="button" key={place.email} disabled={busy || !account.online} onClick={() => void enter(place.email)}
            className="flex w-full items-center justify-between gap-2 rounded-lg bg-panel p-3 text-left hover:bg-control">
            <span className="min-w-0 break-words"><strong>{place.name}</strong><span className="block text-xs text-ink-secondary">{place.email} · {new URL(place.url).host}</span></span>
            <span className="shrink-0 text-sm font-medium">{t("enterprise.manage")}</span>
          </button>)}
        </div>}
        <button type="button" className="ui-button" disabled={busy} onClick={() => void submit("logout")}>{t("enterprise.logout")}</button>
      </> : account?.local && account.directory ? <form onSubmit={event => {
        event.preventDefault();
        void submit("password", new FormData(event.currentTarget));
      }}>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <p className="break-words text-ink-secondary">{account.directory}</p>
          <label className="block space-y-1"><span>{t("enterprise.username")}</span>
            <input className={field} name="username" required autoCapitalize="none" autoComplete="username" />
          </label>
          <label className="block space-y-1"><span>{t("enterprise.password")}</span>
            <input className={field} name="password" type="password" required autoComplete="current-password" />
          </label>
          <button type="submit" className="ui-button ui-button-primary">{t(busy ? "enterprise.working" : "enterprise.join")}</button>
        </fieldset>
      </form> : account && <form onSubmit={event => { event.preventDefault(); void submit(sent ? "verify" : "start"); }}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
          <p className="text-ink-secondary">{t("enterprise.help")}</p>
          <label className="block space-y-1"><span>{t("enterprise.address")}</span>
            <input className={field} type="url" required readOnly={sent || !!account.email} placeholder="https://agent.example.com"
              autoCapitalize="none" value={origin} onChange={e => setOrigin(e.target.value)} />
          </label>
          <label className="block space-y-1"><span>{t("enterprise.email")}</span>
            <input className={field} type="email" autoComplete="email" required readOnly={sent || !!account.email}
              value={email} onChange={e => setEmail(e.target.value)} />
          </label>
          {sent && <label className="block space-y-1"><span>{t("enterprise.otp")}</span>
            <input className={field} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" required
              value={code} onChange={e => setCode(e.target.value.replace(/\s/g, ""))} />
          </label>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className="ui-button ui-button-primary">{t(busy ? "enterprise.working" : sent ? "enterprise.join" : "enterprise.send")}</button>
            {sent && <button type="button" className="ui-button" onClick={() => { setSent(false); setCode(""); setError(""); }}>{t("enterprise.back")}</button>}
          </div>
        </fieldset>
      </form>}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  </SettingsGroup>;
}
