/**
 * SNAP results that turn on a heating allowance which the rules here can't
 * settle.
 *
 * - California counts its full utility allowance for a household with somebody
 *   60 or over or disabled that got energy assistance, also with heat in the
 *   rent. No rule here reads the assistance, so the app asks for it.
 * - New York's rules here count no allowance for a household that pays only for
 *   excess heating or cooling. In public housing it counts.
 * - Colorado's rules here count the allowance for everybody who got help with
 *   energy costs. By itself that help brings it only to a household with
 *   somebody 60 or over or disabled, so the app asks the others for a bill of
 *   their own. Only the visitor's own word settles that, whatever a call says
 *   (snap-own-words.ts). A household with somebody older or disabled is asked
 *   about the help where the visitor has spoken of it and the call doesn't say
 *   the same.
 *
 * A second calculation, with the allowance, shows which results differ
 * (snap-needs.ts).
 */
import type { BuildOptions, Facts } from "./request-builder";
import { apart, ENERGY_AID } from "./snap-added-facts";
import { memberFacts, type ChatTurn } from "./snap-household";
import type { Need } from "./snap-needs";
import { BILL_QUESTIONS, billAsked, billSaid, helpSaid, homeOf, LEAP_QUESTION } from "./snap-own-words";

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
/** And in Colorado. */
const figureAsks = (question: string) => `I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${question}`;

const CA_HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
/** The name in Colorado and New York. */
const OWN_HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const CO_AID = "household_received_leap_or_e_ebt_payment_within_previous_12_months";
const NY_EXCESS = "household_in_central_meter_housing_charged_only_for_excess_heating_or_cooling";

/** The names of such a program. Help from the family is none, and neither is a payment that the visitor makes. */
const AID_WORDS = [/\bliheap\b/i, /\bHEAP\b/, /\b(energy|utility|heating|fuel) (assistance|aid|subsidy)\b/i, /\b(energy|heating|fuel) programs?\b/i];
/** Whether the app has asked for the energy assistance, or the visitor has spoken of one. */
const spokenOfAid = (chat: readonly ChatTurn[]) =>
  chat.some(({ role, text }) => (role === "assistant" ? text.includes(ENERGY_AID_QUESTION) : AID_WORDS.some((words) => words.test(text))));

const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);
const older = (everyone: readonly Facts[]) => says(everyone, "snap_member_is_elderly_or_disabled", true);

/** Whether an older or disabled person's heating allowance in California hangs on energy assistance. */
const hangsOnAid = (everyone: readonly Facts[]) => older(everyone) && !says(everyone, CA_HEATING, true);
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

const homeIn = ({ program, facts, members }: BuildOptions) => homeOf({ program: program.slug, facts, members });
/** What is still to be asked of a bill in Colorado, or null. In a chat the visitor's own word counts, and one that the
 *  call contradicts is asked for again. A call's "yes" stands by itself only where nobody has spoken of it yet. */
function billOpen(options: BuildOptions, chat?: readonly ChatTurn[]): keyof typeof BILL_QUESTIONS | null {
  const everyone = memberFacts(options);
  const pays = says(everyone, OWN_HEATING, true);
  if (!chat) return pays || says(everyone, OWN_HEATING, false) ? null : "open";
  const said = billSaid(chat, homeIn(options)) ?? "yes";
  return said !== "yes" && said !== "no" ? said : pays === (said === "yes") ? null : "open";
}
/** Whether the amount hangs on a bill, because the help with energy costs brings no allowance by itself. */
function hangsOnBill(options: BuildOptions, chat: readonly ChatTurn[] = []): boolean {
  const everyone = memberFacts(options);
  const help = helpSaid(chat, homeIn(options));
  return !older(everyone) && (says(everyone, CO_AID, true) || help === "yes" || help === "open" || (help !== "no" && billAsked(chat, homeIn(options))));
}
/** Whether it hangs on the help, and the call doesn't say what the visitor has said of it. */
function hangsOnHelp(options: BuildOptions, chat: readonly ChatTurn[] = []): boolean {
  const everyone = memberFacts(options);
  const help = helpSaid(chat, homeIn(options));
  return older(everyone) && !says(everyone, OWN_HEATING, true) && help !== undefined && (help === "open" || says(everyone, CO_AID, true) !== (help === "yes"));
}

/** A call without help that brings no allowance: once it's settled that there's no bill either. */
export function withoutIdleAid(options: BuildOptions, chat?: readonly ChatTurn[]): BuildOptions {
  const everyone = memberFacts(options);
  return options.program.slug === "us-co-snap" && says(everyone, CO_AID, true) && !older(everyone) && !says(everyone, OWN_HEATING, true) && !billOpen(options, chat) ? withFacts(options, { [CO_AID]: false }) : options;
}

/** The same household with these facts in place of what was stated for them. */
export function withFacts(options: BuildOptions, counted: Facts): BuildOptions {
  const { program, facts, members } = options;
  // A member's copy of a household fact would no longer be the same.
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(apart(program.slug, stated).rules).filter(([name]) => !Object.hasOwn(counted, name)));
  return { ...options, facts: { ...own(facts), ...counted }, members: members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** The three States' cases, for the table of facts that need another one (snap-needs.ts). */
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
    other: (options) => withFacts(options, { [NY_EXCESS]: false, [OWN_HEATING]: true }),
    answer: "withhold",
    says: EXCESS_HEAT,
    figure: FIGURE_WITH_EXCESS_HEAT,
  },
  ...(Object.entries(BILL_QUESTIONS) as Array<[keyof typeof BILL_QUESTIONS, string]>).map(([part, question]): Need => ({
    programs: ["us-co-snap"],
    open: (_everyone, chat, options) => hangsOnBill(options, chat) && billOpen(options, chat) === part,
    // With the allowance where the call has none, and without it where it has: also where it comes from a bill that the visitor hasn't spoken of.
    other: (options) => withFacts(options, [CO_AID, OWN_HEATING].some((name) => says(memberFacts(options), name, true)) ? { [CO_AID]: false, [OWN_HEATING]: false } : { [CO_AID]: true }),
    answer: "ask",
    kind: "energy_aid_missing",
    says: question,
    figure: figureAsks(question),
    hint: `After the user's next message call again with ${CO_AID} as the user said it, and with ${OWN_HEATING} true if they pay for heating or cooling, or false if they have said that they pay for neither. If they don't know, leave ${OWN_HEATING} out. If somebody is 60 or over or disabled, send snap_member_is_elderly_or_disabled true for that person.`,
  })),
  {
    programs: ["us-co-snap"],
    open: (_everyone, chat, options) => hangsOnHelp(options, chat),
    other: (options) => withFacts(options, { [CO_AID]: !says(memberFacts(options), CO_AID, true) }),
    answer: "ask",
    kind: "energy_aid_missing",
    says: LEAP_QUESTION,
    figure: figureAsks(LEAP_QUESTION),
    hint: `After the user's next message call again with ${CO_AID} true or false among the household's facts, as the user said it.`,
  },
];
