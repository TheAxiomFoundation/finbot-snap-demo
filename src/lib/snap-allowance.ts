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
 *   their own. Only the visitor's own "no" settles that. A household with
 *   somebody older or disabled is asked about the help if the visitor has
 *   spoken of it and the call doesn't say.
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
/** Who gets Colorado's allowance without a bill: 7 U.S.C. 2014(e)(6)(C). */
export const OWN_BILL_QUESTION =
  "Do you pay, or expect to pay, for heating or cooling apart from your rent or mortgage? I ask because an energy assistance payment of more than $20 a year, such as LEAP, brings Colorado's heating allowance by itself only if somebody in your household is 60 or over or disabled.";
export const LEAP_QUESTION = "In the last 12 months, did LEAP or a similar program pay more than $20 toward your household's heating or cooling?";
const figureAsks = (question: string) => `I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${question}`;
export const FIGURE_ASKS_OWN_BILL = figureAsks(OWN_BILL_QUESTION);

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

/** Somebody who can't say, and a bill that isn't in the rent. */
const UNSURE = /\b(do not|don't|did not|didn't) (know|understand)\b|\b(not|un) ?(sure|certain)\b|\bno (idea|clue)\b|\b(dunno|idk|maybe|perhaps)\b|\b(have|need) to (ask|check|look)\b/i;
const NOT_IN_RENT = /(\bnot|n't) (included|covered|part of|in)\b/i;
const IN_RENT = /\b(included|covered)\b|\b(in|with|part of) (my|our|the) rent\b|\brent (includes|covers)\b|\b(landlord|building|owner) (pays|covers|provides)\b/i;
/** What answers the app's question with a no. */
const NO_BILL = [/^\W*(no|nope|nah|neither|none|not)\b/i, /\b(do not|don't|does not|doesn't|never|no|not)\b[^.?!]*\b(pay\w*|bills?|separate\w*|heat\w*|cool\w*|utilit\w*)\b/i, /\b(only|just)\b[^.?!]*\b(rent|electric\w*|lights?)\b/i, IN_RENT];
/** What says it unasked: both heating and cooling, or all utilities. */
const BOTH = /\bheat\w*\b[^.?!]*\b(cool\w*|air[- ]condition\w*|a\/?c)\b|\b(cool\w*|air[- ]condition\w*|a\/?c)\b[^.?!]*\bheat\w*\b|\butilities\b/i;
const PAYS_NO = /\b(do not|don't|never) (have to )?pay\b|\bno (separate )?(bills?|heat\w*|cool\w*)\b/i;

/** Whether the visitor has said that there's no bill for heating or cooling: in reply to the app's question, or unasked. */
const saidNoBill = (chat: readonly ChatTurn[]) =>
  chat.some(({ role, text }, i) => {
    const words = text.replaceAll("\u2019", "'");
    const before = chat[i - 1];
    if (role !== "user") return false;
    if (before?.role === "assistant" && before.text.includes(OWN_BILL_QUESTION) && !UNSURE.test(words) && !NOT_IN_RENT.test(words) && NO_BILL.some((no) => no.test(words))) return true;
    return words.split(/(?<=[.?!\n])/).some((one) => BOTH.test(one) && (IN_RENT.test(one) || PAYS_NO.test(one)) && !UNSURE.test(one) && !NOT_IN_RENT.test(one));
  });
/** In a chat the visitor's own word counts, also if the call leaves it out. Without one the call's. */
const noBill = (everyone: readonly Facts[], chat?: readonly ChatTurn[]) => !says(everyone, OWN_HEATING, true) && (chat ? saidNoBill(chat) : says(everyone, OWN_HEATING, false));

/** Whether the visitor has spoken of help with energy costs in Colorado, and a call says nothing of it. */
const leavesAidOut = (everyone: readonly Facts[], chat: readonly ChatTurn[] = []) =>
  ![true, false].some((value) => says(everyone, CO_AID, value)) && chat.some(({ role, text }) => role === "user" && [/\bleap\b(?! years?\b)/i, ...AID_WORDS].some((words) => words.test(text)));
/** Whether the amount hangs on a bill, because the help brings no allowance by itself. Once the app has asked, a later
 *  call doesn't get round the question by what it says of the help: the answer settles the amount with and without it. */
const hangsOnBill = (everyone: readonly Facts[], chat: readonly ChatTurn[] = []) =>
  !older(everyone) && !says(everyone, OWN_HEATING, true) &&
  (says(everyone, CO_AID, true) || leavesAidOut(everyone, chat) || chat.some(({ role, text }) => role === "assistant" && text.includes(OWN_BILL_QUESTION)));

/** A call without help that brings no allowance: once the visitor has said that there's no bill either. */
export function withoutIdleAid(options: BuildOptions, chat?: readonly ChatTurn[]): BuildOptions {
  const everyone = memberFacts(options);
  return options.program.slug === "us-co-snap" && says(everyone, CO_AID, true) && !older(everyone) && noBill(everyone, chat) ? withFacts(options, { [CO_AID]: false }) : options;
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
  {
    programs: ["us-co-snap"],
    open: (everyone, chat) => hangsOnBill(everyone, chat) && !noBill(everyone, chat),
    other: (options) => withFacts(options, { [CO_AID]: !says(memberFacts(options), CO_AID, true) }),
    answer: "ask",
    kind: "energy_aid_missing",
    says: OWN_BILL_QUESTION,
    figure: FIGURE_ASKS_OWN_BILL,
    hint: `After the user's next message call again with ${CO_AID} as the user said it, and with ${OWN_HEATING} true if they pay for heating or cooling, or false if they have said that they don't. If they don't know, leave ${OWN_HEATING} out. If somebody is 60 or over or disabled, send snap_member_is_elderly_or_disabled true for that person.`,
  },
  {
    programs: ["us-co-snap"],
    open: (everyone, chat) => older(everyone) && !says(everyone, OWN_HEATING, true) && leavesAidOut(everyone, chat),
    other: (options) => withFacts(options, { [CO_AID]: true }),
    answer: "ask",
    kind: "energy_aid_missing",
    says: LEAP_QUESTION,
    figure: figureAsks(LEAP_QUESTION),
    hint: `After the user's next message call again with ${CO_AID} true or false among the household's facts.`,
  },
];
