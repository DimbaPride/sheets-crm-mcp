/**
 * Runs a scripted session against the REAL built stdio server (local JSON store, throwaway copy of the seed data)
 * and prints every request/response. Used to capture the outputs quoted in README.md and DEMO.md.
 * Usage: npm run build && npm run demo
 */
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "crm-demo-"));
copyFileSync("data/seed-contacts.json", join(dir, "contacts.json"));
const client = new Client({ name: "demo", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ["dist/main-stdio.js"],
    env: { ...(process.env as Record<string, string>), STORE: "json", DATA_FILE: join(dir, "contacts.json"), AUDIT_LOG_PATH: join(dir, "audit.jsonl") },
    stderr: "ignore",
  }),
);

async function call(name: string, args: Record<string, unknown>) {
  console.log(`\n>>> ${name} ${JSON.stringify(args)}`);
  const r = (await client.callTool({ name, arguments: args })) as unknown as { isError?: boolean; content: { text: string }[] };
  console.log(`${r.isError ? "[isError] " : ""}${r.content[0]?.text}`);
}

const tools = (await client.listTools()).tools;
console.log("tools:", tools.map((t) => t.name).join(", "));
await call("search_contacts", { query: "northgate" });
await call("search_contacts", { tag: "partner", limit: 2 });
await call("get_contact", { id: "C0008" });
await call("add_contact", { name: "Priya Nandakumar", email: "priya.nandakumar@example.com", company: "Northgate Energy", tags: ["lead", "energy"], notes: "Asked for a quote after the demo call." });
await call("add_contact", { name: "Priya N.", email: "PRIYA.NANDAKUMAR@example.com" });
await call("add_contact", { name: "Broken", email: "not-an-email" });
await call("update_contact_notes", { id: "C0026", notes: "Quote sent; follow up Friday." });
await call("get_contact", { id: "C0026" });
await call("get_contact", { id: "C9999" });
console.log("\n--- audit log (audit.jsonl) ---");
console.log(readFileSync(join(dir, "audit.jsonl"), "utf8").trim());
await client.close();
