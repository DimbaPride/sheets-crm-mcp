# Demo: a conversation using the CRM tools

This is a realistic session between a user and Claude with the server attached. **What is real:** every tool call (name and arguments) and every tool result below was produced by running the built server (`node dist/main-stdio.js`, local JSON store, throwaway copy of the fictional seed data) through the MCP SDK client; see `scripts/demo.ts`, run it yourself with `npm run build && npm run demo`. JSON results are shown compact (whitespace removed only; some contact fields trimmed with `...` where marked). **What is illustrative:** the conversational sentences from the user and Claude, which are a script, not a recorded model transcript.

---

**User:** Who do we have at Northgate Energy?

**Claude** calls `search_contacts` with `{"query":"northgate"}`:

```json
{"total_matches":2,"returned":2,"truncated":false,"contacts":[
 {"id":"C0006","name":"Farid Lindqvist","email":"farid.lindqvist@example.com","company":"Northgate Energy","phone":"+1-555-0115","tags":["lead","energy"],"notes":"","created_at":"2026-06-08T09:00:00.000Z"},
 {"id":"C0016","name":"Pavel Sundqvist","email":"pavel.sundqvist@example.com","company":"Northgate Energy","phone":"+1-555-0125","tags":["partner","energy"],"notes":"Intro to their procurement lead.","created_at":"2026-07-18T09:00:00.000Z"}]}
```

**Claude:** Two contacts: Farid Lindqvist (lead) and Pavel Sundqvist (partner, who can introduce you to their procurement lead).

---

**User:** Add Priya Nandakumar, priya.nandakumar@example.com, also at Northgate. She's a lead in energy and asked for a quote after the demo call.

**Claude** calls `add_contact` with
`{"name":"Priya Nandakumar","email":"priya.nandakumar@example.com","company":"Northgate Energy","tags":["lead","energy"],"notes":"Asked for a quote after the demo call."}`:

```json
{"contact":{"id":"C0026","name":"Priya Nandakumar","email":"priya.nandakumar@example.com","company":"Northgate Energy","phone":"","tags":["lead","energy"],"notes":"Asked for a quote after the demo call.","created_at":"2026-12-17T17:30:51.040Z"}}
```

**Claude:** Added as C0026.

---

**User:** Add her again, I want to make sure it worked. Use "Priya N." and an uppercase email.

**Claude** calls `add_contact` with `{"name":"Priya N.","email":"PRIYA.NANDAKUMAR@example.com"}`. Tool error:

```
DUPLICATE: A contact with email priya.nandakumar@example.com already exists (id C0026). Use update_contact_notes to add information to it.
```

**Claude:** That email already exists (C0026), so nothing was added. The duplicate check is case-insensitive.

---

**User:** Add someone with the email "not-an-email".

**Claude** calls `add_contact` with `{"name":"Broken","email":"not-an-email"}`. Tool error:

```
MCP error -32602: Input validation error: Invalid arguments for tool add_contact: email is not a valid address at email
```

**Claude:** That isn't a valid email address, so the server refused it. What's the right address?

---

**User:** Note on Priya that the quote went out and we follow up Friday.

**Claude** calls `update_contact_notes` with `{"id":"C0026","notes":"Quote sent; follow up Friday."}`:

```json
{"contact":{"id":"C0026","name":"Priya Nandakumar", "...":"...","notes":"Asked for a quote after the demo call.\nQuote sent; follow up Friday.","created_at":"2026-12-17T17:30:51.040Z"}}
```

(Fields elided with `"...":"..."` for brevity; the real result contains all contact fields, unchanged except `notes`.)

---

**User:** Pull up contact C9999.

**Claude** calls `get_contact` with `{"id":"C9999"}`. Tool error:

```
NOT_FOUND: No contact with id "C9999".
```

---

## What the audit log recorded

Only write attempts that reached the handler are logged. This is the real `audit.jsonl` from that run (the malformed-email call was rejected by input validation before reaching the handler, so it has no line):

```jsonl
{"ts":"2026-12-17T17:30:51.043Z","tool":"add_contact","session":"7411f493-3821-424c-b5b6-5e99963a2e6e","outcome":"ok","args":{"name":"Priya Nandakumar","email":"priya.nandakumar@example.com","company":"Northgate Energy","tags":["lead","energy"],"notes":"Asked for a quote after the demo call."},"contact_id":"C0026"}
{"ts":"2026-12-17T17:30:51.048Z","tool":"add_contact","session":"7411f493-3821-424c-b5b6-5e99963a2e6e","outcome":"rejected","args":{"name":"Priya N.","email":"PRIYA.NANDAKUMAR@example.com"},"reason":"DUPLICATE: A contact with email priya.nandakumar@example.com already exists (id C0026). Use update_contact_notes to add information to it."}
{"ts":"2026-12-17T17:30:51.053Z","tool":"update_contact_notes","session":"7411f493-3821-424c-b5b6-5e99963a2e6e","outcome":"ok","args":{"id":"C0026","notes":"Quote sent; follow up Friday."},"contact_id":"C0026"}
```
