/**
 * What the chatbot must know about a household before it calculates SNAP: its
 * savings, the State it lives in, and whether anybody in it is 60 or over or
 * disabled.
 *
 * The catalog has a default for each (no savings, lives there, nobody). Those
 * suit a test case, not a visitor: an amount that rests on one reads as an
 * answer about their household. So compute and lookup_value refuse a SNAP
 * result until all three are in the request. That is checked here, in code.
 * Code can't tell whether the visitor said a fact or the model made it up; the
 * system prompt forbids the latter.
 */
import type { CatalogProgram } from "./catalog";
import type { Facts, MemberSpec } from "./request-builder";
import { stateCode } from "./state-names";

/** The tool parameter that names the State. The rules only read a yes or no
 *  ("lives in the application State"), which a call to another State's program
 *  can answer with yes unnoticed; a named State can be compared. */
export const HOUSEHOLD_STATE = "household_state";
/** The input behind it, which the tools set. */
export const RESIDENCE_SLOT = "household_lives_in_application_state";
const ELDERLY_SLOT = "snap_member_is_elderly_or_disabled";
/** Colorado's rules add the household's resources up from the value of each
 *  kind; California's and New York's read the total. */
const SAVINGS_SLOTS = ["snap_countable_financial_resources", "liquid_resource_current_redemption_rate"];

const readBy = (program: CatalogProgram, entity: string | null, slot: string) =>
  (program.inputs[entity ?? ""] ?? []).some((s) => s.name === slot && !s.aux);

/** "Colorado", from "Colorado SNAP". */
export const snapState = (program: CatalogProgram) => program.display_name.replace(/ SNAP$/, "");

export interface HouseholdFact {
  /** The input slot, or HOUSEHOLD_STATE. */
  name: string;
  /** The question, as it stands inside a sentence. */
  asks: string;
  /** What it takes and where, for the model. */
  takes: string;
  given: (household: Household) => boolean;
}

export interface Household {
  household_state?: string;
  facts?: Facts;
  members?: MemberSpec[];
}

/** The facts a SNAP program needs from the visitor: the State, and savings and
 *  age or disability where its published outputs read them. None for another
 *  program. */
export function requiredSnapFacts(program: CatalogProgram): HouseholdFact[] {
  if (program.program_id !== "snap") return [];
  const savings = SAVINGS_SLOTS.find((slot) => readBy(program, program.primary_entity, slot));
  return [
    ...(savings
      ? [{
          name: savings,
          asks: "how much money does the household have in cash and bank accounts",
          takes: "whole dollars in the top-level facts, 0 only if the user said there are no savings",
          given: ({ facts }: Household) => {
            const amount = facts?.[savings];
            return typeof amount === "number" && Number.isFinite(amount) && amount >= 0;
          },
        }]
      : []),
    {
      name: HOUSEHOLD_STATE,
      asks: `does it live in ${snapState(program)}`,
      takes: `a parameter of its own beside facts: the State the household lives in, as the user said it; the tools set ${RESIDENCE_SLOT} from it`,
      given: ({ household_state, facts }) => Boolean(household_state?.trim()) && facts?.[RESIDENCE_SLOT] !== false,
    },
    ...(readBy(program, program.member_entity, ELDERLY_SLOT)
      ? [{
          name: ELDERLY_SLOT,
          asks: "is anybody in it 60 or over, or disabled",
          takes: "false in the top-level facts if nobody is; otherwise true or false for every member",
          given: (household: Household) => memberFacts(household).every((facts) => typeof facts[ELDERLY_SLOT] === "boolean"),
        }]
      : []),
  ];
}

/** Table values by household size. No fact about the household's savings,
 *  residence or members reaches them, so "What's the maximum allotment for
 *  four people in Colorado?" needs the State only. Every other SNAP output
 *  counts as a result. */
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

export type HouseholdQuestion = {
  error: string;
  kind: "household_facts_missing" | "age_contradicts_answer" | "other_state";
  program: string;
  ask: string;
  missing: string[];
  hint: string;
};

/** The State a call names, when it isn't the program's own: its code, or the
 *  words as given when they name no State. Null when it is, or none is named. */
export function otherState(program: CatalogProgram, { household_state }: Household): string | null {
  const said = household_state?.trim();
  if (program.program_id !== "snap" || !said) return null;
  const code = stateCode(said);
  return `us-${code}` === program.jurisdiction ? null : code ?? said;
}

/** The facts as sent to the rules, with the residence the State answers. */
export function withResidence(program: CatalogProgram, facts: Facts | undefined): Facts | undefined {
  return program.program_id === "snap" && readBy(program, program.primary_entity, RESIDENCE_SLOT)
    ? { ...facts, [RESIDENCE_SLOT]: true }
    : facts;
}

/** The question to ask before SNAP is calculated for this household, or null
 *  when nothing is missing. A table value needs the State only. */
export function householdQuestion(program: CatalogProgram, household: Household, tableValue = false): HouseholdQuestion | null {
  const state = snapState(program);
  const required = requiredSnapFacts(program).filter((fact) => !tableValue || fact.name === HOUSEHOLD_STATE);
  if (required.length > 0 && otherState(program, household) !== null) {
    return {
      error: `This household doesn't live in ${state}, so ${state}'s SNAP rules don't apply to it.`,
      kind: "other_state",
      program: program.slug,
      ask: "Which State does the household live in?",
      missing: [HOUSEHOLD_STATE],
      hint: "Nothing was calculated. Use the SNAP program of the State the household lives in. If the coverage digest has none, say that Axiom can't calculate SNAP there. Don't give another State's amount in its place.",
    };
  }
  const missing = required.filter((fact) => !fact.given(household));
  if (missing.length > 0) {
    const parts = missing.map((f, i) => (i === 0 ? f.asks.replace(/^(does|is anybody in) it\b/, "$1 the household") : f.asks));
    const sentence = parts.length < 3 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
    const ask = `${sentence[0].toUpperCase()}${sentence.slice(1)}?`;
    return {
      error: `Axiom needs an answer before it calculates SNAP for ${state}. ${ask}`,
      kind: "household_facts_missing",
      program: program.slug,
      ask,
      missing: missing.map((f) => f.name),
      hint:
        "Nothing was calculated. If the user already answered part of this, send that part and ask only for the rest. Otherwise reply with this one question and wait. " +
        "Until it is answered give no amount, range, maximum or eligibility opinion, also when the user wants just an estimate or can't say. " +
        "Never send an answer the user didn't give: no 0, true or false of your own, and no State. Then call again with " +
        `${missing.map((f) => `${f.name} (${f.takes})`).join("; ")}.`,
    };
  }
  const everyone = memberFacts(household);
  const contradicting = everyone.flatMap((facts, i) => {
    const age = facts[ELDERLY_SLOT] === false ? statedAge(facts) : null;
    return age !== null && age >= 60 ? [everyone.length > 1 ? `Person ${i + 1} is ${age}` : `The person is ${age}`] : [];
  });
  if (contradicting.length === 0 || !required.some((f) => f.name === ELDERLY_SLOT)) return null;
  return {
    error: `${contradicting.join(" and ")}, and was also given as neither 60 or over nor disabled. Both can't be right.`,
    kind: "age_contradicts_answer",
    program: program.slug,
    ask: "Is anybody in the household 60 or over, or disabled?",
    missing: [ELDERLY_SLOT],
    hint: `Nothing was calculated. Set ${ELDERLY_SLOT} to true for a member the user said is 60 or over. If the user's own words contradict each other, ask which is right and wait. Give no amount meanwhile.`,
  };
}
