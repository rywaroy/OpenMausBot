import { z } from "zod";

const id = z.string().min(1).max(320);
const time = z.number().int().min(0).max(8640000000000000);
const title = z.string().trim().min(1).max(120);
const message = z.string().trim().min(1).max(2000);
export const appointment = z.object({
  start: time, minutes: z.number().int().min(5).max(1440), place: z.string().trim().max(160),
}).strict();
const existing = { id, revision: z.number().int().positive() };
export const invitation = z.object({
  kind: z.literal("invite"), to: id, title, slots: z.array(appointment).min(1).max(4),
}).strict();
export const planAction = z.discriminatedUnion("kind", [
  invitation,
  z.object({ kind: z.literal("message"), to: id, text: message }).strict(),
  z.object({ kind: z.literal("reply"), ...existing, text: message }).strict(),
  z.object({ kind: z.literal("offer"), ...existing, slot: appointment }).strict(),
  z.object({ kind: z.literal("confirm"), ...existing }).strict(),
  z.object({ kind: z.literal("decline"), ...existing }).strict(),
  z.object({ kind: z.literal("cancel"), ...existing }).strict(),
]);

export type PlanAction = z.infer<typeof planAction>;
export type Appointment = z.infer<typeof appointment>;
export type Contact = { id: string; name: string };
export type CalendarEntry = Appointment & { id: string; title: string };
export interface Plan {
  id: string;
  from: string;
  to: string;
  title: string;
  state: "chat" | "invited" | "proposed" | "confirmed" | "declined" | "cancelled";
  next?: string;
  slots: Appointment[];
  booked?: Appointment;
  history: { by: string; at: number; kind: PlanAction["kind"]; text?: string; slot?: Appointment }[];
}
export interface Plans {
  self: Contact;
  people: Contact[];
  items: Plan[];
}
export interface Agenda extends Plans {
  privateEntries: CalendarEntry[];
  draft?: { title: string; to: string; slot: Appointment };
  remote: boolean;
  company: boolean;
}

export function overlaps(a: Appointment, b: Appointment) {
  return a.start < b.start + b.minutes * 60000 && b.start < a.start + a.minutes * 60000;
}
