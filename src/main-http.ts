#!/usr/bin/env node
import type { AddressInfo } from "node:net";
import { loadConfig } from "./config.js";
import { createRuntime } from "./server.js";
import { createHttpApp, listen } from "./transports/http.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const rt = await createRuntime(config);
  const srv = await listen(createHttpApp(rt), config.http.host, config.http.port);
  const { port } = srv.address() as AddressInfo;
  console.error(`sheets-crm-mcp (streamable HTTP) listening on http://${config.http.host}:${port}/mcp; store=${config.store}${config.readOnly ? ", READ_ONLY" : ""}`);
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
