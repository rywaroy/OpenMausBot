import { use, useId, useState } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, GitFork, Search } from "lucide-react";
import type { AgentFlowEntry } from "../../packages/phone-protocol/src/agent-flow";
import { BotExchangesContext } from "@/lib/use-bot-exchanges";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

function stepsOf({ caller, trace, status }: AgentFlowEntry) {
  const path = [caller];
  return trace.map(event => {
    const { agent, depth } = event;
    if (event.event !== "execute") return { event, from: agent };
    path[depth] = agent;
    return { event, from: path[depth - 1], state: event.finished ? "done" as const : status };
  });
}

const labels = {
  working: "chat.botExchange.working",
  done: "discover.returned",
  failed: "discover.callFailed",
  stopped: "handoff.end.stopped",
  pending: "discover.pending",
} as const;

export function AgentFlowDetails({ entries }: { entries: AgentFlowEntry[] }) {
  return <ol className="space-y-2 text-[13px] leading-[18px] text-ink-secondary [overflow-wrap:anywhere]">
    {entries.flatMap(stepsOf).map(({ event, from, state }, index) => {
      const call = event.event === "execute";
      return <li key={index} className="flex items-start gap-2" style={{ marginInlineStart: (event.depth - 1) * 12 }}>
        {call ? <GitFork size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
          : <Search size={14} aria-hidden="true" className="mt-0.5 shrink-0" />}
        <div className="min-w-0">
          {call ? <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {from && <><bdi>{from}</bdi><ArrowRight size={14} aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />
              <span className="sr-only">{t("discover.calls")}</span></>}
            <bdi className="font-medium text-ink">{event.agent}</bdi>
            {event.workspace && <bdi className="text-xs">{event.workspace}</bdi>}
            {state && <span className={cn("inline-flex items-center gap-1 text-xs", state === "failed" && "text-danger")}>
              {state === "done" && <Check size={14} aria-hidden="true" />}{t(labels[state])}
            </span>}
          </div> : <>
            <bdi className="font-medium text-ink">{from}</bdi> · {t(event.event === "semantic" ? "discover.semantic" : "discover.lookup")}
            <p className="mt-0.5 text-xs">{event.matches?.length
              ? t("discover.candidates", { names: event.matches.join(" · ") }) : t("discover.noMatches")}</p>
          </>}
        </div>
      </li>;
    })}
  </ol>;
}

export function AgentFlow({ entries, active }: { entries: AgentFlowEntry[]; active?: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? (active ?? entries.some(entry => entry.status === "working"));
  const calls = entries.flatMap(stepsOf).filter(step => step.event.event === "execute");
  const summary = calls.length ? calls.map(({ from, event }, i) => {
    if (!i) return from ? `${from} → ${event.agent}` : event.agent;
    return calls[i - 1].event.agent === from ? ` → ${event.agent}` : ` · ${from} → ${event.agent}`;
  }).join("") : entries[0].trace[0].agent;
  return <div className="min-w-0 max-w-full self-start">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)} className="ui-pill" title={summary}>
      {calls.length ? <GitFork size={14} aria-hidden="true" className="shrink-0" /> : <Search size={14} aria-hidden="true" className="shrink-0" />}
      <span className="shrink-0">{t(calls.length ? "discover.flow" : "discover.lookup")}</span>
      {summary && <bdi className="truncate font-medium text-ink">{summary}</bdi>}
      {entries.some(entry => entry.status === "failed") && <span className="shrink-0 text-danger">{t("discover.callFailed")}</span>}
      {open ? <ChevronDown size={12} aria-hidden="true" className="shrink-0" /> :
        <ChevronRight size={12} aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />}
    </button>
    <div id={id} hidden={!open} className="ms-3 mt-2 border-s border-hairline py-1 ps-3">
      {open && <AgentFlowDetails entries={entries} />}
    </div>
  </div>;
}

export function CompletedJobFlow({ messageId }: { messageId: string }) {
  const entries = use(BotExchangesContext).completedFlows?.get(messageId);
  return entries ? <AgentFlow entries={entries} /> : null;
}
