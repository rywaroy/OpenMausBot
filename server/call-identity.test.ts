import type { CallerParams } from "../shared/capability-sharing.ts";
import { expect, it } from "vitest";
import { bindCaller, taskSchema, validMapping } from "./call-identity.ts";

it("binds profile fields inside objects and leaves the actual query subject to the task", () => {
  const schema = { properties: {
    user: { type: "object", required: ["name", "id", "department", "subject"], properties: {
      name: { type: "string" }, id: { type: "string" }, department: { type: "string" }, subject: { type: "string" },
    } },
  } };
  const params: CallerParams = [
    { field: "user.name", attribute: "name" }, { field: "user.id", attribute: "employeeId" },
    { field: "user.department", attribute: "department" },
  ];
  expect(validMapping(schema, params)).toBe(true);
  expect(taskSchema(schema, params)).toEqual({ properties: {
    user: { type: "object", required: ["subject"], properties: { subject: { type: "string" } } },
  } });
  const args = { user: { id: "other", subject: "Lee" } };
  const user = { email: "ada@example.test", name: "Ada", department: "Sales" };
  expect(() => bindCaller(args, params, user)).toThrow("employeeId");
  bindCaller(args, params, { ...user, employeeId: "A42" });
  expect(args.user).toEqual({ name: "Ada", id: "A42", department: "Sales", subject: "Lee" });
});
