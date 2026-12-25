import { z } from "zod";

export const directoryQuery = z.object({
  query: z.string().trim().max(200).default(""),
  kind: z.enum(["all", "company", "person", "agent", "capability"]).default("all"),
  owner: z.string().email().optional(),
  semantic: z.boolean().optional(),
  savedOnly: z.boolean().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(40).default(20),
});

const member = z.object({ name: z.string(), email: z.string(), department: z.string().optional() });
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

const companyEvent = z.object({
  agent: z.string(),
  depth: z.number().int().positive(),
  event: z.enum(["execute", "semantic", "keyword"]),
  matches: z.array(z.string()).optional(),
});
export type CompanyEvent = z.infer<typeof companyEvent>;
export const companyResult = z.object({ reply: z.string().min(1), trace: z.array(companyEvent).optional() });
