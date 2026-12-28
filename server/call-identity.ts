import type { CallerParams, IdentityField } from "../shared/capability-sharing.ts";
import { z } from "zod";

export const identityKey = "openmausbot.dev/identity";
export const callingAgent = z.object({ agentId: z.string().min(1).max(128), name: z.string().min(1).max(256) }).strict();
export type CallingAgent = z.infer<typeof callingAgent>;
const participant = callingAgent.extend({ workspaceId: z.string() });

export const callIdentity = z.object({
  user: z.object({ email: z.string(), name: z.string(), employeeId: z.string().optional(), department: z.string().optional() }),
  caller: participant.partial({ agentId: true, name: true }),
  executor: participant,
  traceId: z.string().uuid(),
  depth: z.number().int().positive(),
});
export type CallIdentity = z.infer<typeof callIdentity>;

type Schema = { properties?: Record<string, unknown>; required?: unknown; type?: string; description?: string };

export function identityFields(schema: Schema, prefix = ""): IdentityField[] {
  const fields: IdentityField[] = [];
  for (const [name, value] of Object.entries(schema.properties ?? {})) {
    if (!name || name.includes(".") || name === "__proto__" || !value) continue;
    const property = value as Schema;
    const field = prefix + name;
    if (property.type === "object") fields.push(...identityFields(property, field + "."));
    if (property.type === "string") fields.push({ field, description: typeof property.description === "string" ? property.description.slice(0, 200) : undefined });
  }
  return fields;
}

export function validMapping(schema: Schema, params: CallerParams) {
  const available = new Set(identityFields(schema).map(f => f.field));
  return params.every(p => available.delete(p.field));
}

export function taskSchema(schema: Schema, params?: CallerParams): Schema {
  if (!params?.length) return schema;
  const copy = structuredClone(schema);
  for (const { field } of params) {
    const path = field.split(".");
    const key = path.pop()!;
    const parent = path.reduce<Schema>((node, part) => node.properties![part] as Schema, copy);
    delete parent.properties![key];
    if (Array.isArray(parent.required)) parent.required = parent.required.filter(k => k !== key);
  }
  return copy;
}

export function bindCaller(args: Record<string, unknown>, params: CallerParams | undefined, user?: CallIdentity["user"]) {
  for (const { field, attribute } of params ?? []) {
    const value = user?.[attribute];
    if (!value || (attribute === "name" && value === user?.email)) throw new Error("Missing caller attribute: " + attribute);
    const path = field.split(".");
    const key = path.pop()!;
    let node = args;
    for (const part of path) {
      if (!Object.hasOwn(node, part)) node[part] = {};
      const child = node[part];
      if (!child || typeof child !== "object" || Array.isArray(child)) throw new Error("Expected object for " + part);
      node = child as Record<string, unknown>;
    }
    node[key] = value;
  }
}
