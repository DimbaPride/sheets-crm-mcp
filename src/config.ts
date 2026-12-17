import { z } from "zod";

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
  READ_ONLY: bool,
  AUDIT_LOG_PATH: z.string().default("./logs/audit.jsonl"),
  RATE_LIMIT_WRITES_PER_MIN: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_READS_PER_MIN: z.coerce.number().int().min(1).default(60),
  MCP_AUTH_TOKEN: z.string().optional(),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
});

export interface Config {
  store: "json" | "sheets";
  dataFile: string;
  seedFile: string;
  google: { serviceAccountJson: string; sheetId: string; sheetTab: string } | undefined;
  readOnly: boolean;
  auditLogPath: string;
  rateLimits: { write: number; read: number };
  http: { authToken: string | undefined; host: string; port: number };
}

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
    google = { serviceAccountJson: e.GOOGLE_SERVICE_ACCOUNT_JSON, sheetId: e.SHEET_ID, sheetTab: e.SHEET_TAB };
  }
  return {
    store: e.STORE,
    dataFile: e.DATA_FILE,
    seedFile: e.SEED_FILE,
    google,
    readOnly: e.READ_ONLY,
    auditLogPath: e.AUDIT_LOG_PATH,
    rateLimits: { write: e.RATE_LIMIT_WRITES_PER_MIN, read: e.RATE_LIMIT_READS_PER_MIN },
    http: { authToken: e.MCP_AUTH_TOKEN || undefined, host: e.HOST, port: e.PORT },
  };
}
