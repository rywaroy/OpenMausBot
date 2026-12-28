/** Each trace starts at depth one. Searches belong to the agent at that depth. */
export interface AgentFlowEvent {
  event: "execute" | "semantic" | "keyword";
  agent: string;
  workspace?: string;
  depth: number;
  matches?: string[];
  finished?: boolean;
}

/** A directory search or a hand-off and the calls made within it. */
export interface AgentFlowEntry {
  id?: string;
  caller?: string;
  trace: AgentFlowEvent[];
  status?: "working" | "done" | "failed" | "stopped" | "pending";
}

export interface AgentFlowField {
  agentFlow?: AgentFlowEntry[];
}

type ChatTurn = { target: string; threadId: string; id: number };

export type DirectoryChatFrame = {
  kind: "directory.chat";
  viewer?: string;
  flow?: ChatTurn & { entry: AgentFlowEntry };
  update?: ChatTurn & { offset: number; delta: string };
};
