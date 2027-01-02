/**
 * Questions on a household that only a ready answer settles (copy.ts): one of
 * its buttons, or the same sentence typed. A message or a call can raise one.
 * Until it's answered, no result goes out that turns on it, whatever a call
 * says. An answer is a fact of its household, also where a call leaves it out,
 * until a call says the opposite or the home changes. Somebody who has written
 * about it since can have said so too: then a call has to say it, or the
 * question goes out again.
 * A homeless household also stays so, and in the reply to an answer a call without
 * any age is for the same people. Nothing else is filled in: every call counts as it
 * stands.
 *
 * - Help with energy costs in Colorado (snap-allowance.ts).
 * - Homeless households in Colorado and New York. The standard amount for
 *   shelter needs costs in the month, or expected ones (10 CCR 2506-1,
 *   4.407.3(C); 18 NYCRR 387.12(f)(3)(vi)). A household without them keeps its
 *   utilities (7 CFR 273.9(d)(6)(ii) and (iii)), which the rules here leave out.
 *
 * In scripts and tests without a chat a call's own word counts, except on
 * energy costs.
 */
import { getProgram } from "./catalog";
import { BILL, CHOOSE, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, type ReadyQuestion } from "./copy";
import { benefitsIn, forFullMonth } from "./missing-number";
import type { BuildOptions, Facts } from "./request-builder";
import { CO_AID, coloradoEnergy, figureAsks, mentionsAid, namesAid, OWN_HEATING, repeat, withFacts } from "./snap-allowance";
import { isTableValue, memberFacts, statedAge, type ChatTurn, type Household, type HouseholdQuestion } from "./snap-household";
import { homeKey, homeLabel, householdSize, isAllotment, readResults, sameHome, Unchecked, withSettledFacts } from "./snap-members";
import type { Need } from "./snap-needs";

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
type Call = Household & { program: string; output?: string };
/** A question that the chat shows, with the call that raised it and its household, and under how many answers without a calculation it stood since. `figure`: the amount was given beside it. */
interface Asked { form: ReadyQuestion; call: Call; home: BuildOptions; shown: number; text: string; figure: boolean }
/** An answer and the household of its question. `waits`: there was no calculation yet. `first`: the call for it, in this reply. `over`: a call of this reply has said the opposite.
 *  `typed`: the visitor has written something else since. `told`: that can be on what the question asks. `figure`: as for the question. */
interface Said { form: ReadyQuestion; answer: string; home: BuildOptions; waits: boolean; first?: BuildOptions; over: boolean; typed: boolean; told: boolean; figure: boolean }
/** What the chat holds on these questions: whether somebody has spoken of help with energy costs, the households that are homeless, the answers, and the question that's open. */
export interface ReadyHistory { raised: boolean; homeless: BuildOptions[]; answers: Said[]; pending?: Asked }

const normalized = (text: string) => text.trim().replace(/\.$/, "").trim().replaceAll("\u2019", "'").replace(/\s+/g, " ").toLowerCase();
/** The ready answer that a reply is, or undefined. */
export const readyAnswer = (form: ReadyQuestion, text: string): string | undefined => readyAnswers(form).find((sentence) => normalized(sentence) === normalized(text));
const asksIn = (form: ReadyQuestion) => (form === PLACE_TO_STAY ? [CO, NY] : [CO]);

const [HOMELESS, COSTS, FREE, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_has_shelter_costs", "homeless_household_free_shelter_all_month", "household_shelter_costs_incurred"];
const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);
const paysRent = (call: Household) => memberFacts(call).some((own) => Number(own[RENT]) > 0);
/** What a call says of a household: State, size, every age, and all else that isn't the rules' own default. */
function stated(call: BuildOptions): string {
  const usual = new Map(Object.values(call.program.inputs).flat().map((slot) => [slot.name, String(slot.default)]));
  const everyone = memberFacts(call).map((own) => Object.entries(own).filter(([name, value]) => value != null && name !== "household_size" && String(value) !== usual.get(name)).map(([name, value]) => `${name}=${value}`).sort());
  return JSON.stringify([homeKey(call), ...everyone.map(String).sort()]);
}
/** The facts that an answer settles, and first the one that it's about. */
function factsOf({ form, answer }: Pick<Said, "form" | "answer">): Facts {
  const yes = answer === form.yes;
  if (form !== PLACE_TO_STAY) return { [form === BILL ? OWN_HEATING : CO_AID]: yes };
  return yes ? { [COSTS]: true, [FREE]: false } : { [COSTS]: false, [RENT]: 0 };
}
/** The word of a call on a fact, for anybody in it. */
const wordOf = (call: BuildOptions, name: string) => memberFacts(call).map((own) => own[name]).find((value) => value != null);
/** Words on the home and its costs, on help or on a change: who writes one of them can say that an answer is different now. */
const ABOUT = new RegExp(String.raw`\b(?:${[
  String.raw`home|house\b|flat|apartment|mov(?:e|ing)|rent|room|place|stay|live|living|landlord|mortgage|motel|hotel|shelter|couch`,
  String.raw`pay|paid|cost|bill|free|fees?\b|includ|heat|cooling|energy|utilit|electric|power|gas\b|fuel|propane|furnace|a\/?c\b|air condition|leap\b|liheap|ebt\b`,
  String.raw`any ?more\b|no longer|stop|ended|ends\b|chang|meant|mistake|wrong|sorry|actually`,
  // Somebody else with the same facts, or help that never came, also in Spanish.
  String.raw`same|help|never|mism[oa]|ayuda|nunca`,
].join("|")})`, "i");
/** Whether an answer stands beside a call of its household. What the call leaves out is as the answer says, or as the rules take it if the visitor has written about it since.
 *  As long as nothing was typed, the newest answer counts whatever its first call says, and a word that this call or the question's had already is nothing new.
 *  Once something was typed, an answer also ends with the first call that says the home is gone, or that there is one: all three questions are on the home and its costs.
 *  Before that, calls with a home and without one are two cases of one request. */
function stands(one: Said, call: BuildOptions, { homeless }: Pick<ReadyHistory, "homeless">, near?: Said): boolean {
  if (one.waits && !one.typed) return true;
  const lost = wordOf(call, HOMELESS);
  if (one.typed && typeof lost === "boolean" && lost !== homeless.some((home) => sameHome(home, one.home))) return false;
  const before = one.typed || !near ? [] : [near.home, ...(near.first ? [near.first] : [])];
  return Object.entries(factsOf(one)).every(([name, value]) => {
    const word = String(wordOf(call, name) ?? (one.told ? (typeof value === "boolean" ? false : 0) : value));
    return word === String(value) || before.some((earlier) => word === String(wordOf(earlier, name)));
  });
}
/** The answers that stand beside a call. `near`: the one that this reply is for, if the call is for its household. */
function taken(call: BuildOptions, history: ReadyHistory): { answers: Said[]; near?: Said } {
  if (mayHaveHome(call, history)) return { answers: [] };
  const near = history.answers.find((one) => (one.waits || one.first) && sameHome(one.home, call));
  const key = homeKey(near?.home ?? call);
  return { near, answers: history.answers.filter((one) => !one.over && homeKey(one.home) === key && stands(one, call, history, near)) };
}
/** A call that names no age, in the reply to an answer: with the ages of the answer's household, and who of them is 60 or over or disabled. They say who it is, so they aren't over.
 *  Once something else was typed, it can be for somebody else. */
function withAges(call: BuildOptions, near?: Said): BuildOptions {
  if (!near || near.typed || memberFacts(call).some((own) => statedAge(own) !== null)) return call;
  const ages = (own: Facts = {}) => Object.fromEntries(Object.entries(own).filter(([name, value]) => name === "snap_member_is_elderly_or_disabled" || statedAge({ [name]: value }) !== null));
  const members = (near.home.members ?? []).map(({ facts }, i) => ({ ...call.members?.[i], facts: { ...ages(facts), ...call.members?.[i]?.facts } }));
  return { ...call, facts: { ...ages(near.home.facts), ...call.facts }, members: members.length > 0 ? members : call.members };
}
/** What the chat holds after a call that calculated something: who is homeless, and the answers. Each ends with a call that says the opposite. */
export function afterCall(history: ReadyHistory, call: BuildOptions): ReadyHistory {
  const { answers, near } = taken(call, history);
  const word = asksIn(PLACE_TO_STAY).includes(call.program.slug) ? wordOf(call, HOMELESS) : undefined;
  const household = near?.home ?? call;
  return {
    ...history,
    homeless: word === false ? history.homeless.filter((home) => !sameHome(home, household)) : word === true ? [...history.homeless, household] : history.homeless,
    answers: history.answers.flatMap((one) => {
      const over = !answers.includes(one);
      // A call that says it once more settles what was written about it before.
      const told = one.told && wordOf(call, Object.keys(factsOf(one))[0]) === undefined;
      if (one === near) return [{ ...one, waits: false, first: one.first ?? call, over, told }];
      return !over ? [{ ...one, told }] : homeKey(one.home) === homeKey(household) ? [] : [one];
    }),
  };
}

/** Whether a call says nothing on homelessness of a household that the chat knows as homeless. */
const leavesOut = (options: BuildOptions, { homeless }: Pick<ReadyHistory, "homeless">) =>
  !memberFacts(options).some((own) => typeof own[HOMELESS] === "boolean") && homeless.some((call) => sameHome(call, options));
/** Whether that call names a rent: then the household can have a home now. */
const mayHaveHome = (options: BuildOptions, history: Pick<ReadyHistory, "homeless">) => leavesOut(options, history) && paysRent(options);
/** A call for a full month. A household that's homeless stays so in a call that leaves it out. */
function asKnown(given: BuildOptions, history?: Pick<ReadyHistory, "homeless">) {
  const { options, named } = forFullMonth(given);
  return { options: history && leavesOut(options, history) && !mayHaveHome(options, history) ? withFacts(options, { [HOMELESS]: true }) : options, named };
}
/** The question for the assistant where a call names a rent for a household that was homeless, or null. */
export const stillHomeless = (options: BuildOptions, history?: ReadyHistory): HouseholdQuestion | null =>
  history && mayHaveHome(options, history) ? {
    error: "Is your household still homeless?", kind: "household_facts_missing", program: options.program.slug,
    hint: `Nothing was calculated. If the user has said it, call again at once with \`${HOMELESS}\` true or false. A household that rents a home is no longer homeless. Otherwise the app puts this question to the user: don't answer it yourself, and wait.`,
  } : null;

const PERSON = "(?:my|our|a) (?:friend|neighbor|roommate|colleague|co-?worker|sister|brother|mother|father|mom|dad|daughter|son|parent|grand\\w+|cousin|aunt|uncle|niece|nephew|client)";
/** Somebody else, of whom no answer says anything, also with the same facts. Who only helps with the rent isn't one. */
const SOMEBODY_ELSE = new RegExp([
  String.raw`\b(?:another|different|new|second|separate) (?:household|family|case|applicant|person)\b`, String.raw`\b(?:for|about) (?:someone|somebody) else\b`,
  String.raw`(?<!\bpa(?:y|ys|id|ying) )\b(?:for|about|do|does|would|could|can) ${PERSON}\b`, String.raw`(?:^|[.?!]\s*)(?:and|now) ${PERSON}\b`,
  String.raw`\b${PERSON}(?:'s| is)? (?:also|another|homeless|\d+|appl(?:y|ies|ied)|wants?|lives (?:alone|in))\b`,
].join("|"), "i");
/** The way back from there. Two households of the same size and ages have one place for their answers. */
const BACK = /\bback to (?:me|us|my|our)\b|\bother (?:household|family|case|person)\b/i;

const OPEN = ["fact_missing", "energy_aid_missing", "member_cannot_get_snap", "snap_not_determined"];
/** Whether a call says something of its household. One that calculated nothing, for the assistant to correct, doesn't, and neither does one for a table value. */
export function counts(call: { program: string; output?: string }, result: unknown): boolean {
  const { error, kind, figure_only } = (result ?? {}) as { error?: string; kind?: string; figure_only?: true };
  const program = getProgram(call.program);
  return !!program && !(call.output && isTableValue(program, call.output)) && (!error || !!figure_only || OPEN.includes(kind ?? ""));
}

/** Reads it from the chat. Only a question that was shown takes the next reply, for the call that raised it. */
export function readyHistory(chat: readonly ChatTurn[]): ReadyHistory {
  let now: ReadyHistory = { raised: false, homeless: [], answers: [] };
  let pending: Asked | undefined;
  /** The question of the newest answer. As long as that one waits, another answer can take its place. */
  let chosen: Asked | undefined;
  let calls: Array<{ call: Call; result: unknown; home: BuildOptions }> = [];
  const known = (home: BuildOptions) => asKnown(withSettledFacts(home), now).options;
  for (const turn of chat) {
    if (turn.role === "user") {
      calls = [];
      now.raised ||= mentionsAid(turn.text);
      const open = pending ?? (now.answers.some(({ waits }) => waits) ? chosen : undefined);
      const answer = open && readyAnswer(open.form, turn.text);
      now.answers = now.answers.filter(({ over }) => !over).map((one) => ({ ...one, first: undefined, typed: one.typed || answer === undefined, told: one.told || (answer === undefined && ABOUT.test(turn.text)) }));
      if (open && answer !== undefined) {
        const { form, home, figure } = open;
        // Only the newest answer waits. The others of this household are facts of it, and stay.
        now.answers = [...now.answers.filter((one) => !one.waits && !(one.form === form && homeKey(one.home) === homeKey(home))), { form, answer, home, waits: true, over: false, typed: false, told: false, figure }];
        [chosen, pending] = [open, undefined];
      } else if (SOMEBODY_ELSE.test(turn.text) || (BACK.test(turn.text) && new Set(now.answers.map(({ home }) => homeKey(home))).size < 2)) {
        [now.answers, now.homeless, pending] = [[], [], undefined];
      }
      continue;
    }
    for (const one of turn.calls ?? []) {
      const call = (one.args ?? {}) as Call, program = getProgram(call.program);
      now.raised ||= namesAid(call);
      if (!program) continue;
      const options: BuildOptions = { ...call, program };
      // A call that leaves out the ages is for the household of the answer before it.
      calls.push({ call, result: one.result, home: taken(options, now).near?.home ?? options });
      if (!counts(call, one.result)) continue;
      now = afterCall(now, options);
      // An amount that was calculated later ends the question on the facts before.
      if (benefitsIn(one.result).length > 0) pending = undefined;
    }
    const form = readyQuestion(turn.text);
    if (!form) continue;
    now.raised ||= form === HELP || form === BILL;
    const line = turn.text.split("\n\n").find((words) => words.includes(form.question))!;
    const asking = calls.flatMap(({ call, home, result }) => {
      const reply = result as { error?: string; figure_only?: true; extra_outputs_errors?: { error?: string; figure_only?: true }[] };
      const item = asksIn(form).includes(call.program) && [reply, ...(reply?.extra_outputs_errors ?? [])].find((one) => one?.error?.includes(form.question));
      return item ? [{ call, home, figure: !!item.figure_only && calls.some((one) => benefitsIn(one.result).length > 0) }] : [];
    });
    if (asking.length === 0) {
      if (pending) pending = pending.form === form ? { ...pending, shown: pending.shown + 1 } : undefined;
      continue;
    }
    // A new question ends an answer that nothing was calculated with.
    now.answers = now.answers.filter(({ waits }) => !waits);
    const labeled = asking.filter(({ call }) => line.startsWith(`${homeLabel(call)} — `));
    const homes = new Map((labeled.length ? labeled : asking).map((one) => [homeKey(one.call), one]));
    const [one] = homes.values();
    // The same question on the same facts counts on. With other facts it starts anew.
    const before = pending?.form === form && stated(known(pending.home)) === stated(known(one.home)) ? pending.shown : 0;
    pending = homes.size === 1 ? { form, ...one, figure: asking.every(({ figure }) => figure), shown: before, text: `${homeLabel(one.call)} — ${CHOOSE} ${form.question}` } : undefined;
    if (form === PLACE_TO_STAY) now.homeless = [...now.homeless, ...[...homes.values()].map(({ home }) => home)];
  }
  return { ...now, pending };
}

interface Settled { options: BuildOptions; ready: Need[] }

const UTILITIES = /utility|telephone|heating_or_cooling|heap|leap/;
/** A homeless household's utilities and nothing else. */
const utilitiesOnly = (options: BuildOptions) => withFacts(options, { [HOMELESS]: false, [RENT]: 0 });
const LEFT_OUT = "This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so";
const withUtilities = (office: string) => `${LEFT_OUT} no amount is given here. Your ${office} can tell you the amount.`;
export const UTILITIES_CO = withUtilities("county");
export const UTILITIES_NY = withUtilities("local SNAP office");
export const FIGURE_UTILITIES = `${LEFT_OUT} the figures that rest on them, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.`;

/** New York's fixed deduction for the shelter of a homeless household comes off whole (7 CFR 273.10(e)(1)(i)(G) and (H)).
 *  The rules here count it as a shelter cost, so nothing is given that rests on it, also where both come to one amount. */
const NO_DEDUCTION = "Axiom can't work out New York's standard shelter deduction for homeless households yet";
export const NY_SHELTER = `${NO_DEDUCTION}. Your local SNAP office can tell you how much SNAP you can get.`;
export const FIGURE_NY_SHELTER = `${NO_DEDUCTION}, so the figures that rest on it are left out here. The amount of SNAP is the same either way.`;
const ON_SHELTER = /^(?:ny_)?snap_(?:.*shelter_(?:cost|deduction|expenses)|net_(?:monthly_)?income(?:$|_for|_exceeds|_before|_pre)|household_food_contribution|standard_(?:net_)?income_eligible)/;
const [NO_LIMIT, MONTH, MOST, GROSS, NET] = ["snap_income_limit_exemption_for_categorically_eligible_household", "snap_monthly_allotment", "snap_maximum_allotment", "snap_standard_gross_income_eligible", "snap_standard_net_income_eligible"];
/** What rests on that deduction. The amount and the verdict don't for a household that gets the most without it, or that can't get SNAP for another reason
 *  than its net income. The verdict doesn't for one or two people without an income limit either. */
const withoutDeduction = (unpaid: Facts) => async (options: BuildOptions): Promise<ReadonlySet<string>> => {
  const read = [MONTH, MOST, NO_LIMIT, "snap_eligible", GROSS, NET];
  const now = (await readResults(withFacts(options, unpaid), read))?.values;
  const most = typeof now?.[MONTH] === "number" && now[MONTH] === now[MOST];
  const barred = now?.snap_eligible === "not_holds" && (now[GROSS] === "not_holds" || now[NET] === "holds");
  const settled = most || barred || (now?.[NO_LIMIT] === "holds" && (householdSize(options) ?? 3) < 3);
  const names = options.program.outputs.filter(({ name }) => (!most && !(barred && name === "snap_benefit") && isAllotment(options.program, name)) || (!settled && name === "snap_eligible") || ON_SHELTER.test(name)).map(({ name }) => name);
  return read.every((name) => now?.[name] !== undefined) ? new Set(names) : new Unchecked(names);
};

/** Whether a homeless household pays for a place to stay. In a chat a rent in the call doesn't say so either. `energy` is a question that can still bring it an allowance. */
function placeToStay(options: BuildOptions, energy: readonly Need[], inChat: boolean, said?: string): Settled {
  const { slug } = options.program;
  const everyone = memberFacts(options);
  if (!asksIn(PLACE_TO_STAY).includes(slug) || !says(everyone, HOMELESS, true)) return { options, ready: [] };
  const paying: Facts = { [HOMELESS]: true, [COSTS]: true, [FREE]: false };
  const unpaid: Facts = { [HOMELESS]: true, [COSTS]: false, ...(said && { [RENT]: 0 }) };
  const stands = !inChat && (says(everyone, COSTS, true) || says(everyone, COSTS, false) || everyone.some((own) => Number(own[RENT]) > 0));
  // Without an answer the calculation goes by the call, and is compared with the other answer.
  const pays = said ? said === PLACE_TO_STAY.yes : says(everyone, COSTS, true) && !says(everyone, FREE, true);
  const settled = stands ? options : withFacts(options, pays ? paying : unpaid);
  const fixed = slug === NY && !says(everyone, "verified_higher_homeless_shelter_costs", true) ? withoutDeduction(unpaid) : undefined;
  if (!stands && !said) {
    const question: Need = {
      programs: [slug], open: () => true,
      ...(fixed ? { turns: fixed } : { other: (one) => withFacts(one, pays ? unpaid : paying), between: utilitiesOnly }),
      answer: "ask", says: PLACE_TO_STAY.question, figure: figureAsks(PLACE_TO_STAY.question), hint: `${repeat(COSTS)} If they aren't homeless, send \`${HOMELESS}\` false.`,
    };
    return { options: settled, ready: [question] };
  }
  const now = memberFacts(settled);
  if (!says(now, COSTS, false) && !says(now, FREE, true)) {
    return { options: settled, ready: fixed ? [{ programs: [NY], open: () => true, answer: "withhold", says: NY_SHELTER, figure: FIGURE_NY_SHELTER, turns: fixed }] : [] };
  }
  const held: Need = { programs: [slug], open: () => true, other: utilitiesOnly, answer: "withhold", says: slug === CO ? UTILITIES_CO : UTILITIES_NY, figure: FIGURE_UTILITIES };
  const utilities = now.some((own) => Object.entries(own).some(([name, value]) => value === true && UTILITIES.test(name)));
  // Utilities are shelter costs as well, so the standard amount can be open to them.
  return { options: settled, ready: utilities ? [held, { ...held, other: (one) => withFacts(one, { [COSTS]: true }) }] : energy.length > 0 ? [held] : [] };
}

/** A call for a full month with what the ready answers say, and the questions that are still open, in the order in which they're asked.
 *  `named`: it named the month of the application, or its day. */
export function settle(given: BuildOptions, history?: ReadyHistory): Settled & { named: boolean } {
  const { answers, near }: ReturnType<typeof taken> = history ? taken(given, history) : { answers: [] };
  const call = withAges(given, near);
  const answerTo = (form: ReadyQuestion) => answers.find((one) => one.form === form)?.answer;
  const month = asKnown(withSettledFacts(call), history);
  const { options, energy } = coloradoEnergy(month.options, !!history?.raised, answerTo);
  const help = energy ? [energy] : [];
  const place = placeToStay(options, help, !!history, answerTo(PLACE_TO_STAY));
  return { options: place.options, ready: [...place.ready, ...help], named: month.named };
}
