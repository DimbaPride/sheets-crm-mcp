import type { AuditLog, RateLimiter } from "../guardrails.js";
import { CrmError } from "../errors.js";
import type { CrmService } from "../service.js";

export interface ToolContext {
  service: CrmService;
  audit: AuditLog;
  limiter: RateLimiter;
  sessionId: () => string;
}

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export const ok = (data: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
});

export const fail = (code: string, message: string): ToolResult => ({
  content: [{ type: "text", text: `${code}: ${message}` }],
  isError: true,
});

/** Rate-limits, executes, converts domain errors into tool errors, and (for writes) audits every attempt. */
export async function runTool(
  ctx: ToolContext,
  tool: string,
  kind: "read" | "write",
  args: unknown,
  fn: () => Promise<{ data: Record<string, unknown>; contactId?: string }>,
): Promise<ToolResult> {
  const audit = (outcome: "ok" | "rejected", extra: { contact_id?: string; reason?: string }) =>
    kind === "write" ? ctx.audit.record({ tool, session: ctx.sessionId(), outcome, args, ...extra }) : Promise.resolve();
  try {
    ctx.limiter.check(kind);
    const { data, contactId } = await fn();
    await audit("ok", contactId ? { contact_id: contactId } : {});
    return ok(data);
  } catch (err) {
    if (err instanceof CrmError) {
      await audit("rejected", { reason: `${err.code}: ${err.message}` }).catch(() => undefined);
      return fail(err.code, err.message);
    }
    await audit("rejected", { reason: "INTERNAL" }).catch(() => undefined);
    // Do not leak internals (paths, stack traces, API payloads) to the model.
    console.error("[tool error]", tool, err);
    return fail("INTERNAL", "Unexpected server error. Check the server logs.");
  }
}
