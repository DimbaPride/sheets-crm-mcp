import type { Contact } from "../types.js";

/**
 * The only operations the rest of the system can perform on storage.
 * Deliberately narrow: no delete, no bulk write, no arbitrary update.
 */
export interface ContactStore {
  readonly kind: string;
  list(): Promise<Contact[]>;
  /** Append exactly one new row. */
  append(contact: Contact): Promise<void>;
  /** Overwrite the notes cell of exactly one row. Returns the updated contact, or null if the id does not exist. */
  updateNotes(id: string, notes: string): Promise<Contact | null>;
}
