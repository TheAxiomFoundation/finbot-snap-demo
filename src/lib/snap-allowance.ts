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
 * A second calculation, with the allowance, shows which results differ
 * (snap-needs.ts).
 */
import type { BuildOptions, Facts } from "./request-builder";
import { apart, ENERGY_AID } from "./snap-added-facts";
import { memberFacts, type ChatTurn } from "./snap-household";
import type { Need } from "./snap-needs";

export const ENERGY_AID_QUESTION =
  "This month or in the 12 months before, did LIHEAP, or a similar program that helps low-income households with heating or cooling, pay more than $20 to you or on your behalf? Your county may have put it on your EBT card. A discount on electricity for light and appliances doesn't count.";
export const WITH_ENERGY_AID =
  "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I can't give you an amount. Your county can.";
export const EXCESS_HEAT =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so no amount is given here. Your local SNAP office can tell you the amount.";
/** The same where the amount of SNAP is the same either way, and only a figure behind it turns on the allowance. */
export const FIGURE_ASKS_ENERGY_AID =
  `I leave out the figures that rest on one more answer, such as the shelter deduction. The amount of CalFresh is the same either way. ${ENERGY_AID_QUESTION}`;
export const FIGURE_WITH_ENERGY_AID =
  "With that help California counts its full utility allowance, even if heat is in your rent. I can't calculate that yet, so I leave out the figures that rest on it, such as the shelter deduction. The amount of CalFresh is the same either way.";
export const FIGURE_WITH_EXCESS_HEAT =
  "This calculation counts no heating allowance for a household that pays only for excess heating or cooling. In public housing the allowance counts, so the figures that rest on it, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.";

const CA_HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
const NY_HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const NY_EXCESS = "household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling";

/** The names of such a program. Help from the family is none, and neither is a payment that the visitor makes. */
const AID_WORDS = [/\bliheap\b/i, /\bHEAP\b/, /\b(energy|utility|heating|fuel) (assistance|aid|subsidy)\b/i, /\b(energy|heating|fuel) programs?\b/i];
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

/** The call without a "no" to energy assistance. */
function withoutNoToAid(options: BuildOptions): BuildOptions {
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(stated).filter(([name, value]) => name !== ENERGY_AID || value !== false));
  return { ...options, facts: own(options.facts), members: options.members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** A call without a "no" that isn't the visitor's: in a chat that hasn't come to energy assistance yet. */
export const withoutUnaskedNo = (options: BuildOptions, chat?: readonly ChatTurn[]) => (chat && !spokenOfAid(chat) ? withoutNoToAid(options) : options);

/** The same household with these facts in place of what was stated for them. */
export function withFacts(options: BuildOptions, counted: Facts): BuildOptions {
  const { program, facts, members } = options;
  // A member's copy of a household fact would no longer be the same.
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(apart(program.slug, stated).rules).filter(([name]) => !Object.hasOwn(counted, name)));
  return { ...options, facts: { ...own(facts), ...counted }, members: members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** The two States' cases, for the table of facts that need another one (snap-needs.ts). */
export const HEATING: readonly Need[] = [
  {
    programs: ["us-ca-snap"],
    open: (everyone) => hangsOnAid(everyone) && !says(everyone, ENERGY_AID, true) && !says(everyone, ENERGY_AID, false),
    other: (options) => withFacts(options, { [CA_HEATING]: true }),
    answer: "ask",
    kind: "energy_aid_missing",
    says: ENERGY_AID_QUESTION,
    figure: FIGURE_ASKS_ENERGY_AID,
    hint: `After the user's next message call again with ${ENERGY_AID} true or false among the household's facts.`,
  },
  {
    programs: ["us-ca-snap"],
    open: (everyone) => hangsOnAid(everyone) && says(everyone, ENERGY_AID, true),
    other: (options) => withFacts(options, { [CA_HEATING]: true }),
    answer: "withhold",
    says: WITH_ENERGY_AID,
    figure: FIGURE_WITH_ENERGY_AID,
  },
  {
    // 7 CFR 273.9(d)(6)(iii)(G)(2)
    programs: ["us-ny-snap"],
    open: (everyone) => says(everyone, NY_EXCESS, true),
    other: (options) => withFacts(options, { [NY_EXCESS]: false, [NY_HEATING]: true }),
    answer: "withhold",
    says: EXCESS_HEAT,
    figure: FIGURE_WITH_EXCESS_HEAT,
  },
];
