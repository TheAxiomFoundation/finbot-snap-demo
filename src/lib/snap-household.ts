/**
 * The question the app puts before the first SNAP calculation of a chat.
 *
 * The rules have a default for savings (none), for anybody 60 or over or
 * disabled (nobody) and for where the household lives. An amount that rests on
 * them reads as an answer about the visitor's household. So in a chat the tools
 * calculate no SNAP until the app has asked, once. What the visitor answers
 * isn't judged here; what a calculation used is printed under it
 * (snap-given.ts).
 */
import type { CatalogProgram } from "./catalog";
import { pausedStatesIn } from "./paused-programs";
import type { Facts, MemberSpec } from "./request-builder";

/** The questions, word for word: a later turn finds them in the chat. */
export const SNAP_QUESTION =
  "Before I calculate SNAP: how much money does your household have in cash and bank accounts, and is anybody in it 60 or over, or disabled?";
export const STATE_QUESTION = "Which State do you live in now?";
export const CITY_QUESTION = "Do you live in New York City?";
/** Who counts in a SNAP household (7 CFR 273.1). Being counted isn't being
 *  eligible: what bars somebody is still asked for each person. */
export const HOUSEHOLD_QUESTION =
  "Who lives in your home? Count yourself and everybody you usually buy food and cook with, also students, babies, people without papers or on another home's SNAP. Even if they cook apart, count husband or wife, children and stepchildren under 22, parents if you're under 22, children under 18 who depend on you. Count agency foster children and people who pay fairly for meals only if you want SNAP for them. Don't count others who cook apart, live-in helpers, people in prison or nursing homes. In shelters, only your family.";

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface Household {
  facts?: Facts;
  members?: MemberSpec[];
}

export type HouseholdQuestion = {
  error: string;
  kind: "household_facts_missing" | "age_contradicts_answer";
  program: string;
  hint: string;
};

const SAVINGS_WORD = /\b(savings?|bank|assets?)\b/i;
const AGE_WORD = /\b(60|seniors?|elderly|older|disab\w*)\b/i;
/** "I live alone": one person, as the rules take it when nothing is sent. */
const ALONE = /(?<!\b(?:don['\u2019]t|not|never|used to|no longer|stopped) )\bliv(?:e|ing) (?:alone|by myself|on my own)\b(?! with (?!no\b))|\b(?:household|family) of (?:one|1)\b|(?<!\b(?:not|isn['\u2019]t|wasn['\u2019]t|never|used to be) )\bjust me\b(?!,? (?:and|with|plus)\b)/i;

/** The question to put before this SNAP result, or null. Each is put once. Who
 *  lives there comes first and alone, when the call says nothing about it
 *  (`unsized`): the assistant calls again with the number if it was in the chat,
 *  and the visitor reads the question only if it doesn't. Then savings and
 *  age, unless the visitor's messages hold a word on both; and the State when
 *  they name one whose SNAP is paused but the result is another State's. A
 *  table value by household size needs the State only. */
export function questionBefore(program: CatalogProgram, chat: readonly ChatTurn[], tableValue = false, unsized = false): HouseholdQuestion | null {
  if (program.program_id !== "snap") return null;
  const asked = (question: string) => chat.some((turn) => turn.role === "assistant" && turn.text.includes(question));
  const said = chat.filter((turn) => turn.role === "user").map((turn) => turn.text).join("\n");
  const facts = !tableValue && !asked(SNAP_QUESTION) && !(SAVINGS_WORD.test(said) && AGE_WORD.test(said));
  const state = !asked(STATE_QUESTION) && pausedStatesIn(said).length > 0;
  if (unsized && !state && !asked(HOUSEHOLD_QUESTION) && !ALONE.test(said)) {
    return {
      error: HOUSEHOLD_QUESTION,
      kind: "household_facts_missing",
      program: program.slug,
      hint:
        "Nothing was calculated: the call doesn't say how many people the household has. If the user said it anywhere in this chat, call again now, with household_size: 1 if they live alone, otherwise with one members[] entry for every person, or with household_size if they gave only the number. " +
        "If they didn't, don't call again and don't assume a number: the app puts this question to them as your reply, word for word; add nothing to it. After their next message call again with everybody who counts, also somebody who may not be eligible, with what the user said about that person.",
    };
  }
  if (!facts && !state) return null;
  const city = facts && program.slug === "us-ny-snap";
  return {
    error: [facts && SNAP_QUESTION, (state || !city) && STATE_QUESTION, city && CITY_QUESTION].filter(Boolean).join(" "),
    kind: "household_facts_missing",
    program: program.slug,
    hint:
      "Nothing was calculated. The app puts this question to the user as your reply, word for word; add nothing to it. " +
      "After the user's next message call again with what they said. If they live in another State than this program's, use that State's program.",
  };
}

const ELDERLY_SLOT = "snap_member_is_elderly_or_disabled";

/** An age of 60 or over sent for a member who isn't sent as 60 or over or
 *  disabled: the rules don't derive one from the other. For the model to
 *  correct; null when nothing contradicts. */
export function ageContradiction(program: CatalogProgram, household: Household): HouseholdQuestion | null {
  const slots = program.program_id === "snap" ? program.inputs[program.member_entity ?? ""] ?? [] : [];
  if (!slots.some((s) => s.name === ELDERLY_SLOT && !s.aux)) return null;
  const everyone = memberFacts(household);
  const over60 = everyone.flatMap((facts, i) => {
    const age = statedAge(facts);
    return age !== null && age >= 60 && facts[ELDERLY_SLOT] !== true ? [everyone.length > 1 ? `Person ${i + 1} is ${age}` : `The person is ${age}`] : [];
  });
  if (over60.length === 0) return null;
  return {
    error: `${over60.join(" and ")}, but wasn't given as 60 or over or disabled, so Axiom didn't calculate SNAP. Is anybody in your household 60 or over, or disabled?`,
    kind: "age_contradicts_answer",
    program: program.slug,
    hint: `Nothing was calculated. Set ${ELDERLY_SLOT} to true for each member who is 60 or over, and call again.`,
  };
}

/** Table values by household size. No fact about the household's savings,
 *  residence or members reaches them, so "What's the maximum allotment for
 *  four people in Colorado?" needs no question. Every other SNAP output counts
 *  as a result. */
export const SNAP_TABLE_VALUES: ReadonlySet<string> = new Set([
  "snap_maximum_allotment",
  "snap_maximum_allotment_for_household_size",
  "snap_maximum_allotment_for_one_person_household",
  "snap_one_person_thrifty_food_plan_cost",
  "snap_minimum_benefit",
  "snap_minimum_monthly_allotment",
  "snap_standard_deduction",
  "snap_standard_deduction_48_states_dc",
  "snap_net_income_limit_100_percent_fpl_48_states_dc",
  "snap_gross_income_limit_130_percent_fpl_48_states_dc",
  "snap_gross_income_limit_165_percent_fpl_48_states_dc",
  "snap_standard_utility_allowance_state_option",
  "snap_limited_utility_allowance_state_option",
  "snap_individual_utility_allowance_state_option",
  "calfresh_mce_gross_income_limit",
  "co_snap_expanded_categorical_gross_income_limit",
  "ny_snap_categorical_gross_income_limit_200_percent_fpl",
  "ny_snap_categorical_gross_income_limit_150_percent_fpl",
  "ny_snap_categorical_gross_income_limit_130_percent_fpl",
]);

/** Each member's facts as the rules read them: the top-level facts, with the
 *  member's own on top. A household given only by its size is one entry. */
export const memberFacts = ({ facts, members }: Household): Facts[] =>
  members?.length ? members.map((m) => ({ ...facts, ...m.facts })) : [{ ...facts }];

/** The highest age stated for a person, under any name the programs give a
 *  person's own age; null when none is. */
export function statedAge(facts: Facts): number | null {
  const ages = Object.entries(facts)
    .filter(([name, value]) => /^(member|student|person|individual)_age(_in)?(_years)?$/.test(name) && value !== "" && Number.isFinite(Number(value)))
    .map(([, value]) => Number(value));
  return ages.length ? Math.max(...ages) : null;
}
