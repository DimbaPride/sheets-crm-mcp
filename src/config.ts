import { z } from "zod";
import { COLUMNS, type Column } from "./types.js";

export const ALL_TOOLS = ["search_contacts", "get_contact", "add_contact", "update_contact_notes"] as const;

/** "name=Full Name, email=E-mail" -> { name: "full name", email: "e-mail" } (logical column -> header text, lowercase). */
export function parseColumnMap(raw: string | undefined): Partial<Record<Column, string>> {
  const out: Partial<Record<Column, string>> = {};
  for (const part of (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    const key = part.slice(0, eq).trim().toLowerCase();
    const header = part.slice(eq + 1).trim().toLowerCase();
    if (eq < 1 || !header || !(COLUMNS as readonly string[]).includes(key)) {
      throw new Error(`Invalid COLUMN_MAP entry "${part}": use logical=Header pairs; logical is one of ${COLUMNS.join(", ")}.`);
    }
    out[key as Column] = header;
  }
  const used = Object.values(out);
  if (new Set(used).size !== used.length) throw new Error("Invalid COLUMN_MAP: two columns map to the same header.");
  return out;
}

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const EnvSchema = z.object({
  STORE: z.enum(["json", "sheets"]).default("json"),
  DATA_FILE: z.string().default("./data/contacts.json"),
  SEED_FILE: z.string().default("./data/seed-contacts.json"),
  GOOGLE_SERVICE_ACCOUNT_JSON: z.string().optional(),
  SHEET_ID: z.string().optional(),
  SHEET_TAB: z.string().default("Contacts"),
  HEADER_ROW: z.coerce.number().int().min(1).default(1),
  COLUMN_MAP: z.string().optional(),
  READ_ONLY: bool,
  ENABLED_TOOLS: z.string().optional(),
  AUDIT_LOG_PATH: z.string().default("./logs/audit.jsonl"),
  RATE_LIMIT_WRITES_PER_MIN: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_READS_PER_MIN: z.coerce.number().int().min(1).default(60),
  MCP_AUTH_TOKEN: z.string().optional(),
  PUBLIC_URL: z.string().optional(),
  OAUTH_OWNER_PASSPHRASE: z.string().optional(),
  OAUTH_SIGNING_SECRET: z.string().optional(),
  OAUTH_ACCESS_TTL_SECONDS: z.coerce.number().int().min(30).default(3600),
  OAUTH_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).default(30),
  OAUTH_EXTRA_REDIRECT_URIS: z.string().optional(),
  OAUTH_ALLOW_LOOPBACK: z.enum(["true", "false", "1", "0", ""]).default("true").transform((v) => v !== "false" && v !== "0"),
  TRUST_PROXY: bool,
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
});

export interface Config {
  store: "json" | "sheets";
  dataFile: string;
  seedFile: string;
  google:
    | { serviceAccountJson: string; sheetId: string; sheetTab: string; headerRow: number; columnMap: Partial<Record<Column, string>> }
    | undefined;
  readOnly: boolean;
  /** undefined = every tool the mode allows; otherwise only these. */
  enabledTools: string[] | undefined;
  auditLogPath: string;
  rateLimits: { write: number; read: number };
  http: { authToken: string | undefined; host: string; port: number; trustProxy: boolean; oauth: OAuthConfig | undefined };
}

export interface OAuthConfig {
  /** Origin the server is reached at, e.g. https://crm-mcp.onrender.com (no path). */
  publicUrl: URL;
  /** Canonical MCP resource URL: publicUrl + /mcp. */
  resourceUrl: URL;
  ownerPassphrase: string;
  signingSecret: string;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  allowedRedirectUris: string[];
  allowLoopback: boolean;
}

/** The redirect URIs claude.ai uses today; Anthropic says the host may move to claude.com, so both are allowed. */
export const CLAUDE_REDIRECT_URIS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error("Invalid configuration: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const e = parsed.data;
  let google: Config["google"];
  if (e.STORE === "sheets") {
    if (!e.GOOGLE_SERVICE_ACCOUNT_JSON || !e.SHEET_ID) {
      throw new Error("STORE=sheets requires GOOGLE_SERVICE_ACCOUNT_JSON and SHEET_ID (SHEET_TAB optional, default 'Contacts').");
    }
    google = {
      serviceAccountJson: e.GOOGLE_SERVICE_ACCOUNT_JSON,
      sheetId: e.SHEET_ID,
      sheetTab: e.SHEET_TAB,
      headerRow: e.HEADER_ROW,
      columnMap: parseColumnMap(e.COLUMN_MAP),
    };
  }

  let enabledTools: string[] | undefined;
  if (e.ENABLED_TOOLS?.trim()) {
    enabledTools = [...new Set(e.ENABLED_TOOLS.split(",").map((t) => t.trim()).filter(Boolean))];
    const unknown = enabledTools.filter((t) => !(ALL_TOOLS as readonly string[]).includes(t));
    if (unknown.length) throw new Error(`ENABLED_TOOLS has unknown tool(s): ${unknown.join(", ")}. Valid: ${ALL_TOOLS.join(", ")}.`);
  }

  if (enabledTools && e.READ_ONLY && !enabledTools.some((t) => t === "search_contacts" || t === "get_contact")) {
    throw new Error("READ_ONLY=true removes write tools, and ENABLED_TOOLS lists only write tools: no tool would be left.");
  }

  let oauth: OAuthConfig | undefined;
  const oauthVars = [e.PUBLIC_URL, e.OAUTH_OWNER_PASSPHRASE, e.OAUTH_SIGNING_SECRET].filter(Boolean).length;
  if (oauthVars > 0) {
    if (oauthVars < 3) throw new Error("OAuth mode needs all of PUBLIC_URL, OAUTH_OWNER_PASSPHRASE and OAUTH_SIGNING_SECRET.");
    let publicUrl: URL;
    try {
      publicUrl = new URL(e.PUBLIC_URL!);
    } catch {
      throw new Error("PUBLIC_URL must be an absolute URL such as https://crm-mcp.onrender.com");
    }
    if (publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) throw new Error("PUBLIC_URL must be an origin only (no path, query or fragment).");
    if (e.OAUTH_OWNER_PASSPHRASE!.length < 12) throw new Error("OAUTH_OWNER_PASSPHRASE must be at least 12 characters.");
    if (e.OAUTH_SIGNING_SECRET!.length < 32) throw new Error("OAUTH_SIGNING_SECRET must be at least 32 characters (e.g. openssl rand -hex 32).");
    const extra = (e.OAUTH_EXTRA_REDIRECT_URIS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
    oauth = {
      publicUrl: new URL(publicUrl.origin),
      resourceUrl: new URL("/mcp", publicUrl.origin),
      ownerPassphrase: e.OAUTH_OWNER_PASSPHRASE!,
      signingSecret: e.OAUTH_SIGNING_SECRET!,
      accessTtlSeconds: e.OAUTH_ACCESS_TTL_SECONDS,
      refreshTtlSeconds: e.OAUTH_REFRESH_TTL_DAYS * 86400,
      allowedRedirectUris: [...CLAUDE_REDIRECT_URIS, ...extra],
      allowLoopback: e.OAUTH_ALLOW_LOOPBACK,
    };
  }
  return {
    store: e.STORE,
    dataFile: e.DATA_FILE,
    seedFile: e.SEED_FILE,
    google,
    readOnly: e.READ_ONLY,
    enabledTools,
    auditLogPath: e.AUDIT_LOG_PATH,
    rateLimits: { write: e.RATE_LIMIT_WRITES_PER_MIN, read: e.RATE_LIMIT_READS_PER_MIN },
    http: { authToken: e.MCP_AUTH_TOKEN || undefined, host: e.HOST, port: e.PORT, trustProxy: e.TRUST_PROXY, oauth },
  };
}
