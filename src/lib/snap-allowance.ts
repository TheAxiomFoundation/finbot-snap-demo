/**
 * SNAP results that turn on a heating allowance which the rules here can't
 * settle.
 *
 * - California counts its full utility allowance for a household with somebody
 *   60 or over or disabled that got energy assistance, also with heat in the
 *   rent. No rule here reads the assistance, so the app asks for it.
 * - New York's rules here count no allowance for a household that pays only for
 *   excess heating or cooling. In public housing it counts.
 *
 * A second calculation, with the allowance, shows which results differ. Those
 * are withheld, and every other one stays. No figure of the second calculation
 * is given.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { apart, ENERGY_AID } from "./snap-added-facts";
import { memberFacts, type ChatTurn, type HouseholdQuestion } from "./snap-household";
import { readResults, type MemberRefusal } from "./snap-members";

export const ENERGY_AID_QUESTION =
  "This month or in the 12 months before, did an energy assistance program for low-income households pay more than $20 to you or on your behalf? Your county may have put it on your EBT card.";
export const WITH_ENERGY_AID =
  "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I can't give you an amount. Your county can.";
export const EXCESS_HEAT =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so no amount is given here. Your local SNAP office can tell you the amount.";

const CA_HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
const NY_HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const NY_EXCESS = "household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling";

/** The names of such a program. Help from the family is none, and neither is a payment that the visitor makes. */
const AID_WORDS = [/\bliheap\b/i, /\bHEAP\b/, /\b(energy|utility|heating|fuel) (assistance|aid|subsidy)\b/i];
/** Whether the app has asked for the energy assistance, or the visitor has spoken of one. */
const spokenOfAid = (chat: readonly ChatTurn[]) =>
  chat.some(({ role, text }) => (role === "assistant" ? text.includes(ENERGY_AID_QUESTION) : AID_WORDS.some((words) => words.test(text))));

const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);

/** Whether an older or disabled person's heating allowance in California hangs on energy assistance. */
const hangsOnAid = (everyone: readonly Facts[]) => says(everyone, "snap_member_is_elderly_or_disabled", true) && !says(everyone, CA_HEATING, true);
/** Whether it hangs on that, and a call says that there was none. */
export const withoutEnergyAid = ({ program, ...stated }: Pick<BuildOptions, "program" | "facts" | "members">): boolean => {
  const everyone = memberFacts(stated);
  return program.slug === "us-ca-snap" && hangsOnAid(everyone) && says(everyone, ENERGY_AID, false) && !says(everyone, ENERGY_AID, true);
};

interface Allowance {
  /** What the stated facts call for if a result differs: the question, a refusal, or nothing. */
  open: (everyone: readonly Facts[]) => "ask" | "withhold" | null;
  /** The facts with which the rules count the allowance. */
  counted: Facts;
  question?: string;
  instead: string;
}

const ALLOWANCES: Readonly<Record<string, Allowance>> = {
  "us-ca-snap": {
    open: (everyone) => (!hangsOnAid(everyone) ? null : says(everyone, ENERGY_AID, true) ? "withhold" : says(everyone, ENERGY_AID, false) ? null : "ask"),
    counted: { [CA_HEATING]: true },
    question: ENERGY_AID_QUESTION,
    instead: WITH_ENERGY_AID,
  },
  "us-ny-snap": {
    // 7 CFR 273.9(d)(6)(iii)(G)(2)
    open: (everyone) => (says(everyone, NY_EXCESS, true) ? "withhold" : null),
    counted: { [NY_EXCESS]: false, [NY_HEATING]: true },
    instead: EXCESS_HEAT,
  },
};

/** The call without a "no" to energy assistance. */
function withoutNoToAid(options: BuildOptions): BuildOptions {
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(stated).filter(([name, value]) => name !== ENERGY_AID || value !== false));
  return { ...options, facts: own(options.facts), members: options.members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** A call without a "no" that isn't the visitor's: in a chat that hasn't come to energy assistance yet. */
export const withoutUnaskedNo = (options: BuildOptions, chat?: readonly ChatTurn[]) => (chat && !spokenOfAid(chat) ? withoutNoToAid(options) : options);

/** The same household with the allowance. */
function withAllowance(options: BuildOptions, counted: Facts): BuildOptions {
  const { program, facts, members } = options;
  // A member's copy of a household fact would no longer be the same.
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(apart(program.slug, stated).rules).filter(([name]) => !Object.hasOwn(counted, name)));
  return { ...options, facts: { ...own(facts), ...counted }, members: members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** What stands in place of the results that differ with the allowance, and
 *  their names; null where none of these does. A result about one person reads
 *  no costs. In a chat that hasn't come to energy assistance yet, a "no" on it
 *  isn't the visitor's, so the app asks all the same. */
export async function openAllowance(given: BuildOptions, names: readonly string[], chat?: readonly ChatTurn[]): Promise<{ answer: HouseholdQuestion | MemberRefusal; differ: ReadonlySet<string> } | null> {
  const { program } = given;
  const options = withoutUnaskedNo(given, chat);
  const allowance = Object.hasOwn(ALLOWANCES, program.slug) ? ALLOWANCES[program.slug] : undefined;
  const open = allowance?.open(memberFacts(options));
  if (!allowance || !open) return null;
  const asked = [...new Set(names)].filter((name) => program.outputs.some((output) => output.name === name && output.entity !== program.member_entity));
  if (asked.length === 0) return null;
  const [now, counted] = await Promise.all([options, withAllowance(options, allowance.counted)].map((one) => readResults(one, asked)));
  // Two calculations without an answer don't agree on one.
  const differ = new Set(asked.filter((name) => !now || !counted || now.values[name] !== counted.values[name]));
  if (differ.size === 0) return null;
  if (open === "ask") {
    return {
      differ,
      answer: {
        error: allowance.question!,
        kind: "energy_aid_missing",
        program: program.slug,
        hint:
          "No amount is given yet. The app puts this question to the user as your reply. Don't answer it yourself: ask and wait. " +
          `After the user's next message call again with ${ENERGY_AID} true or false among the household's facts.`,
      },
    };
  }
  return {
    differ,
    answer: {
      error: allowance.instead,
      kind: "member_cannot_get_snap",
      program: program.slug,
      hint: "Reply with the sentences in `error`, word for word. Give no amount, and don't call again without the fact or with another one in its place.",
    },
  };
}
