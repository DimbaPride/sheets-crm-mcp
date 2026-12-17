import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import { AuditLog, RateLimiter } from "./guardrails.js";
import { CrmService } from "./service.js";
import { createStore } from "./store/index.js";
import { registerTools } from "./tools/index.js";

/** Process-wide shared state: one store, one write queue, one audit log. */
export interface Runtime {
  config: Config;
  service: CrmService;
  audit: AuditLog;
}

export async function createRuntime(config: Config): Promise<Runtime> {
  const store = await createStore(config);
  return { config, service: new CrmService(store), audit: new AuditLog(config.auditLogPath) };
}

/** One McpServer per client session, each with its own rate-limit budget. */
export function createServer(rt: Runtime, sessionId: string = randomUUID()): McpServer {
  const server = new McpServer(
    { name: "sheets-crm-mcp", version: "1.0.0" },
    {
      instructions:
        "A small CRM backed by a spreadsheet. Search before adding to avoid duplicates. " +
        "Writes are limited to adding one contact or editing one contact's notes; nothing can be deleted." +
        (rt.config.readOnly ? " This server is in READ-ONLY mode: write tools are unavailable." : ""),
    },
  );
  registerTools(
    server,
    {
      service: rt.service,
      audit: rt.audit,
      limiter: new RateLimiter({ read: rt.config.rateLimits.read, write: rt.config.rateLimits.write }),
      sessionId: () => sessionId,
    },
    { readOnly: rt.config.readOnly, enabledTools: rt.config.enabledTools },
  );
  return server;
}
