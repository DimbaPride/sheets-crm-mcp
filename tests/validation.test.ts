import { describe, expect, it } from "vitest";
import { LIMITS, NewContactSchema, UpdateNotesSchema } from "../src/types.js";
import { CrmService } from "../src/service.js";
import { LocalJsonStore } from "../src/store/localJson.js";
import { tempDir } from "./helpers.js";
import { join } from "node:path";

const valid = { name: "Test Person", email: "test.person@example.com" };

describe("input validation", () => {
  it("accepts a minimal valid contact", () => {
    expect(NewContactSchema.safeParse(valid).success).toBe(true);
  });

  it.each(["not-an-email", "a@b", "two@@example.com", "spaces in@example.com", ""])("rejects invalid email %j", (email) => {
    expect(NewContactSchema.safeParse({ ...valid, email }).success).toBe(false);
  });

  it("rejects an empty name", () => {
    expect(NewContactSchema.safeParse({ ...valid, name: "   " }).success).toBe(false);
  });

  it.each([
    ["name", { name: "x".repeat(LIMITS.name + 1) }],
    ["company", { company: "x".repeat(LIMITS.company + 1) }],
    ["phone", { phone: "1".repeat(LIMITS.phone + 1) }],
    ["notes", { notes: "x".repeat(LIMITS.notes + 1) }],
    ["tag length", { tags: ["x".repeat(LIMITS.tag + 1)] }],
    ["tag count", { tags: Array.from({ length: LIMITS.tags + 1 }, (_, i) => `t${i}`) }],
    ["comma in tag", { tags: ["a,b"] }],
    ["control chars", { name: "bad\u0000name" }],
  ])("enforces max length / format: %s", (_label, patch) => {
    expect(NewContactSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it("allows exactly-at-limit values", () => {
    const r = NewContactSchema.safeParse({ ...valid, name: "x".repeat(LIMITS.name), notes: "n".repeat(LIMITS.notes) });
    expect(r.success).toBe(true);
  });

  it("allows newlines in notes but not in single-line fields", () => {
    expect(NewContactSchema.safeParse({ ...valid, notes: "a\nb" }).success).toBe(true);
    expect(NewContactSchema.safeParse({ ...valid, company: "a\nb" }).success).toBe(false);
  });

  it("rejects empty notes on update", () => {
    expect(UpdateNotesSchema.safeParse({ id: "C0001", notes: "" }).success).toBe(false);
  });

  it("surfaces validation problems as a VALIDATION error from the service", async () => {
    const svc = new CrmService(new LocalJsonStore(join(tempDir(), "c.json")));
    await expect(svc.add({ name: "x", email: "nope" })).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
