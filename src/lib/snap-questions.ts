/**
 * Questions on a household that only a ready answer settles (copy.ts): one of
 * its buttons, or the same sentence typed. A message or a call can raise one.
 * Until it's answered, no result goes out that turns on it, whatever a call
 * says.
 *
 * - Help with energy costs in Colorado (snap-allowance.ts).
 * - Homeless households in Colorado and New York. The standard amount for
 *   shelter needs costs in the month, or expected ones (10 CCR 2506-1,
 *   4.407.3(C); 18 NYCRR 387.12(f)(3)(vi)). A household without them keeps its
 *   utilities (7 CFR 273.9(d)(6)(ii) and (iii)), which the rules here leave out.
 * - The month of the application in Colorado: it has a part of a month's SNAP,
 *   from the day of the application on (10 CCR 2506-1, 4.207.2(C)).
 *
 * In scripts and tests without a chat a call's own word counts, except on
 * energy costs.
 */
import { BILL, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, WHICH_MONTH, type ReadyQuestion } from "./copy";
import { appliesLater, COLORADO } from "./missing-number";
import type { BuildOptions, Facts } from "./request-builder";
import { coloradoEnergy, figureAsks, mentionsAid, namesAid, withFacts } from "./snap-allowance";
import { memberFacts, type ChatTurn, type Household } from "./snap-household";
import { homeKey, homeLabel, readResults } from "./snap-members";
import type { Need } from "./snap-needs";

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
type Call = Household & { program: string };
const normalized = (text: string) => text.trim().replace(/\.$/, "").trim().replaceAll("\u2019", "'").replace(/\s+/g, " ").toLowerCase();
/** The ready answer that a reply is, or undefined. */
export const readyAnswer = (form: ReadyQuestion, text: string): string | undefined => readyAnswers(form).find((sentence) => normalized(sentence) === normalized(text));
const asksIn = (form: ReadyQuestion) => (form === PLACE_TO_STAY ? [CO, NY] : [CO]);

/** The next question can be about another month than the last one. */
const MONTHS = /\b(appl(y|ied|ying|ication)|(first|full|whole|partial|this|that|next) month|prorat\w*|part of)\b/i;

/** A core tool call can precede the assistant's text in a separate message.
 * Only the question actually shown binds the next reply to that call. */
export function readyHistory(chat: readonly ChatTurn[]) {
  const answers = new Map<string, Map<ReadyQuestion, string>>();
  /** Somebody has spoken of help with energy costs. */
  let raised = false;
  let pending: { form: ReadyQuestion; key: string; text: string } | undefined;
  /** What the last message of the chat answered. */
  let latest: { form: ReadyQuestion; key: string } | undefined;
  let calls: NonNullable<ChatTurn["calls"]> = [];
  for (const [index, turn] of chat.entries()) {
    latest = undefined;
    if (turn.role === "user") {
      raised ||= mentionsAid(turn.text);
      // A retraction can reopen the last household's form. It supplies no fact.
      if (!pending && /\b(sorry|correction|actually|mistake|wrong|take that back|change (my|our) answer)\b/i.test(turn.text)) {
        const homes = new Set(calls.flatMap(({ args }) => args ? [homeKey(args as Call)] : []));
        const [home] = homes;
        const next = chat[index + 1];
        if (homes.size === 1 && (!next || next.calls?.some(({ args }) => args && homeKey(args as Call) === home))) answers.delete(home);
      }
      const answer = pending && readyAnswer(pending.form, turn.text);
      if (answer === undefined && MONTHS.test(turn.text)) for (const own of answers.values()) own.delete(WHICH_MONTH);
      calls = [];
      if (pending && answer !== undefined) {
        const { form, key } = pending;
        const own = answers.get(key) ?? new Map();
        answers.set(key, own.set(form, answer));
        latest = { form, key };
        pending = undefined;
      }
      continue;
    }
    calls = [...calls, ...(turn.calls ?? [])];
    raised ||= calls.some(({ args }) => namesAid((args ?? {}) as Household));
    const form = readyQuestion(turn.text);
    if (!form) {
      if (turn.text) pending = undefined;
      continue;
    }
    raised ||= form === HELP || form === BILL;
    const question = turn.text.split("\n\n").find((line) => line.includes(form.question))!;
    const labeled = calls.filter(({ args }) => args && question.startsWith(`${homeLabel(args as Call)} — `));
    const keys = new Map((labeled.length ? labeled : calls).flatMap(({ args, result }) => {
      const call = args as Call;
      const reply = result as { error?: string; extra_outputs_errors?: { error?: string }[] };
      const matches = [reply, ...(reply?.extra_outputs_errors ?? [])].some((item) => item?.error?.includes(form.question) && question.includes(item.error));
      return asksIn(form).includes(call?.program) && matches ? [[homeKey(call), homeLabel(call)] as const] : [];
    }));
    if (keys.size === 1) {
      const [[key, label]] = keys;
      pending = { form, key, text: `${label} — ${form.question}` };
    } else if (keys.size || pending?.form !== form) pending = undefined;
  }
  return { raised, answers, pending, latest };
}
export type ReadyHistory = ReturnType<typeof readyHistory>;

const REPEAT = "After the next message repeat this call with the same household, including everyone's ages. The app reads the chosen answer.";
const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);
interface Settled { options: BuildOptions; ready: Need[] }
/** A household's answer to a question, and whether it's the chat's last message: then it goes for a call that leaves out what raised the question. */
const answerOf = (options: BuildOptions, form: ReadyQuestion, history?: ReadyHistory) => {
  const key = homeKey(options);
  return { said: history?.answers.get(key)?.get(form), last: history?.latest?.form === form && history.latest.key === key };
};

const [HOMELESS, COSTS, FREE, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_has_shelter_costs", "homeless_household_free_shelter_all_month", "household_shelter_costs_incurred"];
const UTILITIES = /utility|telephone|heating_or_cooling|heap|leap/;
/** A homeless household's utilities and nothing else. */
const utilitiesOnly = (options: BuildOptions) => withFacts(options, { [HOMELESS]: false, [RENT]: 0 });
const LEFT_OUT = "This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so";
const withUtilities = (office: string) => `${LEFT_OUT} no amount is given here. Your ${office} can tell you the amount.`;
export const UTILITIES_CO = withUtilities("county");
export const UTILITIES_NY = withUtilities("local SNAP office");
export const FIGURE_UTILITIES = `${LEFT_OUT} the figures that rest on them, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.`;

/** Whether a homeless household pays for a place to stay. In a chat a rent in the call doesn't say so either. `energy` is a question that can still bring it an allowance. */
function placeToStay(options: BuildOptions, energy: readonly Need[], history?: ReadyHistory): Settled {
  const { slug } = options.program;
  const everyone = memberFacts(options);
  const { said, last } = answerOf(options, PLACE_TO_STAY, history);
  const homeless = says(everyone, HOMELESS, true) || (last && !says(everyone, HOMELESS, false));
  if (!asksIn(PLACE_TO_STAY).includes(slug) || !homeless) return { options, ready: [] };
  const paying: Facts = { [HOMELESS]: true, [COSTS]: true, [FREE]: false };
  const unpaid: Facts = { [HOMELESS]: true, [COSTS]: false, ...(said && { [RENT]: 0 }) };
  const stands = !history && (says(everyone, COSTS, true) || says(everyone, COSTS, false) || everyone.some((own) => Number(own[RENT]) > 0));
  // Without an answer the calculation goes by the call, and is compared with the other answer.
  const pays = said ? said === PLACE_TO_STAY.yes : says(everyone, COSTS, true) && !says(everyone, FREE, true);
  const settled = stands ? options : withFacts(options, pays ? paying : unpaid);
  if (!stands && !said) {
    const question: Need = {
      programs: [slug], open: () => true,
      other: (one) => withFacts(one, pays ? unpaid : paying), between: utilitiesOnly,
      answer: "ask", alone: true, says: PLACE_TO_STAY.question, figure: figureAsks(PLACE_TO_STAY.question), hint: REPEAT,
    };
    return { options: settled, ready: [question] };
  }
  const now = memberFacts(settled);
  if (!says(now, COSTS, false) && !says(now, FREE, true)) return { options: settled, ready: [] };
  const held: Need = { programs: [slug], open: () => true, other: utilitiesOnly, answer: "withhold", says: slug === CO ? UTILITIES_CO : UTILITIES_NY, figure: FIGURE_UTILITIES };
  const utilities = now.some((own) => Object.entries(own).some(([name, value]) => value === true && UTILITIES.test(name)));
  // Utilities are shelter costs as well, so the standard amount can be open to them.
  return { options: settled, ready: utilities ? [held, { ...held, other: (one) => withFacts(one, { [COSTS]: true }) }] : energy.length > 0 ? [held] : [] };
}

const without = (options: BuildOptions, names: readonly string[]): BuildOptions => {
  const own = (stated: Facts = {}) => Object.fromEntries(Object.entries(stated).filter(([name]) => !names.includes(name)));
  return { ...options, facts: own(options.facts), members: options.members?.map((member) => ({ ...member, facts: own(member.facts) })) };
};
/** The same call for a full month: who can get SNAP in Colorado doesn't turn on the month, and the $0 that the rules give for a first one says nothing. */
export const forFullMonth = (options: BuildOptions) => (options.program.slug === CO && says(memberFacts(options), COLORADO.flag, true) ? withFacts(options, { [COLORADO.flag]: false }) : options);

/** Which month a question is about, once a call has a day of application after the first or says that it's the month of the application. */
function whichMonth(options: BuildOptions, history?: ReadyHistory): Settled {
  if (options.program.slug !== CO) return { options, ready: [] };
  const { flag, day, date, month } = COLORADO;
  const everyone = memberFacts(options);
  const { said, last } = answerOf(options, WHICH_MONTH, history);
  const raised = says(everyone, flag, true) || everyone.some(appliesLater) || last;
  if (!raised || (!history && (says(everyone, flag, true) || says(everyone, flag, false)))) return { options, ready: [] };
  // A day that the call gives is no part of a ready answer.
  if (said) return { options: withFacts(without(options, [flag, day, date]), { [flag]: said !== WHICH_MONTH.full, ...(said === WHICH_MONTH.first && { [day]: 1 }) }), ready: [] };
  const question: Need = {
    programs: [CO], open: () => true,
    // Who can't get SNAP has $0 in any month.
    turns: async (one) => new Set((await readResults(one, ["snap_eligible"]))?.values.snap_eligible === "holds" ? month : []),
    answer: "ask", alone: true, says: WHICH_MONTH.question, hint: REPEAT,
  };
  return { options: withFacts(options, { [flag]: false }), ready: [question] };
}

/** A call with what the ready answers say, and the questions that are still open, in the order in which they're asked. */
export function settle(given: BuildOptions, history?: ReadyHistory): Settled {
  const month = whichMonth(given, history);
  const { options, energy } = coloradoEnergy(month.options, history ?? readyHistory([]));
  const help = energy ? [energy] : [];
  const place = placeToStay(options, help, history);
  return { options: place.options, ready: [...month.ready, ...place.ready, ...help] };
}
