import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { loadConfig, type Config } from "../src/config.js";
import { createRuntime, type Runtime } from "../src/server.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "crm-mcp-"));
  dirs.push(d);
  return d;
}

export const SEED = "data/seed-contacts.json";

/** A runtime on a throwaway copy of the seed data. */
export async function testRuntime(env: Record<string, string> = {}): Promise<{ rt: Runtime; dir: string; config: Config }> {
  const dir = tempDir();
  copyFileSync(SEED, join(dir, "contacts.json"));
  const config = loadConfig({
    STORE: "json",
    DATA_FILE: join(dir, "contacts.json"),
    AUDIT_LOG_PATH: join(dir, "audit.jsonl"),
    MCP_AUTH_TOKEN: "test-token",
    ...env,
  });
  return { rt: await createRuntime(config), dir, config };
}
