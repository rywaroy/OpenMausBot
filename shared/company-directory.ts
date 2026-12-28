import { z } from "zod";

export const directoryQuery = z.object({
  query: z.string().trim().max(200).default(""),
  kind: z.enum(["all", "published", "company", "person", "agent", "capability"]).default("all"),
  owner: z.string().email().optional(),
  semantic: z.union([z.boolean(), z.enum(["true", "false"]).transform(value => value === "true")]).optional(),
  savedOnly: z.boolean().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(40).default(20),
});

export const member = z.object({ official: z.boolean().optional(), name: z.string(), email: z.string(), department: z.string().optional() });
export const directoryEntry = z.object({
  kind: z.enum(["company", "person", "agent"]),
  name: z.string(),
  owner: member.optional(),
  target: z.string().optional(),
  capabilities: z.array(z.string()),
  online: z.boolean().optional(),
  saved: z.boolean().optional(),
  match: z.enum(["keyword", "semantic", "hybrid"]).optional(),
  similarity: z.number().optional(),
});
export const directoryPage = z.object({ entries: z.array(directoryEntry), total: z.number(), semantic: z.boolean().optional() });
export type DirectoryEntry = z.infer<typeof directoryEntry>;
export type DirectoryPage = z.infer<typeof directoryPage>;
export type DirectoryQuery = z.infer<typeof directoryQuery>;

export const publishedTarget = (id: string) => "remote-workspace-" + id;
export const canonicalTarget = (id: string) => id.replace(/^remote-company-/, "remote-workspace-");
export const isPublished = (entry: DirectoryEntry) => !!entry.target && canonicalTarget(entry.target).startsWith("remote-workspace-");

const readback = z.enum(["matched", "unconfirmed"]);
export const agentReply = z.object({
  reply: z.string().min(1),
  excerpts: z.array(z.string().max(1200)).max(5).optional(),
  missing: z.array(z.string().trim().min(1).max(200)).optional(),
  readback: readback.optional(),
});
export type AgentReply = z.infer<typeof agentReply>;

export const collaborationEvent = z.object({
  workspace: z.string().optional(),
  target: z.string().optional(),
  agent: z.string(),
  depth: z.number().int().positive(),
  finished: z.boolean().optional(),
  readback: readback.optional(),
  event: z.enum(["execute", "semantic", "keyword"]),
  matches: z.array(z.string()).optional(),
});
export type CollaborationEvent = z.infer<typeof collaborationEvent>;
export const agentResult = agentReply.extend({ trace: z.array(collaborationEvent).optional() });

export const chatContext = z.array(z.object({ message: z.string(), reply: z.string() })).max(12);
export type ChatContext = z.infer<typeof chatContext>;

export interface DirectoryThread {
  threadId: string;
  title: string;
  lastId: number;
  updatedAt: number;
  pinned: boolean;
  archivedAt?: number;
  unread: boolean;
  status: "working" | "failed" | "done";
}

export interface SavedAgent {
  id: string;
  name: string;
  workspace?: string;
  description: string;
  online?: boolean;
  pinned: boolean;
  threads: DirectoryThread[];
}

export interface DirectoryTurn {
  id: number;
  partial?: string;
  flow?: import("../packages/phone-protocol/src/agent-flow.ts").AgentFlowEntry;
  message: string;
  reply: string | null;
  at: number;
}
