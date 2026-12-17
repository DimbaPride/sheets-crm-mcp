import { CrmError } from "../errors.js";
import { assertSingleCellRange, assertSingleRowPayload } from "../guardrails.js";
import { COLUMNS, type Column, type Contact } from "../types.js";
import type { ContactStore } from "./types.js";

/** The slice of the Sheets v4 `spreadsheets.values` resource this adapter needs (also lets tests inject a fake). */
export interface SheetsValuesApi {
  get(p: { spreadsheetId: string; range: string }): Promise<{ data: { values?: unknown[][] | null } }>;
  append(p: {
    spreadsheetId: string;
    range: string;
    valueInputOption: "RAW";
    insertDataOption: "INSERT_ROWS";
    requestBody: { values: string[][] };
  }): Promise<unknown>;
  update(p: {
    spreadsheetId: string;
    range: string;
    valueInputOption: "RAW";
    requestBody: { values: string[][] };
  }): Promise<unknown>;
}

const REQUIRED: Column[] = ["id", "name", "email"];

export function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Google Sheets adapter. Row 1 must contain headers; columns are located by header name
 * (case-insensitive), so column order does not matter and extra columns are preserved untouched.
 * Writes use valueInputOption=RAW so a cell like "=IMPORTXML(...)" is stored as text, never evaluated.
 */
export class GoogleSheetsStore implements ContactStore {
  readonly kind = "google-sheets";
  private readonly tabRef: string;

  constructor(
    private readonly api: SheetsValuesApi,
    private readonly sheetId: string,
    tab: string,
  ) {
    this.tabRef = `'${tab.replace(/'/g, "''")}'`;
  }

  private async load(): Promise<{ headers: string[]; rows: string[][] }> {
    let values: unknown[][];
    try {
      const res = await this.api.get({ spreadsheetId: this.sheetId, range: `${this.tabRef}!A:ZZ` });
      values = res.data.values ?? [];
    } catch (err) {
      throw new CrmError("STORAGE", `Google Sheets read failed: ${(err as Error).message}`);
    }
    const [head, ...rest] = values;
    if (!head) throw new CrmError("STORAGE", "The sheet is empty: row 1 must contain headers (id, name, email, ...).");
    const headers = head.map((h) => String(h).trim().toLowerCase());
    const missing = REQUIRED.filter((c) => !headers.includes(c));
    if (missing.length) throw new CrmError("STORAGE", `Sheet header row is missing required column(s): ${missing.join(", ")}.`);
    return { headers, rows: rest.map((r) => r.map((v) => String(v ?? ""))) };
  }

  private toContact(headers: string[], row: string[]): Contact {
    const get = (c: Column) => {
      const i = headers.indexOf(c);
      return i === -1 ? "" : (row[i] ?? "");
    };
    return {
      id: get("id"),
      name: get("name"),
      email: get("email"),
      company: get("company"),
      phone: get("phone"),
      tags: get("tags")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      notes: get("notes"),
      created_at: get("created_at"),
    };
  }

  async list(): Promise<Contact[]> {
    const { headers, rows } = await this.load();
    return rows.filter((r) => r.some((v) => v !== "")).map((r) => this.toContact(headers, r));
  }

  async append(contact: Contact): Promise<void> {
    const { headers } = await this.load();
    const flat: Record<Column, string> = { ...contact, tags: contact.tags.join(", ") };
    const row = headers.map((h) => ((COLUMNS as readonly string[]).includes(h) ? flat[h as Column] : ""));
    const payload = [row];
    assertSingleRowPayload(payload);
    try {
      await this.api.append({
        spreadsheetId: this.sheetId,
        range: `${this.tabRef}!A:ZZ`,
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: payload },
      });
    } catch (err) {
      throw new CrmError("STORAGE", `Google Sheets append failed: ${(err as Error).message}`);
    }
  }

  async updateNotes(id: string, notes: string): Promise<Contact | null> {
    const { headers, rows } = await this.load();
    const idCol = headers.indexOf("id");
    const notesCol = headers.indexOf("notes");
    if (notesCol === -1) throw new CrmError("STORAGE", "Sheet has no 'notes' column, cannot update notes.");
    const idx = rows.findIndex((r) => (r[idCol] ?? "") === id);
    const row = rows[idx];
    if (!row) return null;
    const range = `${this.tabRef}!${columnLetter(notesCol)}${idx + 2}`; // +1 header, +1 one-based
    assertSingleCellRange(range);
    try {
      await this.api.update({ spreadsheetId: this.sheetId, range, valueInputOption: "RAW", requestBody: { values: [[notes]] } });
    } catch (err) {
      throw new CrmError("STORAGE", `Google Sheets update failed: ${(err as Error).message}`);
    }
    return { ...this.toContact(headers, row), notes };
  }
}

/** Builds a real Sheets v4 client from a service-account key file. Imported lazily so the demo needs no credentials. */
export async function createSheetsApi(serviceAccountJsonPath: string): Promise<SheetsValuesApi> {
  const { google } = await import("googleapis");
  const auth = new google.auth.GoogleAuth({
    keyFile: serviceAccountJsonPath,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth }).spreadsheets.values as unknown as SheetsValuesApi;
}
