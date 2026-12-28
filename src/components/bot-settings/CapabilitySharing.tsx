import { useEffect, useState } from "react";
import { ArrowLeft, BookOpen, ChevronRight, Plug, RefreshCw } from "lucide-react";
import type { CallerParams, IdentityField, AgentPublicationSettings as Service, PublicationSource, CapabilitySource, Publication, SharingCatalog, ToolRef } from "../../../shared/capability-sharing";
import { useStoreSelector } from "@/state/store-select";
import { Collaborators } from "../CapabilityDirectory";
import { api } from "@/state/api";
import { t } from "@/lib/i18n";

const field = "w-full min-w-0 rounded-lg border border-hairline bg-panel px-3 py-2 text-sm text-ink";
const label = "block space-y-1.5 text-[13px] font-medium text-ink";
const same = (a: ToolRef, b: ToolRef) => a.server === b.server && a.tool === b.tool;

const attributes = ["email", "name", "employeeId", "department"] as const;

function CallerMapping({ fields, params, update }: {
  fields?: IdentityField[]; params: CallerParams; update: (next: CallerParams) => void;
}) {
  if (!fields?.length) return null;
  const suggested = fields.flatMap(({ field, attribute }) => attribute && !params.some(p => p.field === field)
    ? [{ field, attribute }] : []);
  return <details className="mt-2 space-y-2 border-t border-hairline pt-2 text-[13px]">
    <summary className="cursor-pointer text-ink-secondary">{t("caps.mapping")} · {params.length
      ? params.map(p => p.field + " ← " + t(`caps.${p.attribute}`)).join(", ")
      : suggested.length ? t("caps.suggestions", { count: suggested.length }) : t("caps.task")}</summary>
    <p className="text-xs text-ink-secondary">{t("caps.mappingHelp")}</p>
    {suggested.length > 0 && <button type="button" className="ui-button ui-button-sm"
      onClick={() => update([...params, ...suggested])}>
      {t("caps.applyMapping")} · {suggested.map(p => p.field + " ← " + t(`caps.${p.attribute}`)).join(", ")}
    </button>}
    {fields.map(({ field: key, description, role, attribute }) => <label key={key} className="flex items-center justify-between gap-2">
      <span className="min-w-0 break-words">
        <span className="block font-medium">{key}</span>
        {description && <span className="block text-xs text-ink-secondary">{description}</span>}
        {role === "subject" && <span className="text-xs text-ink-secondary">{t("caps.subject")}</span>}
      </span>
      <select className="max-w-[50%] rounded-lg border border-hairline bg-panel px-2 py-1.5 text-ink"
        value={params.find(p => p.field === key)?.attribute ?? ""} onChange={event => {
          const next = params.filter(p => p.field !== key);
          const value = attributes.find(a => a === event.target.value);
          if (value) next.push({ field: key, attribute: value });
          update(next);
        }}>
        <option value="">{t("caps.task")}</option>
        {attributes.map(a => <option key={a} value={a}>{t(`caps.${a}`)}{a === attribute ? t("caps.recommended") : ""}</option>)}
      </select>
    </label>)}
  </details>;
}

export function CapabilitySharing({ botId }: { botId: string }) {
  const [restricted, setRestricted] = useState(false);
  const sharing = useStoreSelector(s => s.config?.capabilitySharing);
  return <>
    <Collaborators botId={botId} />
    {sharing && <div className="mb-3 flex gap-1 border-b border-hairline pb-2">
      {[false, true].map(value => <button key={String(value)} type="button" aria-pressed={restricted === value}
        className="rounded-lg px-3 py-1.5 text-[13px] text-ink-secondary hover:bg-control aria-pressed:bg-control aria-pressed:text-ink"
        onClick={() => setRestricted(value)}>{t(value ? "caps.restricted" : "caps.publication")}</button>)}
    </div>}
    {restricted ? <RestrictedSharing botId={botId} /> : <AgentPublication botId={botId} />}
  </>;
}

function RestrictedSharing({ botId }: { botId: string }) {
  const path = "/api/bots/" + botId + "/sharing";
  const [data, setData] = useState<SharingCatalog>();
  const [draft, setDraft] = useState<Publication>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const [analyzing, setAnalyzing] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    const { signal } = control;
    const load = async () => {
      const catalog = await api<SharingCatalog>(path, { signal });
      setData(catalog);
      if (!revision && catalog.sources.every(s => catalog.published.some(g => g.id === s.id))) return;
      setAnalyzing(true);
      const sources = await api<CapabilitySource[]>(path + "/suggest" + (revision ? "?refresh" : ""), { method: "POST", body: "{}", signal });
      setData(current => current && { ...current, sources });
    };
    void load().catch(e => {
      if (!signal.aborted) setError(e.message);
    }).finally(() => { if (!signal.aborted) setAnalyzing(false); });
    return () => control.abort();
  }, [path, revision]);

  const refresh = () => { setData(undefined); setNotice(""); setError(""); setRevision(r => r + 1); };
  const feedback = <>
    {error && <p role="alert" className="break-words text-sm text-danger">{error}</p>}
    {notice && <p role="status" className="text-sm text-ink-secondary">{notice}</p>}
  </>;
  if (!data) return <div className="space-y-3">{feedback}{error
    ? <button className="ui-button" onClick={refresh}>{t("caps.refresh")}</button>
    : <p role="status" className="text-sm text-ink-secondary">{t("caps.scanning")}</p>}</div>;

  const existing = data.published.find(p => p.id === draft?.id);
  const source = data.sources.find(s => s.id === draft?.id);
  const save = async (rule: Publication, remove = false) => {
    setError(""); setSaving(true);
    try {
      await api(path + "/" + rule.id, remove ? { method: "DELETE" } : { method: "PUT", body: JSON.stringify(rule) });
      setData(current => {
        if (!current) return current;
        const published = current.published.filter(p => p.id !== rule.id);
        return { ...current, stale: current.stale.filter(id => id !== rule.id), published: remove ? published : [...published, rule] };
      });
      setDraft(undefined);
      setNotice(t(remove ? "caps.removed" : "discover.saved", { name: rule.name }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!draft || !source) return <div className="space-y-3 text-sm">
    <div className="flex items-center justify-between gap-3">
      <span className="text-ink-secondary" role="status">{analyzing ? t("caps.analyzing") : t("caps.summary", { count: data.sources.length, live: data.published.filter(p => !data.stale.includes(p.id)).length })}</span>
      <button className="ui-button ui-button-sm shrink-0" disabled={analyzing || saving} onClick={refresh}><RefreshCw size={14} />{t("caps.refresh")}</button>
    </div>
    {feedback}
    {data.unavailable.map(name => <p key={name} className="text-ink-secondary">{t("caps.offline", { name })}</p>)}
    {data.published.filter(p => !data.sources.some(s => s.id === p.id)).map(p => <div key={p.id} className="space-y-2 rounded-xl bg-card p-3">
      <p>{t("caps.unavailable", { name: p.name })}</p>
      <button className="ui-button ui-button-sm" disabled={saving} onClick={() => void save(p, true)}>{t("caps.revoke")}</button>
    </div>)}
    {!data.sources.length && <p className="text-ink-secondary">{t("caps.empty")}</p>}
    {data.sources.map(s => {
      const published = data.published.find(g => g.id === s.id);
      const Icon = s.skill ? BookOpen : Plug;
      const needsApproval = s.suggested.some(ref => data.tools.some(tool => same(ref, tool) && !tool.readOnly));
      return <button key={s.id} type="button" disabled={saving || (!published && analyzing)} onClick={() => {
        setNotice(""); setError("");
        setDraft(published ?? { id: s.id, name: s.name, description: s.description, tools: s.suggested, approval: needsApproval, readers: [], departments: [], audience: "people", direct: false });
      }} className="flex w-full items-center gap-3 rounded-xl border border-hairline bg-card p-3 text-start hover:bg-control">
        <Icon size={17} className="shrink-0 text-ink-secondary" />
        <span className="min-w-0 grow space-y-1">
          <span className="block truncate font-medium">{published?.name ?? s.name}</span>
          <span className="block break-words text-[13px] text-ink-secondary">{published?.description ?? s.description}</span>
          <span className="block truncate text-xs text-ink-tertiary">{s.skill ? "Skill · " + s.skill : "MCP · " + s.mcp!.server + " / " + s.mcp!.tool}</span>
        </span>
        <span className="shrink-0 text-xs text-ink-secondary">{t(data.stale.includes(s.id) ? "caps.review" : published ? "caps.shared" : "caps.private")}</span><ChevronRight size={14} className="shrink-0" />
      </button>;
    })}
    <p className="text-xs text-ink-secondary">{t("caps.hint")}</p>
  </div>;

  const patch = (part: Partial<Publication>) => setDraft({ ...draft, ...part });
  const selected = data.tools.filter(tool => draft.tools.some(ref => same(ref, tool)));
  const write = selected.some(tool => !tool.readOnly);
  const invalid = !draft.name.trim() || !draft.description.trim() || (write && selected.length > 1) ||
    selected.length !== draft.tools.length || (draft.audience === "people" && !draft.readers.length);
  return <fieldset disabled={saving} data-setting-saving={saving ? "" : undefined} className="min-w-0 space-y-2.5 text-sm">
    <button type="button" className="flex items-center gap-2 text-ink-secondary hover:text-ink" onClick={() => { setDraft(undefined); setError(""); }}><ArrowLeft size={15} />{t("caps.back")}</button>
    {data.stale.includes(draft.id) && <p className="text-ink-secondary">{t("caps.changed")}</p>}
    <label className={label}><span>{t("caps.name")}</span><input className={field} value={draft.name} maxLength={80} onChange={e => patch({ name: e.target.value })} /></label>
    <label className={label}><span>{t("caps.description")}</span><textarea className={field} rows={2} value={draft.description} maxLength={500} onChange={e => patch({ description: e.target.value })} /></label>
    {draft.audience === "people" && <div className="space-y-2">
      <p className="text-[13px] font-medium">{t("caps.restricted")}</p>
      {!data.people.length && <p className="text-ink-secondary">{t("discover.empty")}</p>}
      {data.people.map(person => <label key={person.id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.readers.includes(person.id)} onChange={e => patch({
          readers: e.target.checked ? [...draft.readers, person.id] : draft.readers.filter(id => id !== person.id),
        })} />
        <span className="break-all">{person.name} · {person.id}</span>
      </label>)}
    </div>}
    {draft.audience === "company" && <p className="text-[13px] text-ink-secondary">{t("discover.public")}</p>}
    <div className="space-y-2 rounded-xl bg-card p-3">
      <h4 className="font-medium">{t("caps.permissions")}</h4>
      {source.skill && <p className="text-xs text-ink-secondary">Skill · {source.skill}</p>}
      {data.tools.filter(tool => source.skill || same(tool, source.mcp!)).map(tool => {
        const ref = draft.tools.find(r => same(r, tool));
        return <div key={tool.server + "/" + tool.tool} className="space-y-2">
          <label className="flex items-center gap-2 break-all">
            {source.skill && <input type="checkbox" checked={!!ref} onChange={() => patch({
              tools: ref ? draft.tools.filter(r => r !== ref) : [...draft.tools, { server: tool.server, tool: tool.tool }],
              approval: !tool.readOnly || draft.approval,
            })} />}
            <span className="min-w-0">{tool.server} / {tool.tool}</span>
          </label>
          {ref && <CallerMapping fields={data.sources.find(s => s.mcp && same(s.mcp, ref))?.fields}
            params={ref.callerParams ?? (ref.callerField ? [{ field: ref.callerField, attribute: "email" }] : [])}
            update={callerParams => patch({ tools: draft.tools.map(r => r === ref ? { ...r, callerField: undefined, callerParams } : r) })} />}
        </div>;
      })}
      {write && <p className="text-[13px] text-ink-secondary">{t(selected.length > 1 ? "caps.singleWrite" : "caps.write")}</p>}
    </div>
    {feedback}
    <div className="flex flex-wrap justify-end gap-2">
      {existing && <button className="ui-button text-danger" onClick={() => void save(existing, true)}>{t("caps.revoke")}</button>}
      <button className="ui-button ui-button-primary" disabled={invalid} onClick={() => void save({ ...draft, approval: write || draft.approval })}>{t(saving ? "caps.saving" : existing ? "caps.update" : "discover.publish")}</button>
    </div>
  </fieldset>;
}

function AgentPublication({ botId }: { botId: string }) {
  const path = "/api/bots/" + botId + "/publication";
  const [sources, setSources] = useState<PublicationSource[]>([]);
  const [mappings, setMappings] = useState<Record<string, CallerParams>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(true);
  const [revision, setRevision] = useState(0);
  const [service, setService] = useState<Service>();
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const control = new AbortController();
    const { signal } = control;
    setAnalyzing(true);
    setNotice("");
    setError("");
    const load = async () => {
      const data = await api<Service>(path, { signal });
      setService(data);
      setDescription(data.capabilities.join("\n"));
      const scan = await api<{ sources: PublicationSource[]; unavailable: string[] }>(path + (revision ? "?refresh" : ""), {
        method: "POST", body: "{}", signal,
      });
      setSources(scan.sources);
      setMappings(Object.fromEntries(data.bindings.filter(b => b.callerParams && scan.sources.some(s =>
        s.id === b.id && s.revision === b.revision)).map(b => [b.id, b.callerParams!])));
      setUnavailable(scan.unavailable);
      setSelected(scan.sources.filter(s => data.bindings.some(b => b.id === s.id && b.revision === s.revision)).map(s => s.id));
    };
    void load().catch(e => { if (!signal.aborted) setError(e.message); })
      .finally(() => { if (!signal.aborted) setAnalyzing(false); });
    return () => control.abort();
  }, [path, revision]);
  if (!service) return <p role="status">{error || t("discover.loading")}</p>;
  const capabilities = description.split("\n").map(line => line.trim()).filter(Boolean);
  const stale = service.bindings.some(b => !sources.some(s => b.id === s.id && b.revision === s.revision));
  const toggle = (source: PublicationSource, checked: boolean) => {
    const ids = new Set(selected);
    if (checked) {
      ids.add(source.id);
      for (const ref of source.suggested) {
        const tool = sources.find(s => s.mcp && same(s.mcp, ref) && s.readOnly);
        if (tool) ids.add(tool.id);
      }
    } else ids.delete(source.id);
    setSelected([...ids]);
    const line = (source.name + " · " + source.description).slice(0, 100);
    const other = capabilities.filter(c => c !== line);
    setDescription((checked ? [...other, line] : other).join("\n"));
  };
  const save = async (enabled: boolean) => {
    setBusy(true);
    setError("");
    setNotice("");
    const bindings = sources.filter(s => selected.includes(s.id)).map(({ id, revision }) => ({ id, revision, callerParams: mappings[id] }));
    const next = { ...service, enabled, capabilities: enabled ? capabilities : service.capabilities, bindings: enabled ? bindings : service.bindings };
    try {
      await api(path, { method: "PUT", body: JSON.stringify({ enabled, capabilities: next.capabilities, bindings: next.bindings }) });
      setService(next);
      setDescription(next.capabilities.join("\n"));
      setNotice(t(enabled ? "discover.published" : "discover.unpublished"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
    <div className="flex items-center justify-between gap-2">
      <p role="status" className="text-ink-secondary">{analyzing ? t("caps.analyzing") : t("caps.summary", { count: sources.length, live: service.enabled ? service.bindings.length : 0 })}</p>
      <button className="ui-button ui-button-sm shrink-0" disabled={analyzing} onClick={() => setRevision(v => v + 1)}><RefreshCw size={14} />{t("caps.refresh")}</button>
    </div>
    {unavailable.map(name => <p key={name} className="text-ink-secondary">{t("caps.offline", { name })}</p>)}
    {!analyzing && stale && <p role="alert" className="text-danger">{t("caps.changed")}</p>}
    {!analyzing && sources.map(s => <div key={s.id} className="rounded-xl border border-hairline bg-card p-3">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input type="checkbox" checked={selected.includes(s.id)} className="mt-1 shrink-0" onChange={e => toggle(s, e.target.checked)} />
        <span className="min-w-0 space-y-1 break-words">
          <span className="block font-medium">{s.name}</span>
          <span className="block text-[13px] text-ink-secondary">{s.description}</span>
          <span className="block text-xs text-ink-tertiary">{s.skill ? "Skill · " + s.skill : "MCP · " + s.mcp!.server + " / " + s.mcp!.tool}</span>
          {s.readOnly === false && <span className="block text-xs text-danger">{t("discover.write")}</span>}
        </span>
      </label>
      {selected.includes(s.id) && <CallerMapping fields={s.fields} params={mappings[s.id] ?? []}
        update={params => setMappings({ ...mappings, [s.id]: params })} />}
    </div>)}
    <p className="text-ink-secondary">{t("discover.companyHelp")}</p>
    <label className={label}><span>{t("caps.description")}</span>
      <textarea className={field} disabled={analyzing} rows={3} value={description} onChange={e => setDescription(e.target.value)} />
    </label>
    {service.lookup && <p className="text-ink-secondary">MCP · {service.lookup}</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {service.enabled && <button className="ui-button text-danger" onClick={() => void save(false)}>{t("caps.revoke")}</button>}
      <button className="ui-button ui-button-primary" disabled={analyzing || !capabilities.length || capabilities.length > 12 || capabilities.some(s => s.length > 100)}
        onClick={() => void save(true)}>{t(service.enabled ? "caps.update" : "discover.publish")}</button>
    </div>
  </fieldset>;
}
