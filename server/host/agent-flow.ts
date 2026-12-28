import type { AgentFlowEntry, AgentFlowEvent } from "../../packages/phone-protocol/src/agent-flow.ts";
import type { DirectoryEntry } from "../../shared/company-directory.ts";
import type { HandoffView } from "../coordinator.ts";
import type { Store } from "../store.ts";

type Turn = { threadId: string; generation: string; roomHandoffId?: string };

export function createAgentFlow(
  store: Pick<Store, "messagesFor" | "patchMessage">,
  owners: ReadonlyMap<string, { messageId?: string; generations: Set<string> }>,
  node: (id: string) => HandoffView | undefined,
) {
  function update(turn: Turn | HandoffView, id: string | undefined, change: (entry?: AgentFlowEntry) => AgentFlowEntry | undefined) {
    const rootId = "rootId" in turn ? turn.rootId : turn.roomHandoffId ? node(turn.roomHandoffId)?.rootId : turn.generation;
    if (!rootId) return;
    const threadId = node(rootId)?.threadId ?? turn.threadId;
    const owner = owners.get(threadId);
    if (!owner?.messageId || !owner.generations.has(rootId)) return;
    const message = store.messagesFor(threadId).findLast(row => row.id === owner.messageId);
    if (!message) return;
    const previous = message.agentFlow ?? [];
    const index = id ? previous.findIndex(entry => entry.id === id) : -1;
    const next = change(previous[index]);
    if (!next) return;
    const flow = previous.slice();
    if (index === -1) flow.push(next);
    else flow[index] = next;
    store.patchMessage(threadId, message.id, { agentFlow: flow });
  }

  return {
    search(turn: Turn, agent: string, entries: DirectoryEntry[]) {
      const event = entries.some(entry => entry.similarity !== undefined) ? "semantic" : "keyword";
      const matches = [...new Set(entries.map(entry => entry.name))];
      update(turn, undefined, () => ({ trace: [{ event, agent, depth: 1, matches }] }));
    },
    call(turn: Turn, id: string, caller: string, agent: string, status: NonNullable<AgentFlowEntry["status"]>, workspace?: string) {
      update(turn, id, () => ({ id, caller, status, trace: [{ event: "execute", depth: 1, agent, workspace }] }));
    },
    progress(child: HandoffView, trace: AgentFlowEvent[]) {
      update(child, child.id, entry => entry && { ...entry, trace });
    },
    finish(child: HandoffView) {
      if (!child.parentId || child.groupId) return;
      const status = child.status === "completed" ? "done" : child.outcome === "stopped" ? "stopped" : "failed";
      update(child, child.id, entry => entry && { ...entry, status });
    },
  };
}
