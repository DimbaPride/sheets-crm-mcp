import { describe, expect, it } from "vitest";
import { GoogleSheetsStore, type SheetsValuesApi } from "../src/store/googleSheets.js";

/** In-memory FAKE of the Sheets values API that honours the start row of an `A<n>:ZZ` range. Not a live-Google test. */
function rangeFake(grid: string[][]) {
  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const api: SheetsValuesApi = {
    async get(p) {
      calls.push({ op: "get", params: p });
      const start = Number(/!A(\d+):ZZ$/.exec(p.range)![1]);
      return { data: { values: grid.slice(start - 1).map((r) => [...r]) } };
    },
    async append(p) { calls.push({ op: "append", params: p }); grid.push(...p.requestBody.values); return {}; },
    async update(p) {
      calls.push({ op: "update", params: p });
      const m = /!([A-Z]+)(\d+)$/.exec(p.range)!;
      const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      grid[Number(m[2]) - 1]![col] = p.requestBody.values[0]![0]!;
      return {};
    },
  };
  return { api, calls };
}

const MAP = { id: "ref", name: "full name", email: "e-mail", notes: "comments" } as const;

describe("GoogleSheetsStore: custom header row and column mapping (fake Sheets API)", () => {
  it("reads headers from the configured row and maps renamed columns", async () => {
    const grid = [["My CRM export"], [], ["Ref", "Full Name", "E-mail", "Comments"], ["C0001", "Alpha", "a@example.com", "hi"]];
    const { api, calls } = rangeFake(grid);
    const store = new GoogleSheetsStore(api, "SID", "Leads", { headerRow: 3, columnMap: MAP });
    const [c] = await store.list();
    expect(c).toMatchObject({ id: "C0001", name: "Alpha", email: "a@example.com", notes: "hi" });
    expect((calls[0]!.params as { range: string }).range).toBe("'Leads'!A3:ZZ");
  });

  it("appends under the mapped headers and updates the right absolute row", async () => {
    const grid = [["junk"], ["Ref", "Full Name", "E-mail", "Comments"], ["C0001", "Alpha", "a@example.com", "hi"], ["C0002", "Beta", "b@example.com", ""]];
    const { api, calls } = rangeFake(grid);
    const store = new GoogleSheetsStore(api, "SID", "Leads", { headerRow: 2, columnMap: MAP });
    await store.append({ id: "C0003", name: "Gamma", email: "g@example.com", company: "ignored", phone: "", tags: [], notes: "n", created_at: "2026-01-01T00:00:00.000Z" });
    expect(grid[4]).toEqual(["C0003", "Gamma", "g@example.com", "n"]);
    const updated = await store.updateNotes("C0002", "second");
    expect(updated?.notes).toBe("second");
    const upd = calls.find((c) => c.op === "update")!.params as { range: string };
    expect(upd.range).toBe("'Leads'!D4"); // header on row 2, C0002 is the 2nd data row = sheet row 4
    expect(grid[3]![3]).toBe("second");
    expect(grid[2]![3]).toBe("hi");
  });

  it("explains which mapped header is missing", async () => {
    const { api } = rangeFake([["Ref", "Full Name"]]);
    await expect(new GoogleSheetsStore(api, "SID", "Leads", { columnMap: MAP }).list()).rejects.toThrow(/e-mail/);
  });
});
