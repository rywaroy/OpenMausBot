import { reloadWorkspace, workspaceModeLabel } from "@/lib/session";
import { useState } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { productName } from "@/lib/brand";
import { t } from "@/lib/i18n";

const inputClass = "block w-full rounded-xl border border-hairline bg-panel px-3 py-2.5 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-2";

export function WorkspaceLogin({ mode }: { mode?: string }) {
  const [choices, setChoices] = useState<{ email: string; name: string }[]>([]);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return <main className="grid h-dvh place-items-center overflow-auto bg-app p-5 text-ink">
    <form className="w-full max-w-sm space-y-5 rounded-3xl border border-hairline bg-card p-7 shadow-sm"
      onSubmit={async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        try {
          const response = await fetch("/api/workspace/login", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ username: data.get("username"), password: data.get("password"), target: data.get("target") ?? undefined }),
          });
          if (response.ok) {
            const result = await response.json();
            if (result.choices) {
              setChoices(result.choices);
              setBusy(false);
              return;
            }
            reloadWorkspace();
            return;
          }
          setError(t(response.status === 403 ? "enterprise.serviceOnly" : response.status === 409 ? "enterprise.activeElsewhere" : response.status === 429 ? "enterprise.wait" : response.status === 401 || response.status === 400
            ? "enterprise.wrongPassword" : "enterprise.loginFailed"));
        } catch {
          setError(t("enterprise.loginFailed"));
        }
        setBusy(false);
      }}>
      <header className="space-y-2 pb-1">
        <img src="/app-icon-192.png" alt="" width={48} height={48} className="mb-5 rounded-xl" />
        <h1 className="text-2xl font-semibold tracking-tight">{t("enterprise.welcome", { app: productName() })}</h1>
        <p className="text-sm text-ink-secondary">{workspaceModeLabel(mode)} · {t("enterprise.enterWorkspace")}</p>
      </header>
      <label className="block space-y-2 text-sm font-medium">{t("enterprise.username")}
        <input className={inputClass} autoFocus required name="username" autoComplete="username" autoCapitalize="none"
          spellCheck={false} maxLength={64} readOnly={busy} />
      </label>
      <div className="space-y-2">
        <label className="text-sm font-medium" htmlFor="workspace-password">{t("enterprise.password")}</label>
        <div className="relative">
          <input className={inputClass + " pr-12"} type={visible ? "text" : "password"} id="workspace-password"
            name="password" autoComplete="current-password" required maxLength={256} readOnly={busy} />
          <button type="button" className="ui-icon-button absolute right-2 top-1/2 -translate-y-1/2"
            aria-label={t(visible ? "enterprise.hidePassword" : "enterprise.showPassword")} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
      </div>
      {choices.length > 0 && <label className="block space-y-2 text-sm font-medium">{t("enterprise.remoteList")}
        <select name="target" required className={inputClass}>
          {choices.map(place => <option key={place.email} value={place.email}>{place.name} · {place.email}</option>)}
        </select>
      </label>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <button type="submit" disabled={busy} className="ui-button ui-button-primary w-full justify-center gap-2">
        {t(busy ? "enterprise.working" : "enterprise.login")}<ArrowRight size={16} />
      </button>
    </form>
  </main>;
}
