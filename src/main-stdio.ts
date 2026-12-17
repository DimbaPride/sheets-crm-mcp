#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createRuntime, createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const rt = await createRuntime(config);
  await createServer(rt).connect(new StdioServerTransport());
  // stdout is the protocol channel: log to stderr only.
  console.error(`sheets-crm-mcp (stdio) ready; store=${config.store}${config.readOnly ? ", READ_ONLY" : ""}`);
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
