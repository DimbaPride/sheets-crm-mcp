import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp, listen, tokenMatches } from "../src/transports/http.js";
import { testRuntime } from "./helpers.js";

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.close(); await once(s, "close"); }
});

async function start(env: Record<string, string> = {}) {
  const { rt, dir } = await testRuntime(env);
  const srv = await listen(createHttpApp(rt), "127.0.0.1", 0);
  servers.push(srv);
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, dir };
}

const INIT = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};
const headers = (extra: Record<string, string> = {}) => ({ "content-type": "application/json", accept: "application/json, text/event-stream", ...extra });

describe("Streamable HTTP transport + bearer auth", () => {
  it("rejects requests without a token or with a wrong token (401), accepts the right one", async () => {
    const { url } = await start();
    const none = await fetch(`${url}/mcp`, { method: "POST", headers: headers(), body: JSON.stringify(INIT) });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/Bearer/);
    const wrong = await fetch(`${url}/mcp`, { method: "POST", headers: headers({ authorization: "Bearer nope" }), body: JSON.stringify(INIT) });
    expect(wrong.status).toBe(401);
    const basic = await fetch(`${url}/mcp`, { method: "POST", headers: headers({ authorization: "Basic test-token" }), body: JSON.stringify(INIT) });
    expect(basic.status).toBe(401);
    const good = await fetch(`${url}/mcp`, { method: "POST", headers: headers({ authorization: "Bearer test-token" }), body: JSON.stringify(INIT) });
    expect(good.status).toBe(200);
    expect(good.headers.get("mcp-session-id")).toBeTruthy();
    await good.body?.cancel();
  });

  it("also protects GET and DELETE, but leaves /health open", async () => {
    const { url } = await start();
    expect((await fetch(`${url}/mcp`)).status).toBe(401);
    expect((await fetch(`${url}/mcp`, { method: "DELETE" })).status).toBe(401);
    expect((await fetch(`${url}/health`)).status).toBe(200);
  });

  it("refuses to start without MCP_AUTH_TOKEN", async () => {
    const { rt } = await testRuntime({ MCP_AUTH_TOKEN: "" });
    expect(() => createHttpApp(rt)).toThrow(/MCP_AUTH_TOKEN/);
  });

  it("serves the same tools over HTTP through the SDK client (full round trip)", async () => {
    const { url } = await start();
    const client = new Client({ name: "http-test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: "Bearer test-token" } } }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["add_contact", "get_contact", "search_contacts", "update_contact_notes"]);
    const r = (await client.callTool({ name: "search_contacts", arguments: { query: "lumenfield" } })) as unknown as { structuredContent: { total_matches: number } };
    expect(r.structuredContent.total_matches).toBe(2);
    await client.close();
  });

  it("tokenMatches is exact", () => {
    expect(tokenMatches("Bearer abc", "abc")).toBe(true);
    expect(tokenMatches("bearer abc", "abc")).toBe(true);
    expect(tokenMatches("Bearer abcd", "abc")).toBe(false);
    expect(tokenMatches(undefined, "abc")).toBe(false);
    expect(tokenMatches("abc", "abc")).toBe(false);
  });
});

describe("stdio transport (spawns the real server process)", () => {
  it("answers initialize and tools/list", async () => {
    const { dir } = await testRuntime();
    const client = new Client({ name: "stdio-test", version: "0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", fileURLToPath(new URL("../src/main-stdio.ts", import.meta.url))],
      env: { ...(process.env as Record<string, string>), STORE: "json", DATA_FILE: `${dir}/contacts.json`, AUDIT_LOG_PATH: `${dir}/audit.jsonl`, READ_ONLY: "false" },
      stderr: "ignore",
    });
    await client.connect(transport);
    expect(client.getServerVersion()?.name).toBe("sheets-crm-mcp");
    expect((await client.listTools()).tools).toHaveLength(4);
    const r = (await client.callTool({ name: "get_contact", arguments: { id: "C0001" } })) as unknown as { structuredContent: { contact: { name: string } } };
    expect(r.structuredContent.contact.name).toBe("Ada Fontaine");
    await client.close();
  });
});
