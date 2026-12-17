import { CrmError } from "./errors.js";
import { searchContacts, type SearchResult } from "./search.js";
import type { ContactStore } from "./store/types.js";
import {
  LIMITS,
  NewContactSchema,
  UpdateNotesSchema,
  SearchSchema,
  ContactIdSchema,
  type Contact,
  type NewContactInput,
  type SearchInput,
  type UpdateNotesInput,
} from "./types.js";

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const msg = r.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
  throw new CrmError("VALIDATION", msg);
}

/** Business logic on top of a store: validation, duplicate rejection, id/timestamp assignment, serialised writes. */
export class CrmService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: ContactStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Writes run one at a time so id assignment and duplicate checks cannot race. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async search(input: unknown): Promise<SearchResult> {
    const q: SearchInput = parse(SearchSchema, input);
    return searchContacts(await this.store.list(), q);
  }

  async get(id: unknown): Promise<Contact> {
    const cid = parse(ContactIdSchema, id);
    const found = (await this.store.list()).find((c) => c.id.toLowerCase() === cid.toLowerCase());
    if (!found) throw new CrmError("NOT_FOUND", `No contact with id "${cid}".`);
    return found;
  }

  async add(input: unknown): Promise<Contact> {
    const data: NewContactInput = parse(NewContactSchema, input);
    return this.serial(async () => {
      const all = await this.store.list();
      const email = data.email.toLowerCase();
      const dup = all.find((c) => c.email.toLowerCase() === email);
      if (dup) throw new CrmError("DUPLICATE", `A contact with email ${email} already exists (id ${dup.id}). Use update_contact_notes to add information to it.`);
      const contact: Contact = {
        id: nextId(all),
        name: data.name,
        email,
        company: data.company ?? "",
        phone: data.phone ?? "",
        tags: [...new Set((data.tags ?? []).map((t) => t.toLowerCase()))],
        notes: data.notes ?? "",
        created_at: this.now().toISOString(),
      };
      await this.store.append(contact);
      return contact;
    });
  }

  async updateNotes(input: unknown): Promise<Contact> {
    const data: UpdateNotesInput = parse(UpdateNotesSchema, input);
    return this.serial(async () => {
      const all = await this.store.list();
      const current = all.find((c) => c.id.toLowerCase() === data.id.toLowerCase());
      if (!current) throw new CrmError("NOT_FOUND", `No contact with id "${data.id}".`);
      const next = data.mode === "replace" || !current.notes ? data.notes : `${current.notes}\n${data.notes}`;
      if (next.length > LIMITS.notes) {
        throw new CrmError("VALIDATION", `Resulting notes would be ${next.length} characters; the limit is ${LIMITS.notes}.`);
      }
      const updated = await this.store.updateNotes(current.id, next);
      if (!updated) throw new CrmError("NOT_FOUND", `No contact with id "${data.id}".`);
      return updated;
    });
  }
}

export function nextId(all: readonly Contact[]): string {
  let max = 0;
  for (const c of all) {
    const m = /^C(\d+)$/.exec(c.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "C" + String(max + 1).padStart(4, "0");
}
