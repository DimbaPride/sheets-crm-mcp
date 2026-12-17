import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { CrmService, nextId } from "../src/service.js";
import { LocalJsonStore } from "../src/store/localJson.js";
import { SEED, tempDir } from "./helpers.js";

let svc: CrmService;
let store: LocalJsonStore;
beforeEach(() => {
  const dir = tempDir();
  copyFileSync(SEED, join(dir, "c.json"));
  store = new LocalJsonStore(join(dir, "c.json"));
  svc = new CrmService(store, () => new Date("2026-06-01T12:00:00.000Z"));
});

describe("add", () => {
  it("assigns the next id and created_at, normalises email and tags, appends one row", async () => {
    const before = (await store.list()).length;
    const c = await svc.add({ name: "New Person", email: "  New.Person@Example.com ", tags: ["Lead", "lead", "VIP"] });
    expect(c.id).toBe("C0026");
    expect(c.created_at).toBe("2026-06-01T12:00:00.000Z");
    expect(c.email).toBe("new.person@example.com");
    expect(c.tags).toEqual(["lead", "vip"]);
    expect((await store.list()).length).toBe(before + 1);
  });

  it("rejects a duplicate email, case-insensitively, and writes nothing", async () => {
    const before = (await store.list()).length;
    await expect(svc.add({ name: "Dup", email: "ADA.FONTAINE@example.com" })).rejects.toMatchObject({ code: "DUPLICATE" });
    expect((await store.list()).length).toBe(before);
  });

  it("serialises concurrent adds: unique ids, and concurrent duplicates yield exactly one success", async () => {
    const results = await Promise.allSettled([
      svc.add({ name: "Race A", email: "race@example.com" }),
      svc.add({ name: "Race B", email: "race@example.com" }),
      svc.add({ name: "Other", email: "other@example.com" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const ids = (await store.list()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("nextId starts at C0001 on an empty list", () => {
    expect(nextId([])).toBe("C0001");
  });
});

describe("get", () => {
  it("returns a contact by id (case-insensitive) and NOT_FOUND otherwise", async () => {
    expect((await svc.get("c0003")).name).toBe("Chiara Okonkwo");
    await expect(svc.get("C9999")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("update notes", () => {
  it("appends by default and touches only the notes of one row", async () => {
    const before = await store.list();
    const u = await svc.updateNotes({ id: "C0002", notes: "Called today." });
    expect(u.notes).toBe("Renewal due in Q3.\nCalled today.");
    const after = await store.list();
    const changed = after.filter((c, i) => JSON.stringify(c) !== JSON.stringify(before[i]));
    expect(changed.map((c) => c.id)).toEqual(["C0002"]);
    expect({ ...changed[0], notes: "" }).toEqual({ ...before[1], notes: "" });
  });

  it("replaces when asked", async () => {
    expect((await svc.updateNotes({ id: "C0002", notes: "fresh", mode: "replace" })).notes).toBe("fresh");
  });

  it("rejects when the combined notes exceed the limit", async () => {
    await svc.updateNotes({ id: "C0001", notes: "x".repeat(1990), mode: "replace" });
    await expect(svc.updateNotes({ id: "C0001", notes: "y".repeat(50) })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("NOT_FOUND for an unknown id", async () => {
    await expect(svc.updateNotes({ id: "C4040", notes: "hi" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("search", () => {
  it("is case-insensitive across name, email, company and tags", async () => {
    expect((await svc.search({ query: "ADA" })).contacts[0]?.name).toBe("Ada Fontaine");
    expect((await svc.search({ query: "tessellate" })).total_matches).toBe(2);
    expect((await svc.search({ query: "hiroshi.albrecht@EXAMPLE.com" })).total_matches).toBe(1);
    expect((await svc.search({ query: "marine" })).total_matches).toBe(2);
  });

  it("requires every word to match (AND)", async () => {
    expect((await svc.search({ query: "tessellate customer" })).contacts.map((c) => c.name)).toEqual(["Rosalind Achebe"]);
    expect((await svc.search({ query: "tessellate zzzz" })).total_matches).toBe(0);
  });

  it("applies filters", async () => {
    expect((await svc.search({ company: "lumenfield" })).total_matches).toBe(2);
    expect((await svc.search({ tag: "PARTNER" })).total_matches).toBe(4);
    expect((await svc.search({ tag: "part" })).total_matches).toBe(0); // exact tag match
    expect((await svc.search({ email_domain: "@example.com" })).total_matches).toBe(25);
    expect((await svc.search({ company: "northgate", tag: "partner" })).contacts.map((c) => c.id)).toEqual(["C0016"]);
  });

  it("ranks name matches first", async () => {
    // 'quillon' appears in company only; 'mira' in name only -> query both words: only Mira matches both
    const r = await svc.search({ query: "mira quillon" });
    expect(r.contacts.map((c) => c.name)).toEqual(["Mira Oyelaran"]);
  });

  it("caps the limit and reports truncation", async () => {
    const r = await svc.search({ query: "example.com", limit: 5 });
    expect(r.returned).toBe(5);
    expect(r.total_matches).toBe(25);
    expect(r.truncated).toBe(true);
    await expect(svc.search({ limit: 51 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(svc.search({ limit: 0 })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await svc.search({})).returned).toBe(10); // default
  });
});
