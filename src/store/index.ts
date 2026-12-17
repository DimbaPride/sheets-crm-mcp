import type { Config } from "../config.js";
import { createSheetsApi, GoogleSheetsStore } from "./googleSheets.js";
import { LocalJsonStore } from "./localJson.js";
import type { ContactStore } from "./types.js";

export async function createStore(config: Config): Promise<ContactStore> {
  if (config.store === "sheets" && config.google) {
    const api = await createSheetsApi(config.google.serviceAccountJson);
    return new GoogleSheetsStore(api, config.google.sheetId, config.google.sheetTab, { headerRow: config.google.headerRow, columnMap: config.google.columnMap });
  }
  return new LocalJsonStore(config.dataFile, config.seedFile);
}
