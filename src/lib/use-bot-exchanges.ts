// Keeps the open conversation's bot exchanges current: one read, then held reads while work goes on.
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canonicalTarget, type DirectoryPage } from "../../shared/company-directory";
import type { AgentFlowEntry } from "../../packages/phone-protocol/src/agent-flow";
import { personWrote } from "../../shared/person-wait";
import { api } from "@/state/api";
import type { Message } from "@/state/store";
import { exchangeEnded, exchangesOf, missingPublishedName, type BotExchangeEntry, type JobRead } from "./bot-exchanges";
import { t } from "./i18n";

/** The server holds a read at most this long (`JOB_WAIT_MAX_MS`). */
const HOLD_MS = 25_000;
const RETRY_MS = [2_000, 5_000, 15_000];

export interface BotExchanges {
  completedFlows?: ReadonlyMap<string, AgentFlowEntry[]>;
  exchanges: BotExchangeEntry[];
  /** Stops one hand-off (`POST /api/threads/:threadId/job/:assignmentId/stop`); an `ApiError` carries a refusal. */
  stop(id: string): Promise<void>;
}

export const BotExchangesContext = createContext<BotExchanges>({ exchanges: [], stop: async () => {} });

function usePublishedNames(botId: string, job: JobRead | null) {
  const targets = useMemo(() => {
    const ids = job?.nodes.filter(missingPublishedName).map(node => canonicalTarget(node.botId));
    return [...new Set(ids)].sort().join(",");
  }, [job]);
  const [found, setFound] = useState<{ botId: string; names: Map<string, string> }>();
  useEffect(() => {
    if (!targets) return;
    const control = new AbortController();
    const { signal } = control;
    const wanted = new Set(targets.split(","));
    const names = new Map<string, string>();
    const path = `/api/bots/${encodeURIComponent(botId)}/directory?kind=published&limit=40`;
    void (async () => {
      let offset = 0;
      while (!signal.aborted && wanted.size) {
        const page = await api<DirectoryPage>(`${path}&offset=${offset}`, { signal, background: true });
        if (signal.aborted || !page.entries.length) break;
        const previousSize = names.size;
        for (const entry of page.entries) {
          if (!entry.target || !entry.name.trim()) continue;
          const target = canonicalTarget(entry.target);
          if (wanted.delete(target)) names.set(target, entry.name.trim());
        }
        if (names.size > previousSize) setFound({ botId, names: new Map(names) });
        offset += page.entries.length;
        if (offset >= page.total) break;
      }
    })().catch(() => {});
    return () => control.abort();
  }, [botId, targets]);
  return found?.botId === botId ? found.names : undefined;
}

export function useBotExchanges(botId: string, threadId: string | undefined, messages: readonly Message[], working: boolean): BotExchanges {
  const { turns, since } = useMemo(() => {
    const turns = messages.filter(message => personWrote(message) && !message.id.startsWith("optimistic-"));
    const delegated = new Set(messages.filter(message => message.tool?.name.endsWith("coordinate_bots")).map(message => message.requestMessageId));
    const firstUntracked = turns.find(turn => !turn.agentFlow && delegated.has(turn.id));
    return { turns, since: (firstUntracked ?? turns.at(-1))?.at };
  }, [messages]);
  const key = threadId ? `${threadId}:${since ?? ""}` : "";
  const [read, setRead] = useState<{ key: string; job: JobRead } | null>(null);
  const latest = useRef(read);
  latest.current = read;
  const [asked, setAsked] = useState(0);
  const stop = useCallback(async (id: string) => {
    if (!threadId) return;
    try {
      await api(`/api/threads/${encodeURIComponent(threadId)}/job/${encodeURIComponent(id)}/stop`, { method: "POST" });
    } finally {
      setAsked((count) => count + 1);
    }
  }, [threadId]);

  useEffect(() => {
    if (!threadId) return;
    const abort = new AbortController();
    const base = `/api/threads/${encodeURIComponent(threadId)}/job${since === undefined ? "" : `?since=${since}`}`;
    const join = since === undefined ? "?" : "&";
    void (async () => {
      let failures = 0;
      for (let first = true; !abort.signal.aborted; first = false) {
        const known = latest.current?.key === key ? latest.current.job : null;
        const open = Boolean(known && exchangesOf(known, "").some((entry) => !exchangeEnded(entry.state)));
        const hold = !first && known !== null && (working || open);
        if (!first && !hold && failures === 0) return;
        const path = hold ? `${base}${join}wait=${HOLD_MS}&version=${encodeURIComponent(known!.version)}` : base;
        try {
          const job = await api<JobRead>(path, { signal: abort.signal, background: true, timeoutMs: HOLD_MS + 10_000 });
          if (abort.signal.aborted) return;
          failures = 0;
          if (Array.isArray(job?.nodes)) setRead({ key, job });
          latest.current = Array.isArray(job?.nodes) ? { key, job } : latest.current;
        } catch {
          if (abort.signal.aborted || failures >= RETRY_MS.length) return;
          await pause(RETRY_MS[failures++]!, abort.signal);
        }
      }
    })();
    return () => abort.abort();
  }, [key, working, asked]);

  const teammate = t("chat.botExchange.teammate");
  const job = read?.key === key ? read.job : null;
  const names = usePublishedNames(botId, job);
  const exchanges = useMemo(() => job ? exchangesOf(job, teammate, names) : [], [job, teammate, names]);
  return useMemo(() => {
    const completedFlows = new Map<string, AgentFlowEntry[]>();
    const nodes = new Map(job?.nodes.map(node => [node.id, node]));
    for (const { id, state, asker, helper } of exchanges) {
      if (!exchangeEnded(state)) continue;
      const root = nodes.get(nodes.get(id)!.rootId);
      if (!root || root.threadId !== threadId) continue;
      const request = turns.findLast(turn => turn.at <= root.createdAt);
      if (!request || request.agentFlow) continue;
      const entries = completedFlows.get(request.id) ?? [];
      entries.push({
        id, caller: asker.name, trace: [{ event: "execute", agent: helper.name, depth: 1 }],
        status: state === "answered" ? "done" : state === "stopped" ? "stopped" : "failed",
      });
      completedFlows.set(request.id, entries);
    }
    return { exchanges, stop, completedFlows };
  }, [exchanges, job, threadId, turns, stop]);
}

/** An exchange opened from an earlier request, which the read from the person's latest message no longer covers. The
 * server's job read takes every hand-off still open at `since`, so reading from its "Sent to" row finds it. */
export function useEarlierExchange(threadId: string | undefined, id: string | undefined, since: number | undefined, covered: boolean): BotExchangeEntry | undefined {
  const [found, setFound] = useState<{ id: string; entry: BotExchangeEntry } | null>(null);
  const teammate = t("chat.botExchange.teammate");
  useEffect(() => {
    if (!threadId || !id || since === undefined || covered) return;
    const abort = new AbortController();
    api<JobRead>(`/api/threads/${encodeURIComponent(threadId)}/job?since=${since}`, { signal: abort.signal, background: true }).then((job) => {
      const entry = Array.isArray(job?.nodes) ? exchangesOf(job, teammate).find((candidate) => candidate.id === id) : undefined;
      if (entry && !abort.signal.aborted) setFound({ id, entry });
    }, () => {});
    return () => abort.abort();
  }, [threadId, id, since, covered, teammate]);
  return found && found.id === id ? found.entry : undefined;
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const stop = () => { clearTimeout(timer); resolve(); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});
