// Generates data/seed-contacts.json (all fictional). Run: node scripts/make-seed.mjs
import { writeFileSync } from "node:fs";
const rows = [
  ["Ada Fontaine", "Lumenfield Robotics", "lead,robotics", "Met at a (fictional) trade show; interested in pilot."],
  ["Bruno Calderwood", "Pinecrest Logistics", "customer,logistics", "Renewal due in Q3."],
  ["Chiara Okonkwo", "Harborlight Studios", "lead,design", ""],
  ["Dmitri Valdez", "Quillon Analytics", "partner,data", "Wants a joint webinar."],
  ["Elena Marchetti", "Brightwater Foods", "customer,retail", "Prefers email over phone."],
  ["Farid Lindqvist", "Northgate Energy", "lead,energy", ""],
  ["Greta Whitlock", "Moss & Ember Cafe", "customer,hospitality", "Orders monthly."],
  ["Hiroshi Albrecht", "Tessellate Labs", "lead,software", "Asked for API docs."],
  ["Ines Kowalczyk", "Copperline Studios", "partner,design", ""],
  ["Jamal Thornbury", "Redfern Construction", "customer,construction", "Invoice sent, awaiting payment."],
  ["Kaia Brennan", "Lumenfield Robotics", "customer,robotics", "Second contact at Lumenfield."],
  ["Lucas Delacroix", "Saltmarsh Travel", "lead,travel", ""],
  ["Mira Oyelaran", "Quillon Analytics", "customer,data", "Champion on the data team."],
  ["Nikolai Hargreave", "Ironbark Legal", "lead,legal", "Follow up after holidays."],
  ["Odalys Ferreira", "Verdant Gardens Co.", "customer,retail", ""],
  ["Pavel Sundqvist", "Northgate Energy", "partner,energy", "Intro to their procurement lead."],
  ["Quinn Aldridge", "Foxglove Education", "lead,education", "Interested in a workshop."],
  ["Rosalind Achebe", "Tessellate Labs", "customer,software", ""],
  ["Soren Ibarra", "Blue Heron Marine", "lead,marine", "Cold lead, low priority."],
  ["Tamsin Hollis", "Harborlight Studios", "customer,design", "Prefers morning calls."],
  ["Umar Castellanos", "Pinecrest Logistics", "lead,logistics", ""],
  ["Vivienne Roark", "Goldfinch Finance", "partner,finance", "Referral partner."],
  ["Wendell Papadakis", "Redfern Construction", "lead,construction", ""],
  ["Xia Montgomery", "Foxglove Education", "customer,education", "Annual plan."],
  ["Yusuf Eriksen", "Blue Heron Marine", "customer,marine", "Needs onboarding call."],
];
const out = rows.map(([name, company, tags, notes], i) => {
  const [first, last] = name.toLowerCase().replace(/[^a-z ]/g, "").split(" ");
  const month = String(1 + (i % 9)).padStart(2, "0");
  return {
    id: "C" + String(i + 1).padStart(4, "0"),
    name,
    email: `${first}.${last}@example.com`,
    company,
    phone: `+1-555-01${String(10 + i).padStart(2, "0")}`,
    tags: tags.split(","),
    notes,
    created_at: `2026-${month}-${String(3 + i).padStart(2, "0")}T09:00:00.000Z`,
  };
});
writeFileSync("data/seed-contacts.json", JSON.stringify(out, null, 2) + "\n");
console.log(out.length, "contacts");
