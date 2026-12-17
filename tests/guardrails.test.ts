import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AuditLog, assertSingleCellRange, assertSingleRowChange, assertSingleRowPayload, RateLimiter } from "../src/guardrails.js";
import { LocalJsonStore } from "../src/store/localJson.js";
import type { Contact } from "../src/types.js";
import { SEED, tempDir } from "./helpers.js";

const mk = (id: string, extra: Partial<Contact> = {}): Contact => ({
  id, name: id, email: `${id}@example.com`, company: "", phone: "", tags: [], notes: "", created_at: "2026-01-01T00:00:00.000Z", ...extra,
});

describe("single-row write guard", () => {
  const base = [mk("C1"), mk("C2"), mk("C3")];
  it("allows one added row", () => expect(() => assertSingleRowChange(base, [...base, mk("C4")])).not.toThrow());
  it("allows one modified row", () => expect(() => assertSingleRowChange(base, [base[0]!, mk("C2", { notes: "x" }), base[2]!])).not.toThrow());
  it("refuses two added rows", () => expect(() => assertSingleRowChange(base, [...base, mk("C4"), mk("C5")])).toThrow(/only one row/));
  it("refuses two modified rows", () =>
    expect(() => assertSingleRowChange(base, [mk("C1", { notes: "a" }), mk("C2", { notes: "b" }), base[2]!])).toThrow(/2 rows/));
  it("refuses an add plus a modify", () =>
    expect(() => assertSingleRowChange(base, [mk("C1", { notes: "a" }), base[1]!, base[2]!, mk("C4")])).toThrow());
  it("refuses removing any row", () => expect(() => assertSingleRowChange(base, [base[0]!, base[1]!])).toThrow(/never be removed/));
  it("refuses duplicate ids", () => expect(() => assertSingleRowChange(base, [...base, mk("C3")])).toThrow());
  it("payload guard: exactly one row", () => {
    expect(() => assertSingleRowPayload([["a"]])).not.toThrow();
    expect(() => assertSingleRowPayload([])).toThrow();
    expect(() => assertSingleRowPayload([["a"], ["b"]])).toThrow();
  });
  it("range guard: single cell only", () => {
    expect(() => assertSingleCellRange("'Contacts'!G12")).not.toThrow();
    for (const bad of ["Contacts!G2:G9", "Contacts!A:Z", "Contacts!2:2", "Contacts!G0", "Contacts"]) {
      expect(() => assertSingleCellRange(bad), bad).toThrow();
    }
  });
});

describe("LocalJsonStore enforces the guard at the storage layer", () => {
  it("exposes no delete or bulk-write method", () => {
    const methods = Object.getOwnPropertyNames(LocalJsonStore.prototype).filter((m) => m !== "constructor");
    expect(methods.sort()).toEqual(["append", "list", "read", "commit", "updateNotes"].sort());
    expect(methods.some((m) => /delete|remove|bulk|clear|replace/i.test(m))).toBe(false);
  });

  it("refuses to persist a multi-row change and leaves the file untouched", async () => {
    const dir = tempDir();
    const file = join(dir, "c.json");
    copyFileSync(SEED, file);
    const store = new LocalJsonStore(file);
    const before = readFileSync(file, "utf8");
    const all = await store.list();
    const commit = (store as unknown as { commit(b: Contact[], a: Contact[]): Promise<void> }).commit.bind(store);
    await expect(commit(all, all.map((c) => ({ ...c, notes: "bulk!" })))).rejects.toMatchObject({ code: "MULTI_ROW_WRITE_REFUSED" });
    await expect(commit(all, all.slice(1))).rejects.toMatchObject({ code: "MULTI_ROW_WRITE_REFUSED" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("rate limiter", () => {
  it("blocks after the budget, separately for reads and writes, and recovers after the window", () => {
    let t = 0;
    const rl = new RateLimiter({ read: 3, write: 2 }, 60_000, () => t);
    rl.check("write"); rl.check("write");
    expect(() => rl.check("write")).toThrow(/Rate limit/);
    rl.check("read"); rl.check("read"); rl.check("read");
    expect(() => rl.check("read")).toThrow(/Rate limit/);
    t = 61_000;
    expect(() => rl.check("write")).not.toThrow();
  });
});

describe("audit log", () => {
  it("appends one JSON line per record with timestamp and args", async () => {
    const file = join(tempDir(), "nested", "audit.jsonl");
    const log = new AuditLog(file, () => new Date("2026-02-02T02:02:02.000Z"));
    await log.record({ tool: "add_contact", session: "s1", outcome: "ok", args: { name: "A" }, contact_id: "C1" });
    await log.record({ tool: "add_contact", session: "s1", outcome: "rejected", args: { name: "B" }, reason: "DUPLICATE: x" });
    const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ ts: "2026-02-02T02:02:02.000Z", tool: "add_contact", outcome: "ok", args: { name: "A" }, contact_id: "C1" });
    expect(lines[1]).toMatchObject({ outcome: "rejected", reason: "DUPLICATE: x" });
  });
});
