/**
 * What the chatbot must know about a household before it calculates SNAP: the
 * State it lives in, its savings, and whether anybody in it is 60 or over or
 * disabled.
 *
 * The catalog has a default for each (lives there, no savings, nobody). Those
 * suit a test case, not a visitor: an amount that rests on one reads as an
 * answer about their household. So compute and lookup_value refuse a SNAP
 * result until the facts are in the request and the visitor has spoken to
 * them: their own messages must name the State, and hold the other two or
 * answer the questions below. Code can't tell whether the model read the
 * answer rightly; takenAsGiven puts what it took on the tool card.
 */
import type { CatalogProgram } from "./catalog";
import type { Facts, MemberSpec } from "./request-builder";
import { residenceIn, stateCode, statesMeant } from "./state-names";

export const STATE_QUESTION = "Which State do you live in now?";
export const SAVINGS_QUESTION = "How much money does your household have in cash and bank accounts?";
export const AGE_QUESTION = "Is anybody in your household 60 or over, or disabled?";
/** Asked along with them for two people or more. No input holds the answer, so
 *  code can't require it (snap-members.ts checks what the request says). */
export const MEMBERS_QUESTION = "And is there anybody who can't get SNAP, such as a college student or somebody without a Social Security number?";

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

// -- What the visitor said ---------------------------------------------------

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface VisitorSays {
  /** The code of the State they live in: the only one their messages name, or
   *  the one a message settles ("I live in ...", or a single State in answer to
   *  the question). Null when none is named, or several and none settled. */
  state: string | null;
  /** They spoke of their savings, or answered the question about them. */
  savings: boolean;
  /** The same for anybody 60 or over or disabled. */
  elderly: boolean;
  /** Ages of 60 or over they wrote since that question was last put. */
  ages: number[];
}

const SAVINGS_WORDS = /\b(savings?|saved|bank accounts?|in the bank|checking)\b/i;
const ELDERLY_WORDS = /\b(disabled|disability|healthy|elderly|seniors?|(over|under) 60|60 (or|and) (over|older))\b/i;
/** Words an answer to the questions holds: a number, yes, no or none. "Just
 *  estimate" and "I don't know" hold none, so the question stands. */
const ANSWER = /\d|\b(yes|yeah|yep|no|nope|none|nothing|nobody|zero|neither|hundred|thousand)\b/i;
const agesOver60 = (text: string) =>
  [/\b(?:i'?m|i am|aged?)\s+(\d{2,3})\b/gi, /\b(\d{2,3})[\s-]+years?[\s-]+old\b/gi]
    .flatMap((pattern) => [...text.replace(/\u2019/g, "'").matchAll(pattern)])
    .map((match) => Number(match[1]))
    .filter((age) => age >= 60 && age <= 120);

/** Whether a turn of the app asks about a topic, in the words above or its
 *  own: a sentence that ends in a question mark or asks to be told. */
const asks = (turn: ChatTurn | undefined, topic: RegExp) =>
  turn?.role === "assistant" &&
  (turn.text.match(/[^.!?\n]+[.!?\n]?/g) ?? []).some((s) => (s.endsWith("?") || /\b(tell me|let me know|i need)\b/i.test(s)) && topic.test(s));

export function visitorSays(chat: readonly ChatTurn[]): VisitorSays {
  // A question back ("what if I earn $200 more?") is no answer.
  const answered = (topic: RegExp) =>
    chat.some((turn, i) => turn.role === "user" && ANSWER.test(turn.text.replace(/[^.!?\n]*\?/g, "")) && chat.slice(0, i).some((earlier) => asks(earlier, topic)));
  const settled = chat.findLastIndex(
    (turn, i) =>
      turn.role === "user" &&
      (residenceIn(turn.text) !== null || (stateCode(turn.text) !== null && asks(chat[i - 1], /\b(which|what) state\b/i)))
  );
  const said = (from: number) => chat.slice(Math.max(0, from)).flatMap((turn) => (turn.role === "user" ? [turn.text] : []));
  const states = [...new Set(said(settled).flatMap(statesMeant))];
  const text = said(0).join("\n");
  return {
    state: states.length === 1 ? states[0] : null,
    savings: SAVINGS_WORDS.test(text) || answered(SAVINGS_WORDS),
    elderly: ELDERLY_WORDS.test(text) || agesOver60(text).length > 0 || answered(ELDERLY_WORDS),
    ages: said(chat.findLastIndex((turn) => asks(turn, ELDERLY_WORDS))).flatMap(agesOver60),
  };
}

// -- What a calculation needs ------------------------------------------------

export interface Household {
  household_state?: string;
  facts?: Facts;
  members?: MemberSpec[];
}

export interface HouseholdFact {
  /** The input slot, or HOUSEHOLD_STATE. */
  name: string;
  question: string;
  /** What it takes and where, for the model. */
  takes: string;
  given: (household: Household) => boolean;
  /** Whether the visitor spoke to it. */
  said: (visitor: VisitorSays) => boolean;
  /** The fact as it was sent, for the visitor. */
  shown: (household: Household) => string;
}

/** The facts a SNAP program needs from the visitor: the State, and savings and
 *  age or disability where its published outputs read them. None for another
 *  program. */
export function requiredSnapFacts(program: CatalogProgram): HouseholdFact[] {
  if (program.program_id !== "snap") return [];
  const savings = SAVINGS_SLOTS.find((slot) => readBy(program, program.primary_entity, slot));
  return [
    {
      name: HOUSEHOLD_STATE,
      question: STATE_QUESTION,
      takes: `a parameter of its own beside facts: the State the household lives in, as the user said it; the tools set ${RESIDENCE_SLOT} from it`,
      given: ({ household_state, facts }) => stateCode(household_state ?? "") !== null && facts?.[RESIDENCE_SLOT] !== false,
      said: ({ state }) => state !== null,
      shown: () => `lives in ${snapState(program)}`,
    },
    ...(savings
      ? [{
          name: savings,
          question: SAVINGS_QUESTION,
          takes: "whole dollars in the top-level facts, 0 only if the user said there are no savings",
          given: ({ facts }: Household) => {
            const amount = facts?.[savings];
            return typeof amount === "number" && Number.isFinite(amount) && amount >= 0;
          },
          said: (visitor: VisitorSays) => visitor.savings,
          shown: ({ facts }: Household) => (facts?.[savings] ? `has $${Number(facts[savings]).toLocaleString("en-US")} in savings` : "has no savings"),
        }]
      : []),
    ...(readBy(program, program.member_entity, ELDERLY_SLOT)
      ? [{
          name: ELDERLY_SLOT,
          question: AGE_QUESTION,
          takes: "false in the top-level facts if nobody is; otherwise true or false for every member",
          given: (household: Household) => memberFacts(household).every((facts) => typeof facts[ELDERLY_SLOT] === "boolean"),
          said: (visitor: VisitorSays) => visitor.elderly,
          shown: (household: Household) =>
            memberFacts(household).some((facts) => facts[ELDERLY_SLOT] === true)
              ? "has somebody who is 60 or over or disabled"
              : "has nobody who is 60 or over or disabled",
        }]
      : []),
  ];
}

/** What a SNAP result took as given, for the tool card and the answer: "This
 *  household lives in Colorado, has no savings and has nobody who is 60 or over
 *  or disabled." */
export function takenAsGiven(program: CatalogProgram, household: Household): string | null {
  const facts = requiredSnapFacts(program).map((fact) => fact.shown(household));
  if (facts.length === 0) return null;
  const last = facts.pop();
  return `Taken as given: the household ${facts.length ? `${facts.join(", ")} and ${last}` : last}. If that's wrong, say so and I'll calculate again.`;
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

/** The State a call names, as a code, when it isn't the program's own. Null
 *  when it is, and when the words name no State or several: that is a
 *  question, not another State. */
export function otherState(program: CatalogProgram, { household_state }: Household): string | null {
  const code = program.program_id === "snap" ? stateCode(household_state ?? "") : null;
  return code && `us-${code}` !== program.jurisdiction ? code : null;
}

/** The facts as sent to the rules, with the residence the State answers. */
export function withResidence(program: CatalogProgram, facts: Facts | undefined): Facts | undefined {
  return program.program_id === "snap" && readBy(program, program.primary_entity, RESIDENCE_SLOT)
    ? { ...facts, [RESIDENCE_SLOT]: true }
    : facts;
}

/** The questions to put before SNAP is calculated for this household, or null
 *  when nothing is missing. A table value needs the State only. `visitor` is
 *  left out where there is no chat (scripts and tests of the calculation). */
export function householdQuestion(
  program: CatalogProgram, household: Household, tableValue = false, visitor?: VisitorSays
): HouseholdQuestion | null {
  const state = snapState(program);
  const required = requiredSnapFacts(program).filter((fact) => !tableValue || fact.name === HOUSEHOLD_STATE);
  if (required.length > 0 && otherState(program, household) !== null) {
    return {
      error: `This household doesn't live in ${state}, so ${state}'s SNAP rules don't apply to it.`,
      kind: "other_state",
      program: program.slug,
      ask: STATE_QUESTION,
      missing: [HOUSEHOLD_STATE],
      hint: "Nothing was calculated. Use the SNAP program of the State the household lives in. If the coverage digest has none, say that Axiom can't calculate SNAP there. Don't give another State's amount in its place.",
    };
  }
  const missing = required.filter((fact) => !fact.given(household) || (visitor && !fact.said(visitor)));
  if (missing.length > 0) {
    const people = Math.max(Number(household.facts?.household_size) || 0, household.members?.length ?? 0);
    const ask = [...missing.map((fact) => fact.question), ...(people > 1 && !tableValue ? [MEMBERS_QUESTION] : [])].join(" ");
    return {
      error: `Axiom needs an answer before it calculates SNAP. ${ask}`,
      kind: "household_facts_missing",
      program: program.slug,
      ask,
      missing: missing.map((fact) => fact.name),
      hint:
        "Nothing was calculated. The app puts these questions to the user as your reply; wait for the answer. " +
        "If the user has answered them in this conversation, call again now with what they said. " +
        "Give no amount, range, maximum or eligibility opinion meanwhile, also when the user wants just an estimate or can't say. " +
        "Never send an answer the user didn't give: no 0, true or false of your own, and no State. It goes into " +
        `${missing.map((fact) => `${fact.name} (${fact.takes})`).join("; ")}.`,
    };
  }
  if (!required.some((fact) => fact.name === ELDERLY_SLOT)) return null;
  const everyone = memberFacts(household);
  const over60 = everyone.flatMap((facts, i) => {
    const age = facts[ELDERLY_SLOT] === false ? statedAge(facts) : null;
    return age !== null && age >= 60 ? [everyone.length > 1 ? `Person ${i + 1} is ${age}` : `The person is ${age}`] : [];
  });
  if (over60.length === 0 && visitor?.ages.length && everyone.every((facts) => facts[ELDERLY_SLOT] === false)) {
    over60.push(`Somebody is ${visitor.ages[0]}`);
  }
  if (over60.length === 0) return null;
  return {
    error: `${over60.join(" and ")}, but nobody was given as 60 or over or disabled. Both can't be right. ${AGE_QUESTION}`,
    kind: "age_contradicts_answer",
    program: program.slug,
    ask: AGE_QUESTION,
    missing: [ELDERLY_SLOT],
    hint: `Nothing was calculated. Set ${ELDERLY_SLOT} to true for the member who is 60 or over and call again. If the user's own words contradict each other, the app puts this question; wait for the answer and give no amount meanwhile.`,
  };
}
