import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { parseColumnMap } from "../src/config.js";
import { testRuntime } from "./helpers.js";

async function connect(env: Record<string, string>): Promise<Client> {
  const { rt } = await testRuntime(env);
  const server = createServer(rt);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function toolNames(env: Record<string, string>): Promise<string[]> {
  const client = await connect(env);
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  await client.close();
  return names;
}

describe("ENABLED_TOOLS allowlist", () => {
  it("exposes all four tools by default", async () => {
    expect(await toolNames({})).toEqual(["add_contact", "get_contact", "search_contacts", "update_contact_notes"]);
  });

  it("exposes only the listed tools (search + add: the reduced client scope)", async () => {
    expect(await toolNames({ ENABLED_TOOLS: "search_contacts,add_contact" })).toEqual(["add_contact", "search_contacts"]);
    expect(await toolNames({ ENABLED_TOOLS: " search_contacts , search_contacts " })).toEqual(["search_contacts"]);
  });

  it("a hidden tool cannot be called", async () => {
    const client = await connect({ ENABLED_TOOLS: "search_contacts" });
    const res = (await client
      .callTool({ name: "add_contact", arguments: { name: "X", email: "x@example.com" } })
      .catch((e: Error) => ({ isError: true, message: e.message }))) as { isError?: boolean };
    expect(res.isError).toBe(true);
    await client.close();
  });

  it("READ_ONLY still wins over the allowlist", async () => {
    expect(await toolNames({ ENABLED_TOOLS: "search_contacts,add_contact", READ_ONLY: "true" })).toEqual(["search_contacts"]);
  });

  it("rejects unknown tool names (typos fail loudly) and a config that leaves no tool", async () => {
    await expect(testRuntime({ ENABLED_TOOLS: "search_contacts,delete_contact" })).rejects.toThrow(/unknown tool.*delete_contact/);
    await expect(testRuntime({ ENABLED_TOOLS: "add_contact", READ_ONLY: "true" })).rejects.toThrow(/no tool would be left/);
  });
});

describe("COLUMN_MAP parsing", () => {
  it("parses logical=Header pairs case-insensitively", () => {
    expect(parseColumnMap("name=Full Name, email=E-mail")).toEqual({ name: "full name", email: "e-mail" });
    expect(parseColumnMap(undefined)).toEqual({});
  });
  it("rejects unknown columns, empty headers and duplicate targets", () => {
    expect(() => parseColumnMap("nope=X")).toThrow(/Invalid COLUMN_MAP/);
    expect(() => parseColumnMap("name=")).toThrow(/Invalid COLUMN_MAP/);
    expect(() => parseColumnMap("name=A,email=a")).toThrow(/same header/);
  });
});
