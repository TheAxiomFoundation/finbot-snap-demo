/**
 * Programs the chatbot gives no amount and no eligibility answer for.
 *
 * One line per program. The tools, the pre-fetch, the system prompt, the
 * front page's count, the program pages and the tests all read this list.
 *
 * To bring a State back, delete its line. Nothing else needs an edit. Do it
 * once the pinned release's rules test what the line says they don't: with
 * the line gone, nothing in the app warns about it any more.
 */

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
