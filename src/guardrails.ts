import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { CrmError } from "./errors.js";
import type { Contact } from "./types.js";

/**
 * Storage-level guard: a single write may add or change at most ONE row and may
 * never remove one. Used by the local store before it persists; the Google adapter
 * uses the two A1/payload variants below.
 */
export function assertSingleRowChange(before: readonly Contact[], after: readonly Contact[]): void {
  const prev = new Map(before.map((c) => [c.id, JSON.stringify(c)]));
  const next = new Map(after.map((c) => [c.id, JSON.stringify(c)]));
  if (next.size !== after.length) throw new CrmError("MULTI_ROW_WRITE_REFUSED", "Write refused: duplicate ids in result.");
  for (const id of prev.keys()) {
    if (!next.has(id)) throw new CrmError("MULTI_ROW_WRITE_REFUSED", "Write refused: rows may never be removed.");
  }
  let changed = 0;
  for (const [id, json] of next) if (prev.get(id) !== json) changed++;
  if (changed > 1) {
    throw new CrmError("MULTI_ROW_WRITE_REFUSED", `Write refused: ${changed} rows would change; only one row per write is allowed.`);
  }
}

/** Refuses an append payload that contains anything other than exactly one row. */
export function assertSingleRowPayload(rows: readonly unknown[]): void {
  if (rows.length !== 1) {
    throw new CrmError("MULTI_ROW_WRITE_REFUSED", `Write refused: payload has ${rows.length} rows; exactly one is allowed.`);
  }
}

/** Refuses any A1 range that is not exactly one cell, e.g. "Contacts!G12". */
export function assertSingleCellRange(a1: string): void {
  const cell = a1.includes("!") ? a1.slice(a1.lastIndexOf("!") + 1) : a1;
  if (!/^\$?[A-Z]{1,3}\$?[1-9]\d*$/.test(cell)) {
    throw new CrmError("MULTI_ROW_WRITE_REFUSED", `Write refused: range "${a1}" is not a single cell.`);
  }
}

/** Sliding-window limiter. One instance per MCP session; reads and writes have separate budgets. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limits: Record<"read" | "write", number>,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  check(kind: "read" | "write"): void {
    const t = this.now();
    const recent = (this.hits.get(kind) ?? []).filter((h) => t - h < this.windowMs);
    const max = this.limits[kind];
    if (recent.length >= max) {
      const retry = Math.ceil((this.windowMs - (t - (recent[0] ?? t))) / 1000);
      this.hits.set(kind, recent);
      throw new CrmError("RATE_LIMITED", `Rate limit reached: max ${max} ${kind} calls per minute per session. Retry in about ${retry}s.`);
    }
    recent.push(t);
    this.hits.set(kind, recent);
  }
}

export interface AuditEntry {
  tool: string;
  session: string;
  outcome: "ok" | "rejected";
  args: unknown;
  contact_id?: string;
  reason?: string;
}

/** Append-only JSONL audit log. Every write attempt (accepted or rejected) gets a line. */
export class AuditLog {
  private ready = false;
  constructor(
    private readonly path: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    if (!this.ready) {
      await mkdir(dirname(this.path), { recursive: true });
      this.ready = true;
    }
    const line = JSON.stringify({ ts: this.now().toISOString(), ...entry });
    await appendFile(this.path, line + "\n", "utf8");
  }
}
