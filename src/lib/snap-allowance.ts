/**
 * SNAP results that turn on a heating allowance which the rules here can't
 * settle.
 *
 * - California counts its full utility allowance for a household with somebody
 *   60 or over or disabled that got energy assistance, also with heat in the
 *   rent. No rule here reads the assistance, so the app asks for it.
 * - New York's rules here count no allowance for a household that pays only for
 *   excess heating or cooling. In public housing it counts.
 * - In Colorado a mention opens the comparison. Only the household's
 *   answers to the displayed questions supply facts to the calculation.
 */
import { BILL, HELP, energyQuestion } from "./copy";
import { homeKey, homeLabel } from "./snap-members";
import type { BuildOptions, Facts } from "./request-builder";
import { ENERGY_AID } from "./snap-added-facts";
import { memberFacts, type ChatTurn, type Household } from "./snap-household";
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

// A reason to compare, never a yes or a no. EBT and the expense can come in either order.
export function mentionsAid(text: string): boolean {
  if (/\b(l[. -]?e[. -]?a[. -]?p(?! years?\b)|l[. -]?i[. -]?h[. -]?e[. -]?a[. -]?p|heap|e(?:nergy)?[ -]?ebt|energy (?:electronic )?benefits?|heat and eat)\b/i.test(text)) return true;
  return /\b(heat\w*|cool\w*|energy|utilit\w*|electric\w*|power|gas|fuel|propane|furnace|xcel|winter fuel|air conditioning|a\/?c)\b/i.test(text)
    && /\b(ebt|help\w*|assist\w*|aid|support|subsid\w*|credits?|grant\w*|program\w*|rebate\w*|discount\w*|voucher\w*|relief|applied|covered by|paid (?:for (?:me|us)|by)|(?:county|state|they|program) (?:pays?|paid|covers?)|(?:got|received) (?:a )?(?:payment|\$[\d,.]+ (?:for|toward)))\b/i.test(text);
}
type Call = Household & { program: string };
const named = (call: Household) => [call.facts, ...(call.members ?? []).map((m) => m.facts)]
  .some((facts) => facts && (Object.hasOwn(facts, CO_AID) || Object.hasOwn(facts, ENERGY_AID)));
const normalized = (text: string) => text.trim().replace(/\.$/, "").trim().replace(/\s+/g, " ").toLowerCase();
export function readyAnswer(form: typeof BILL, text: string): boolean | undefined {
  const reply = normalized(text);
  return reply === normalized(form.yes) ? true : reply === normalized(form.no) ? false : undefined;
}

/** A core tool call can precede the assistant's text in a separate message.
 * Only the question actually shown binds the next reply to that call. */
export function energyHistory(chat: readonly ChatTurn[]) {
  const answers = new Map<string, Map<typeof BILL, boolean>>();
  let raised = false;
  let pending: { form: typeof BILL; key: string; text: string } | undefined;
  let calls: NonNullable<ChatTurn["calls"]> = [];
  for (const [index, turn] of chat.entries()) {
    if (turn.role === "user") {
      raised ||= mentionsAid(turn.text);
      // A retraction can reopen the last household's form. It supplies no fact.
      if (!pending && /\b(sorry|correction|actually|mistake|wrong|take that back|change (my|our) answer)\b/i.test(turn.text)) {
        const homes = new Set(calls.flatMap(({ args }) => args ? [homeKey(args as Call)] : []));
        const [home] = homes;
        const next = chat[index + 1];
        if (homes.size === 1 && (!next || next.calls?.some(({ args }) => args && homeKey(args as Call) === home))) answers.delete(home);
      }
      calls = [];
      if (!pending) continue;
      const { form, key } = pending;
      const answer = readyAnswer(form, turn.text);
      if (answer !== undefined) {
        const own = answers.get(key) ?? new Map();
        answers.set(key, own.set(form, answer));
        pending = undefined;
      }
      continue;
    }
    calls = [...calls, ...(turn.calls ?? [])];
    raised ||= calls.some(({ args }) => named((args ?? {}) as Household));
    const form = energyQuestion(turn.text);
    if (!form) {
      if (turn.text) pending = undefined;
      continue;
    }
    raised = true;
    const question = turn.text.split("\n\n").find((line) => line.includes(form.question))!;
    const labeled = calls.filter(({ args }) => args && question.startsWith(`${homeLabel(args as Call)} — `));
    const keys = new Map((labeled.length ? labeled : calls).flatMap(({ args, result }) => {
      const call = args as Call;
      const reply = result as { error?: string; extra_outputs_errors?: { error?: string }[] };
      const matches = [reply, ...(reply?.extra_outputs_errors ?? [])].some((item) => item?.error?.includes(form.question) && question.includes(item.error));
      return call?.program === "us-co-snap" && matches ? [[homeKey(call), homeLabel(call)] as const] : [];
    }));
    if (keys.size === 1) {
      const [[key, label]] = keys;
      pending = { form, key, text: `${label} — ${form.question}` };
    } else if (keys.size || pending?.form !== form) pending = undefined;
  }
  return { raised, answers, pending };
}

/** Aid alone can change the allowance only for a qualifying member. Otherwise
 * the bill decides. Compare with and without the allowance before asking. */
export function coloradoEnergy(options: BuildOptions, history: ReturnType<typeof energyHistory>): { options: BuildOptions; energy?: Need } {
  if (options.program.slug !== "us-co-snap") return { options };
  history.raised ||= named(options);
  if (!history.raised) return { options };
  const own = history.answers.get(homeKey(options));
  const aid = older(memberFacts(options)) ? own?.get(HELP) : false;
  const bill = own?.get(BILL);
  const form = aid === undefined && !bill ? HELP : bill === undefined && !aid ? BILL : undefined;
  const settled = withFacts(options, { [CO_AID]: aid === true, [OWN_HEATING]: bill === true });
  if (!form) return { options: settled };
  return {
    options: settled,
    energy: {
      programs: ["us-co-snap"], open: () => true,
      other: (one) => withFacts(one, { [form === HELP ? CO_AID : OWN_HEATING]: true }),
      answer: "ask", kind: "energy_aid_missing", says: form.question, figure: figureAsks(form.question),
      hint: "After the next message repeat this call with the same household, including everyone's ages. The app reads the chosen answer.",
    },
  };
}

/** The same household with these facts in place of what was stated for them. */
export function withFacts(options: BuildOptions, counted: Facts): BuildOptions {
  const { facts, members } = options;
  // A member's copy of a household fact would no longer be the same.
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(stated).filter(([name]) => !Object.hasOwn(counted, name)));
  return { ...options, facts: { ...own(facts), ...counted }, members: members?.map((member) => ({ ...member, facts: own(member.facts) })) };
}

/** California and New York, for the table of facts that need another one (snap-needs.ts). */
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
];
