import { z } from "zod";

export const directoryQuery = z.object({
  query: z.string().trim().max(200).default(""),
  kind: z.enum(["all", "company", "person", "agent", "capability"]).default("all"),
  owner: z.string().email().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(40).default(20),
});

const member = z.object({ name: z.string(), email: z.string(), department: z.string().optional() });
const entry = z.object({
  kind: z.enum(["company", "person", "agent"]),
  name: z.string(),
  owner: member.optional(),
  target: z.string().optional(),
  capabilities: z.array(z.string()),
});
export const directoryPage = z.object({ entries: z.array(entry), total: z.number() });
export type DirectoryEntry = z.infer<typeof entry>;
export type DirectoryPage = z.infer<typeof directoryPage>;
export type DirectoryQuery = z.infer<typeof directoryQuery>;
