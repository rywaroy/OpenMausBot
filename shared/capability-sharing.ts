import { z } from "zod";

export const callerAttribute = z.enum(["email", "name", "employeeId", "department"]);
export const callerParams = z.array(z.object({ field: z.string().min(1), attribute: callerAttribute }));
export type CallerParams = z.infer<typeof callerParams>;
export type IdentityField = {
  field: string;
  description?: string;
  role?: "caller" | "subject";
  attribute?: z.infer<typeof callerAttribute>;
};

export const toolRef = z.object({
  server: z.string().min(1), tool: z.string().min(1), callerField: z.string().min(1).optional(), callerParams: callerParams.optional(),
}).strict();

export const publication = z.object({
  id: z.string().min(1), name: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(500),
  audience: z.enum(["people", "department", "company"]),
  readers: z.array(z.string().email()), departments: z.array(z.string()),
  approval: z.boolean(), direct: z.boolean(), tools: z.array(toolRef),
}).strict();
export type Publication = z.infer<typeof publication>;
export type ToolRef = z.infer<typeof toolRef>;
export type ToolSource = ToolRef & { description: string; readOnly: boolean; fields: string[] };
export type CapabilitySource = {
  id: string; name: string; description: string; skill?: string; mcp?: ToolRef; suggested: ToolRef[]; fields?: IdentityField[];
};
export type SharingCatalog = {
  people: { name: string; id: string; department?: string }[];
  tools: ToolSource[];
  sources: CapabilitySource[];
  published: Publication[];
  unavailable: string[];
  stale: string[];
};

export type PublicationSource = CapabilitySource & { revision: string; readOnly?: boolean };
export type AgentPublicationSettings = {
  enabled: boolean;
  capabilities: string[];
  lookup?: string;
  bindings: { id: string; revision: string; callerParams?: CallerParams }[];
};
