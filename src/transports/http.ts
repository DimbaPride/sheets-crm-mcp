import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import type { Server } from "node:http";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createServer, type Runtime } from "../server.js";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time bearer token comparison (hashing first makes lengths equal). */
export function tokenMatches(header: string | undefined, expected: string): boolean {
  const m = /^Bearer (.+)$/i.exec(header ?? "");
  return !!m && timingSafeEqual(digest(m[1] ?? ""), digest(expected));
}

export function createHttpApp(rt: Runtime): Express {
  const token = rt.config.http.authToken;
  if (!token) throw new Error("MCP_AUTH_TOKEN is required to run the HTTP transport.");

  const app = express();
  app.disable("x-powered-by");
  app.get("/health", (_req, res) => void res.json({ status: "ok" }));

  const requireToken = (req: Request, res: Response, next: NextFunction) => {
    if (!tokenMatches(req.header("authorization"), token)) {
      res.status(401).set("WWW-Authenticate", 'Bearer realm="sheets-crm-mcp"').json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized: missing or invalid bearer token." },
        id: null,
      });
      return;
    }
    next();
  };

  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();

  app.post("/mcp", requireToken, express.json({ limit: "100kb" }), async (req, res) => {
    const sid = req.header("mcp-session-id");
    const existing = sid ? sessions.get(sid) : undefined;
    try {
      if (existing) {
        await existing.transport.handleRequest(req, res, req.body);
      } else if (!sid && isInitializeRequest(req.body)) {
        const server = createServer(rt);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => void sessions.set(id, { transport, server }),
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
        };
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } else {
        res.status(400).json({ jsonrpc: "2.0", error: { code: -32000, message: "Bad Request: no valid session." }, id: null });
      }
    } catch (err) {
      console.error("[http error]", err);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  });

  const sessionRequest = async (req: Request, res: Response) => {
    const sid = req.header("mcp-session-id");
    const s = sid ? sessions.get(sid) : undefined;
    if (!s) {
      res.status(400).send("Invalid or missing session id");
      return;
    }
    await s.transport.handleRequest(req, res);
  };
  app.get("/mcp", requireToken, sessionRequest);
  app.delete("/mcp", requireToken, sessionRequest);

  return app;
}

export function listen(app: Express, host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const srv = app.listen(port, host, () => resolve(srv));
    srv.on("error", reject);
  });
}
