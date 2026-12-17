import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CrmError } from "../errors.js";
import { assertSingleRowChange } from "../guardrails.js";
import type { Contact } from "../types.js";
import type { ContactStore } from "./types.js";

/** File-based store used for the local demo and the test suite. */
export class LocalJsonStore implements ContactStore {
  readonly kind = "local-json";
  constructor(
    private readonly file: string,
    private readonly seedFile?: string,
  ) {}

  private async read(): Promise<Contact[]> {
    if (!existsSync(this.file)) {
      await mkdir(dirname(this.file), { recursive: true });
      if (this.seedFile && existsSync(this.seedFile)) await copyFile(this.seedFile, this.file);
      else await writeFile(this.file, "[]\n", "utf8");
    }
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Contact[];
    } catch (err) {
      throw new CrmError("STORAGE", `Could not read ${this.file}: ${(err as Error).message}`);
    }
  }

  private async commit(before: Contact[], after: Contact[]): Promise<void> {
    assertSingleRowChange(before, after);
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(after, null, 2) + "\n", "utf8");
    await rename(tmp, this.file);
  }

  list(): Promise<Contact[]> {
    return this.read();
  }

  async append(contact: Contact): Promise<void> {
    const before = await this.read();
    await this.commit(before, [...before, contact]);
  }

  async updateNotes(id: string, notes: string): Promise<Contact | null> {
    const before = await this.read();
    const idx = before.findIndex((c) => c.id === id);
    const current = before[idx];
    if (!current) return null;
    const updated: Contact = { ...current, notes };
    const after = before.map((c, i) => (i === idx ? updated : c));
    await this.commit(before, after);
    return updated;
  }
}
