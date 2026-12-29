/**
 * Programs the chatbot gives no amount and no eligibility answer for.
 *
 * One line per program. The tools, the pre-fetch, the system prompt, the
 * check on every answer, the front page's count and the program pages read
 * this list, and go by the program: a State's SNAP stays when its cash
 * assistance is paused. pausedStatesIn looks for a State's name, and is about
 * SNAP alone.
 *
 * To bring a State back, delete its line; no other code needs an edit. The
 * one test that names the States then fails until its list is shortened too,
 * so that no State comes back by accident. Do it once the pinned release's
 * rules test what the line says they don't: with the line gone, nothing in
 * the app warns about it any more.
 */
import type { CatalogOutput, CatalogProgram } from "./catalog";

const NO_SAVINGS_OR_RESIDENCE_TEST = "don't check a household's savings or whether it lives in the State";
const NO_ELIGIBILITY_TEST = "don't test whether a household qualifies at all";

/** Program slug → the State, what its SNAP rules leave out, and whom to ask
 *  where that isn't an office of the State. */
export const PAUSED_PROGRAMS: Record<string, { state: string; gap?: string; office?: string; reason?: string }> = {
  "us-il-scretd": { state: "Illinois", reason: "Axiom can't calculate yet how much property tax you can defer in Illinois: that also depends on the money in a State fund. The law allows up to $7,500 a year. Your county collector can tell you how much you can defer." },
  "us-al-snap": { state: "Alabama", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-az-snap": { state: "Arizona", gap: NO_ELIGIBILITY_TEST },
  "us-fl-snap": { state: "Florida", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-ga-snap": { state: "Georgia", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-ma-snap": { state: "Massachusetts", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-nc-snap": { state: "North Carolina", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-sc-snap": { state: "South Carolina", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-tn-snap": { state: "Tennessee", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  // Every cash assistance program. The rules for cash assistance aren't complete.
  "us-ak-tanf": { state: "Alaska" },
  "us-al-tanf": { state: "Alabama" },
  "us-ar-tanf": { state: "Arkansas" },
  "us-az-tanf": { state: "Arizona" },
  "us-ca-tanf": { state: "California", office: "Your county's CalWORKs office" },
  "us-co-tanf": { state: "Colorado" },
  "us-ct-tanf": { state: "Connecticut" },
  "us-de-tanf": { state: "Delaware" },
  "us-fl-tca": { state: "Florida" },
  "us-ga-tanf": { state: "Georgia" },
  "us-in-tanf": { state: "Indiana" },
  "us-ks-tanf": { state: "Kansas" },
  "us-md-tca": { state: "Maryland" },
  "us-me-tanf": { state: "Maine" },
  "us-ny-tanf": { state: "New York" },
  "us-tx-tanf": { state: "Texas" },
  "us-ut-tanf": { state: "Utah" },
};

export function isPaused(slug: string): boolean {
  return Object.hasOwn(PAUSED_PROGRAMS, slug);
}

export const isSnapSlug = (slug: string): boolean => slug.endsWith("-snap");
export const isCashSlug = (slug: string): boolean => /-(tanf|tca)$/.test(slug);

function pausedReason(slug: string): string {
  const { state, gap, office, reason } = PAUSED_PROGRAMS[slug];
  if (reason) return reason;
  const [benefit, why] = isSnapSlug(slug) ? ["SNAP", `its ${state} rules ${gap}`] : ["cash assistance", "its rules for it aren't complete"];
  return `Axiom can't calculate ${benefit} for ${state} yet: ${why}, so an amount could be wrong. ${office ?? `Your State's ${benefit} office`} can tell you whether you qualify and for how much.`;
}

/** What the chatbot answers for a paused program. */
export function pausedReply(slug: string): string {
  return `${pausedReason(slug)} I can still explain the law, or estimate other programs.`;
}

/** The same on a page, where nobody is speaking as "I". */
export function pausedNotice(slug: string): string {
  return `${pausedReason(slug)} The chatbot can still explain the law, or estimate other programs.`;
}

/** The paused SNAP programs whose State a text names in full, as whole words. */
export const pausedStatesIn = (text: string): string[] =>
  Object.keys(PAUSED_PROGRAMS).filter((slug) => isSnapSlug(slug) && new RegExp(`\\b${PAUSED_PROGRAMS[slug].state}\\b`, "i").test(text));

/** Whether a rule under another program is a food stamp rule. Florida's cash
 *  program is encoded from a manual that covers both, which numbers its food
 *  stamp sections xx10 (2610.0106) and its cash sections xx20; the catalog
 *  keeps that number as the rule's source. */
function isFoodStampRule(output: Pick<CatalogOutput, "name" | "source">): boolean {
  const source = output.source ?? "";
  return (/\b\d{2}10\.\d{4}|\(FS\)/.test(source) && !/TCA/.test(source)) || /(^|_)(food_stamps?|snap|abawd)(_|$)/.test(output.name);
}

/** The paused SNAP program an output of another program belongs to, or null:
 *  looking up Florida's food stamp amount under its cash program is asking
 *  for Florida SNAP. */
export function pausedSnapOf(program: Pick<CatalogProgram, "jurisdiction" | "program_id">, output: Pick<CatalogOutput, "name" | "source">): string | null {
  const slug = `${program.jurisdiction}-snap`;
  return program.program_id !== "snap" && isPaused(slug) && isFoodStampRule(output) ? slug : null;
}
