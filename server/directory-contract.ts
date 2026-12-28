import { createHash } from "node:crypto";
import { z } from "zod";

export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const capabilities = z.array(z.string().trim().min(1).max(100)).min(1).max(12);

export class ServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
