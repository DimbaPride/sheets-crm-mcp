import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { testRuntime } from "./helpers.js";

async function connect(env: Record<string, string> = {}) {
  const ctx = await testRuntime(env);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createServer(ctx.rt, "test-session").connect(st);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(ct);
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; structuredContent?: any; content: { text: string }[] }>;
  const audit = () => {
    try { return readFileSync(join(ctx.dir, "audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
    catch { return []; }
  };
  return { ...ctx, client, call, audit };
}

describe("MCP end to end (in-memory transport)", () => {
  it("lists the four tools with annotations and no delete tool", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["add_contact", "get_contact", "search_contacts", "update_contact_notes"]);
    expect(tools.some((t) => /delete|remove|clear/i.test(t.name))).toBe(false);
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    expect(by.search_contacts).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(by.get_contact).toMatchObject({ readOnlyHint: true });
    expect(by.add_contact).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    for (const t of tools) expect(t.description?.length).toBeGreaterThan(40);
  });

  it("search -> add -> get -> update notes -> search again", async () => {
    const { call, audit } = await connect();
    const s = await call("search_contacts", { query: "northgate", limit: 5 });
    expect(s.structuredContent.total_matches).toBe(2);

    const added = await call("add_contact", { name: "Zed Example", email: "zed@example.com", company: "Northgate Energy", tags: ["lead"] });
    expect(added.isError).toBeFalsy();
    const id = added.structuredContent.contact.id as string;
    expect(id).toBe("C0026");

    expect((await call("get_contact", { id })).structuredContent.contact.email).toBe("zed@example.com");
    const upd = await call("update_contact_notes", { id, notes: "Intro call booked." });
    expect(upd.structuredContent.contact.notes).toBe("Intro call booked.");
    expect((await call("search_contacts", { company: "northgate" })).structuredContent.total_matches).toBe(3);

    const log = audit();
    expect(log.map((l) => [l.tool, l.outcome])).toEqual([["add_contact", "ok"], ["update_contact_notes", "ok"]]);
    expect(log[0]).toMatchObject({ session: "test-session", contact_id: id, args: { email: "zed@example.com" } });
    expect(typeof log[0].ts).toBe("string");
  });

  it("returns tool errors for duplicates, bad input and unknown ids; rejected writes are audited", async () => {
    const { call, audit } = await connect();
    const dup = await call("add_contact", { name: "Dup", email: "ada.fontaine@example.com" });
    expect(dup.isError).toBe(true);
    expect(dup.content[0]!.text).toMatch(/^DUPLICATE/);
    expect((await call("add_contact", { name: "Bad", email: "nope" })).isError).toBe(true);
    expect((await call("get_contact", { id: "C9999" })).content[0]!.text).toMatch(/^NOT_FOUND/);
    expect((await call("update_contact_notes", { id: "C9999", notes: "x" })).isError).toBe(true);
    expect(audit().filter((l) => l.outcome === "rejected")).toHaveLength(2); // dup + unknown id (bad email is rejected by schema before the handler)
  });

  it("enforces the per-session write rate limit", async () => {
    const { call } = await connect({ RATE_LIMIT_WRITES_PER_MIN: "2" });
    expect((await call("add_contact", { name: "A", email: "a1@example.com" })).isError).toBeFalsy();
    expect((await call("add_contact", { name: "B", email: "b1@example.com" })).isError).toBeFalsy();
    const third = await call("add_contact", { name: "C", email: "c1@example.com" });
    expect(third.isError).toBe(true);
    expect(third.content[0]!.text).toMatch(/^RATE_LIMITED/);
    expect((await call("search_contacts", { query: "c1@example.com" })).structuredContent.total_matches).toBe(0);
  });

  it("READ_ONLY hides the write tools and cannot be bypassed by calling them", async () => {
    const { client, call, rt } = await connect({ READ_ONLY: "true" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_contact", "search_contacts"]);
    expect((await call("search_contacts", { query: "fontaine" })).structuredContent.total_matches).toBe(1);
    const attempt = await call("add_contact", { name: "Sneaky", email: "sneaky@example.com" }).catch((e: Error) => e);
    expect(attempt instanceof Error || (attempt as { isError?: boolean }).isError).toBeTruthy();
    expect((await rt.service.search({ query: "sneaky" })).total_matches).toBe(0);
  });
});
