import { z } from "zod";

const time = z.number().int().min(0).max(8640000000000000);
export const appointment = z.object({
  start: time, minutes: z.number().int().min(5).max(1440), place: z.string().trim().max(160),
}).strict();
export type Appointment = z.infer<typeof appointment>;
export type CalendarEntry = Appointment & { id: string; title: string };
export function overlaps(a: Appointment, b: Appointment) {
  return a.start < b.start + b.minutes * 60000 && b.start < a.start + a.minutes * 60000;
}
