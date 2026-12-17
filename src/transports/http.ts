import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import type { Server } from "node:http";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { createServer, type Runtime } from "../server.js";
import { OwnerOAuthProvider } from "../oauth/provider.js";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time bearer token comparison (hashing first makes lengths equal). */
export function tokenMatches(header: string | undefined, expected: string): boolean {
  const m = /^Bearer (.+)$/i.exec(header ?? "");
  return !!m && timingSafeEqual(digest(m[1] ?? ""), digest(expected));
}

export function createHttpApp(rt: Runtime, opts: { now?: () => number } = {}): Express {
  const token = rt.config.http.authToken;
  const oauthCfg = rt.config.http.oauth;
  if (!token && !oauthCfg) {
    throw new Error("The HTTP transport needs auth: set MCP_AUTH_TOKEN (static bearer token) and/or PUBLIC_URL + OAUTH_OWNER_PASSPHRASE + OAUTH_SIGNING_SECRET (OAuth for claude.ai).");
  }

  const app = express();
  app.disable("x-powered-by");
  if (rt.config.http.trustProxy) app.set("trust proxy", 1);
  app.get("/health", (_req, res) => void res.json({ status: "ok" }));

  const provider = oauthCfg ? new OwnerOAuthProvider(oauthCfg, opts.now) : undefined;
  if (oauthCfg && provider) {
    app.use(
      mcpAuthRouter({
        provider,
        issuerUrl: oauthCfg.publicUrl,
        resourceServerUrl: oauthCfg.resourceUrl,
        resourceName: "Sheets CRM MCP",
        clientRegistrationOptions: { rateLimit: { windowMs: 60 * 60 * 1000, limit: 60 } },
      }),
    );
    app.post("/oauth/consent", express.urlencoded({ extended: false, limit: "16kb" }), provider.handleConsent);
  }
  const metadataUrl = oauthCfg ? getOAuthProtectedResourceMetadataUrl(oauthCfg.resourceUrl) : undefined;

  const requireToken = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.header("authorization");
    let ok = !!token && tokenMatches(header, token);
    let presented = !!header;
    if (!ok && provider && header) {
      const m = /^Bearer (.+)$/i.exec(header);
      if (m) {
        try {
          const info = await provider.verifyAccessToken(m[1]!);
          ok = !info.expiresAt || info.expiresAt > (opts.now ? opts.now() : Date.now() / 1000);
        } catch {
          ok = false;
        }
      }
    }
    if (!ok) {
      let challenge = 'Bearer realm="sheets-crm-mcp"';
      if (presented) challenge += ', error="invalid_token"';
      if (metadataUrl) challenge += `, resource_metadata="${metadataUrl}"`;
      res.status(401).set("WWW-Authenticate", challenge).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized: missing, invalid or expired bearer token." },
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
