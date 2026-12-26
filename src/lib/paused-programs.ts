/**
 * Programs the chatbot gives no amount and no eligibility answer for.
 *
 * One line per program. The tools, the pre-fetch, the system prompt, the
 * check on every answer, the front page's count and the program pages read
 * this list.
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

/** Program slug → the State, and what its rules leave out. */
export const PAUSED_PROGRAMS: Record<string, { state: string; gap: string }> = {
  "us-al-snap": { state: "Alabama", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-az-snap": { state: "Arizona", gap: NO_ELIGIBILITY_TEST },
  "us-fl-snap": { state: "Florida", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-ga-snap": { state: "Georgia", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-ma-snap": { state: "Massachusetts", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-nc-snap": { state: "North Carolina", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-sc-snap": { state: "South Carolina", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
  "us-tn-snap": { state: "Tennessee", gap: NO_SAVINGS_OR_RESIDENCE_TEST },
};

export function isPaused(slug: string): boolean {
  return Object.hasOwn(PAUSED_PROGRAMS, slug);
}

function pausedReason(slug: string): string {
  const { state, gap } = PAUSED_PROGRAMS[slug];
  return `Axiom can't calculate SNAP for ${state} yet: its ${state} rules ${gap}, so an amount could be wrong. Your State's SNAP office can tell you whether you qualify and for how much.`;
}

/** What the chatbot answers for a paused program. */
export function pausedReply(slug: string): string {
  return `${pausedReason(slug)} I can still explain the law, or estimate other programs.`;
}

/** The same on a page, where nobody is speaking as "I". */
export function pausedNotice(slug: string): string {
  return `${pausedReason(slug)} The chatbot can still explain the law, or estimate other programs.`;
}

/** The paused programs whose State a text names: by name, or by its code. A
 *  code counts in any case unless it is also a word ("my ma"), which needs
 *  capitals or "in" before it. */
export function pausedStatesIn(text: string): string[] {
  return Object.keys(PAUSED_PROGRAMS).filter((slug) => {
    const code = slug.split("-")[1];
    const upper = code.toUpperCase();
    const asCode = ["al", "ma"].includes(code)
      ? new RegExp(`\\b${upper}\\b|\\b[Ii][Nn] ${code}\\b`)
      : new RegExp(`\\b${code}\\b`, "i");
    return new RegExp(`\\b${PAUSED_PROGRAMS[slug].state}\\b`, "i").test(text) || asCode.test(text);
  });
}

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
