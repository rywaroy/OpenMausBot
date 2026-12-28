import { z } from "zod";

export const identityKey = "openmausbot.dev/identity";
export const callingAgent = z.object({ agentId: z.string().min(1).max(128), name: z.string().min(1).max(256) }).strict();
export type CallingAgent = z.infer<typeof callingAgent>;
const participant = callingAgent.extend({ workspaceId: z.string() });

export const callIdentity = z.object({
  user: z.object({ email: z.string(), name: z.string() }),
  caller: participant.partial({ agentId: true, name: true }),
  executor: participant,
  traceId: z.string().uuid(),
  depth: z.number().int().positive(),
});
export type CallIdentity = z.infer<typeof callIdentity>;
