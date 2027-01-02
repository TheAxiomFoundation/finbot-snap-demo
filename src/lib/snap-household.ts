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
import { CARE_COST, PAYS_FOR_CARE, type Facts, type MemberSpec } from "./request-builder";

/** The questions, word for word: a later turn finds them in the chat. */
export const SNAP_QUESTION =
  "Before I calculate SNAP: how much money does your household have in cash and bank accounts, and is anybody in it 60 or over, or disabled?";
export const STATE_QUESTION = "Which State do you live in now?";
export const CITY_QUESTION = "Do you live in New York City?";

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  /** The SNAP calls of an assistant's turn, with what the tools answered. */
  calls?: ReadonlyArray<{ args: unknown; result: unknown }>;
}

export interface Household {
  facts?: Facts;
  members?: MemberSpec[];
}

export type HouseholdQuestion = {
  error: string;
  questions?: string[];
  kind: "household_facts_missing" | "age_contradicts_answer" | "care_costs_contradict_answer" | "energy_aid_missing" | "fact_missing";
  program: string;
  hint: string;
};

const SAVINGS_WORD = /\b(savings?|bank|assets?)\b/i;
const AGE_WORD = /\b(60|seniors?|elderly|older|disab\w*)\b/i;

/** The question to put before this SNAP result, or null. Put once: savings and
 *  age, unless the visitor's messages hold a word on both; and the State when
 *  they name one whose SNAP is paused but the result is another State's. A
 *  table value by household size needs the State only. */
export function questionBefore(program: CatalogProgram, chat: readonly ChatTurn[], tableValue = false): HouseholdQuestion | null {
  if (program.program_id !== "snap") return null;
  const asked = (question: string) => chat.some((turn) => turn.role === "assistant" && turn.text.includes(question));
  const said = chat.filter((turn) => turn.role === "user").map((turn) => turn.text).join("\n");
  const facts = !tableValue && !asked(SNAP_QUESTION) && !(SAVINGS_WORD.test(said) && AGE_WORD.test(said));
  const state = !asked(STATE_QUESTION) && pausedStatesIn(said).length > 0;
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
const DISABILITY_BENEFITS = "member_receives_blindness_or_disability_benefits";

/** An age of 60 or over sent for a member who isn't sent as 60 or over or
 *  disabled, or disability benefits with no word on that: the rules don't
 *  derive one from the other. For the model to correct; null when nothing
 *  contradicts. Which benefits count as a disability: 7 U.S.C. 2012(j)(2) to
 *  (4) and (7). One such member is enough for the household's limits. */
export function ageContradiction(program: CatalogProgram, household: Household): HouseholdQuestion | null {
  const slots = program.program_id === "snap" ? program.inputs[program.member_entity ?? ""] ?? [] : [];
  if (!slots.some((s) => s.name === ELDERLY_SLOT && !s.aux)) return null;
  const everyone = memberFacts(household);
  const who = (i: number) => (everyone.length > 1 ? `Person ${i + 1}` : "The person");
  const over60 = everyone.flatMap((facts, i) => {
    const age = statedAge(facts);
    return age !== null && age >= 60 && facts[ELDERLY_SLOT] !== true ? [`${who(i)} is ${age}`] : [];
  });
  const benefits = everyone.flatMap((facts, i) => (facts[DISABILITY_BENEFITS] === true && typeof facts[ELDERLY_SLOT] !== "boolean" ? [who(i)] : []));
  if (over60.length === 0 && benefits.length > 0 && !everyone.some((facts) => facts[ELDERLY_SLOT] === true)) {
    return {
      error:
        `${benefits.join(" and ")} ${benefits.length > 1 ? "get" : "gets"} disability benefits, and SNAP counts only some of them as a disability. ` +
        "Do they get Social Security disability, SSI, Medicaid because of a disability, a railroad disability annuity, a government pension for a permanent disability, or a VA benefit that is rated or paid as total (100%) or is for aid and attendance or being housebound?",
      kind: "age_contradicts_answer",
      program: program.slug,
      hint:
        `Nothing was calculated. ${ELDERLY_SLOT} is true for the benefits that the question names, with Medicaid because of a disability, and also for interim aid before SSI or a State's general assistance that uses SSI's disability test, and for a veteran's surviving spouse or child with a permanent disability who gets VA benefits because of the death. A railroad annuity counts only if Social Security would count the disability too, for example with Medicare. It's false for somebody who gets only a lower VA rating, a State's short-term disability insurance, workers' compensation or an employer's insurance. ` +
        `If the user has already said in the chat which one it is, call again at once with true or false; if the user has said that they don't know, with false, and keep ${DISABILITY_BENEFITS} true. Otherwise the app puts the question to the user: don't answer it yourself, and wait.`,
    };
  }
  if (over60.length === 0) return null;
  return {
    error: `${over60.join(" and ")}, but wasn't given as 60 or over or disabled, so Axiom didn't calculate SNAP. Is anybody in your household 60 or over, or disabled?`,
    kind: "age_contradicts_answer",
    program: program.slug,
    hint: `Nothing was calculated. Set ${ELDERLY_SLOT} to true for each member who is 60 or over, and call again.`,
  };
}

/** A care cost beside a "no" to paying for care: one of the two isn't so. */
export function careContradiction(program: CatalogProgram, { facts }: Household): HouseholdQuestion | null {
  const cost = Number(facts?.[CARE_COST] ?? 0);
  if (program.slug !== "us-ny-snap" || !(cost > 0) || facts?.[PAYS_FOR_CARE] !== false) return null;
  return {
    error: `The care costs are $${cost.toLocaleString("en-US")} a month, but the household was given as paying for no care itself, so Axiom didn't calculate SNAP. Does your household pay for this care?`,
    kind: "care_costs_contradict_answer",
    program: program.slug,
    hint:
      "Nothing was calculated. The app puts this question to the user as your reply. Don't answer it yourself: ask and wait. " +
      `After the user's next message, if the household pays, send ${CARE_COST} without ${PAYS_FOR_CARE}; if somebody else does, leave ${CARE_COST} out; and call again.`,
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

/** Whether a result of this program is one of them. An allowance with a condition of its own is a household's: it's $0
 *  for one that doesn't meet it. */
export const isTableValue = (program: CatalogProgram, name: string): boolean =>
  SNAP_TABLE_VALUES.has(name) && !program.outputs.some((output) => output.name === name && (output.zero_unless?.length ?? 0) > 0);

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
