import { describe, expect, it } from "vitest";
import { columnLetter, GoogleSheetsStore, type SheetsValuesApi } from "../src/store/googleSheets.js";
import { CrmService } from "../src/service.js";

/**
 * NOTE: these tests use an in-memory FAKE of the Sheets values API to verify the adapter's request
 * shapes and header mapping. They do NOT talk to Google and are not evidence of a live-sheet test.
 */
function fakeApi(initial: string[][]) {
  const grid = initial.map((r) => [...r]);
  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const api: SheetsValuesApi = {
    async get(p) { calls.push({ op: "get", params: p }); return { data: { values: grid.map((r) => [...r]) } }; },
    async append(p) { calls.push({ op: "append", params: p }); grid.push(...p.requestBody.values); return {}; },
    async update(p) {
      calls.push({ op: "update", params: p });
      const m = /!([A-Z]+)(\d+)$/.exec(p.range)!;
      const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const row = Number(m[2]) - 1;
      grid[row]![col] = p.requestBody.values[0]![0]!;
      return {};
    },
  };
  return { api, grid, calls };
}

// Deliberately shuffled columns plus an extra one, to prove header mapping.
const HEAD = ["Email", "ID", "Name", "Owner", "notes", "Tags", "company", "phone", "created_at"];
const ROW1 = ["a@example.com", "C0001", "Alpha", "sam", "old note", "x, y", "Acme", "", "2026-01-01T00:00:00.000Z"];

describe("GoogleSheetsStore (against a fake Sheets API)", () => {
  it("maps rows by header name regardless of column order", async () => {
    const { api } = fakeApi([HEAD, ROW1]);
    const [c] = await new GoogleSheetsStore(api, "SID", "Contacts").list();
    expect(c).toMatchObject({ id: "C0001", name: "Alpha", email: "a@example.com", company: "Acme", tags: ["x", "y"], notes: "old note" });
  });

  it("append sends exactly one row in header order, RAW, INSERT_ROWS, with a quoted tab name", async () => {
    const { api, calls, grid } = fakeApi([HEAD, ROW1]);
    const store = new GoogleSheetsStore(api, "SID", "My 'CRM'");
    await store.append({ id: "C0002", name: "Beta", email: "b@example.com", company: "B Co", phone: "+1", tags: ["t1", "t2"], notes: "=IMPORTXML(1)", created_at: "2026-02-02T00:00:00.000Z" });
    const call = calls.find((c) => c.op === "append")!;
    expect(call.params).toMatchObject({ spreadsheetId: "SID", range: "'My ''CRM'''!A:ZZ", valueInputOption: "RAW", insertDataOption: "INSERT_ROWS" });
    expect((call.params.requestBody as { values: string[][] }).values).toHaveLength(1);
    expect(grid[2]).toEqual(["b@example.com", "C0002", "Beta", "", "=IMPORTXML(1)", "t1, t2", "B Co", "+1", "2026-02-02T00:00:00.000Z"]);
  });

  it("updateNotes writes exactly one cell, in the right row and column, and leaves other cells", async () => {
    const row2 = ["b@example.com", "C0002", "Beta", "kim", "", "", "", "", ""];
    const { api, calls, grid } = fakeApi([HEAD, ROW1, row2]);
    const u = await new GoogleSheetsStore(api, "SID", "Contacts").updateNotes("C0002", "hello");
    expect(u?.notes).toBe("hello");
    const upd = calls.filter((c) => c.op === "update");
    expect(upd).toHaveLength(1);
    expect(upd[0]!.params.range).toBe("'Contacts'!E3");
    expect(grid[2]![4]).toBe("hello");
    expect(grid[1]).toEqual(ROW1);
  });

  it("returns null for unknown ids without writing", async () => {
    const { api, calls } = fakeApi([HEAD, ROW1]);
    expect(await new GoogleSheetsStore(api, "SID", "Contacts").updateNotes("C9", "x")).toBeNull();
    expect(calls.some((c) => c.op === "update")).toBe(false);
  });

  it("fails clearly on a sheet without required headers", async () => {
    const { api } = fakeApi([["foo", "bar"]]);
    await expect(new GoogleSheetsStore(api, "SID", "Contacts").list()).rejects.toMatchObject({ code: "STORAGE" });
  });

  it("works through the service (duplicate rejection on sheet data)", async () => {
    const { api } = fakeApi([HEAD, ROW1]);
    const svc = new CrmService(new GoogleSheetsStore(api, "SID", "Contacts"));
    await expect(svc.add({ name: "Dup", email: "A@example.com" })).rejects.toMatchObject({ code: "DUPLICATE" });
    expect((await svc.add({ name: "Ok", email: "ok@example.com" })).id).toBe("C0002");
  });

  it("columnLetter", () => {
    expect([0, 25, 26, 27, 701].map(columnLetter)).toEqual(["A", "Z", "AA", "AB", "ZZ"]);
  });
});
