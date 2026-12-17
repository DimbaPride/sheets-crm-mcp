import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ContactIdSchema, NewContactSchema, SearchSchema, UpdateNotesSchema } from "../types.js";
import { runTool, type ToolContext } from "./helpers.js";

const ContactOut = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  company: z.string(),
  phone: z.string(),
  tags: z.array(z.string()),
  notes: z.string(),
  created_at: z.string(),
});

export const READ_TOOLS = ["search_contacts", "get_contact"] as const;
export const WRITE_TOOLS = ["add_contact", "update_contact_notes"] as const;

export function registerTools(server: McpServer, ctx: ToolContext, opts: { readOnly: boolean; enabledTools?: string[] | undefined }): string[] {
  const names: string[] = [];
  const on = (n: string) => !opts.enabledTools || opts.enabledTools.includes(n);

  if (on("search_contacts")) {
  server.registerTool(
    "search_contacts",
    {
      title: "Search contacts",
      description:
        "Search the CRM sheet. Case-insensitive; every word in `query` must match the name, email, company or tags. " +
        "Optional filters narrow by company, tag or email domain. Returns at most `limit` contacts (default 10, max 50) " +
        "plus the total number of matches so you can tell if results were truncated. Read-only.",
      inputSchema: SearchSchema.shape,
      outputSchema: {
        total_matches: z.number(),
        returned: z.number(),
        truncated: z.boolean(),
        contacts: z.array(ContactOut),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => runTool(ctx, "search_contacts", "read", args, async () => ({ data: { ...(await ctx.service.search(args)) } })),
  );
  names.push("search_contacts");
  }

  if (on("get_contact")) {
  server.registerTool(
    "get_contact",
    {
      title: "Get contact",
      description: "Fetch one contact by its id (e.g. 'C0007'). Use search_contacts first if you only know a name or email. Read-only.",
      inputSchema: { id: ContactIdSchema.describe("Contact id, e.g. 'C0007'.") },
      outputSchema: { contact: ContactOut },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) => runTool(ctx, "get_contact", "read", args, async () => ({ data: { contact: await ctx.service.get(args.id) } })),
  );
  names.push("get_contact");
  }

  if (opts.readOnly) return names;

  if (on("add_contact")) {
  server.registerTool(
    "add_contact",
    {
      title: "Add contact",
      description:
        "Append ONE new contact row to the sheet. The email must be valid and not already present (case-insensitive); " +
        "duplicates are rejected, not merged. The server assigns the id and created_at. Field lengths are capped " +
        "(name 120, company 120, phone 40, up to 10 tags of 40, notes 2000). Every call is written to the audit log. " +
        "There is no tool to delete or bulk-edit contacts.",
      inputSchema: NewContactSchema.shape,
      outputSchema: { contact: ContactOut },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      runTool(ctx, "add_contact", "write", args, async () => {
        const contact = await ctx.service.add(args);
        return { data: { contact }, contactId: contact.id };
      }),
  );
  names.push("add_contact");
  }

  if (on("update_contact_notes")) {
  server.registerTool(
    "update_contact_notes",
    {
      title: "Update contact notes",
      description:
        "Change the notes field of ONE existing contact (by id). Default mode appends the text on a new line; " +
        "mode 'replace' overwrites. No other field can be changed. Notes are capped at 2000 characters. Audited.",
      inputSchema: UpdateNotesSchema.shape,
      outputSchema: { contact: ContactOut },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      runTool(ctx, "update_contact_notes", "write", args, async () => {
        const contact = await ctx.service.updateNotes(args);
        return { data: { contact }, contactId: contact.id };
      }),
  );
  names.push("update_contact_notes");
  }

  return names;
}
