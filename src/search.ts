import { LIMITS, type Contact, type SearchInput } from "./types.js";

const norm = (s: string) => s.toLowerCase();

export interface SearchResult {
  total_matches: number;
  returned: number;
  truncated: boolean;
  contacts: Contact[];
}

/** Case-insensitive search. All words of `query` must match somewhere in name/email/company/tags (AND). */
export function searchContacts(all: readonly Contact[], input: SearchInput): SearchResult {
  const words = norm(input.query ?? "").split(/\s+/).filter(Boolean);
  const company = input.company ? norm(input.company) : undefined;
  const tag = input.tag ? norm(input.tag) : undefined;
  const domain = input.email_domain ? norm(input.email_domain).replace(/^@/, "") : undefined;

  const scored: { c: Contact; score: number }[] = [];
  for (const c of all) {
    if (company && !norm(c.company).includes(company)) continue;
    if (tag && !c.tags.some((t) => norm(t) === tag)) continue;
    if (domain && !norm(c.email).endsWith("@" + domain)) continue;

    const name = norm(c.name);
    const hay = [name, norm(c.email), norm(c.company), c.tags.map(norm).join(" ")];
    let score = 0;
    let ok = true;
    for (const w of words) {
      if (!hay.some((h) => h.includes(w))) {
        ok = false;
        break;
      }
      score += name.includes(w) ? 3 : 1; // name hits rank first
    }
    if (ok) scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  const limit = Math.min(input.limit ?? LIMITS.searchLimitDefault, LIMITS.searchLimitMax);
  const contacts = scored.slice(0, limit).map((s) => s.c);
  return { total_matches: scored.length, returned: contacts.length, truncated: scored.length > contacts.length, contacts };
}
