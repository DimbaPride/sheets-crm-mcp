import { z } from "zod";

/** Hard limits applied to every field, enforced before anything reaches storage. */
export const LIMITS = {
  id: 32,
  name: 120,
  email: 254,
  company: 120,
  phone: 40,
  tag: 40,
  tags: 10,
  notes: 2000,
  query: 200,
  searchLimitDefault: 10,
  searchLimitMax: 50,
} as const;

/** Column order used for new sheets and the local store. Sheets are mapped by header name. */
export const COLUMNS = ["id", "name", "email", "company", "phone", "tags", "notes", "created_at"] as const;
export type Column = (typeof COLUMNS)[number];

export interface Contact {
  id: string;
  name: string;
  email: string;
  company: string;
  phone: string;
  tags: string[];
  notes: string;
  created_at: string;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_NO_NEWLINE = /[\u0000-\u001f\u007f]/;

const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max} characters`)
    .refine((v) => !CONTROL_NO_NEWLINE.test(v), `${label} contains control characters`);

export const NameSchema = text(LIMITS.name, "name").min(1, "name is required");
export const EmailSchema = z
  .string()
  .trim()
  .max(LIMITS.email, `email must be at most ${LIMITS.email} characters`)
  .pipe(z.email("email is not a valid address"));
export const CompanySchema = text(LIMITS.company, "company");
export const PhoneSchema = text(LIMITS.phone, "phone");
export const TagSchema = text(LIMITS.tag, "tag")
  .min(1, "tags must not be empty")
  .refine((v) => !v.includes(","), "tags must not contain commas");
export const NotesSchema = z
  .string()
  .max(LIMITS.notes, `notes must be at most ${LIMITS.notes} characters`)
  .refine((v) => !CONTROL.test(v), "notes contain control characters");

export const NewContactSchema = z.object({
  name: NameSchema.describe("Full name of the contact."),
  email: EmailSchema.describe("Email address. Must be unique in the sheet (case-insensitive)."),
  company: CompanySchema.optional().describe("Company or organisation."),
  phone: PhoneSchema.optional().describe("Phone number, free text."),
  tags: z.array(TagSchema).max(LIMITS.tags, `at most ${LIMITS.tags} tags`).optional().describe("Short labels, e.g. ['lead', 'newsletter']."),
  notes: NotesSchema.optional().describe("Free-text notes."),
});
export type NewContactInput = z.infer<typeof NewContactSchema>;

export const SearchSchema = z.object({
  query: z
    .string()
    .trim()
    .max(LIMITS.query)
    .optional()
    .describe("Free text. Every word must appear (case-insensitive) in the name, email, company or tags."),
  company: z.string().trim().max(LIMITS.company).optional().describe("Only contacts whose company contains this text."),
  tag: z.string().trim().max(LIMITS.tag).optional().describe("Only contacts carrying this exact tag (case-insensitive)."),
  email_domain: z.string().trim().max(LIMITS.email).optional().describe("Only contacts whose email ends with this domain, e.g. 'example.com'."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIMITS.searchLimitMax)
    .optional()
    .describe(`Max results (default ${LIMITS.searchLimitDefault}, hard cap ${LIMITS.searchLimitMax}).`),
});
export type SearchInput = z.infer<typeof SearchSchema>;

export const ContactIdSchema = z.string().trim().min(1).max(LIMITS.id);
export const UpdateNotesSchema = z.object({
  id: ContactIdSchema.describe("Contact id, e.g. 'C0007'."),
  notes: NotesSchema.min(1, "notes must not be empty").describe("Text to write."),
  mode: z.enum(["append", "replace"]).optional().describe("'append' (default) adds the text on a new line; 'replace' overwrites the notes."),
});
export type UpdateNotesInput = z.infer<typeof UpdateNotesSchema>;
