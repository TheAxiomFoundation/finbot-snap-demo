/**
 * Questions on a household that only a ready answer settles (copy.ts): one of
 * its buttons, or the same sentence typed. A message or a call can raise one.
 * Until it's answered, no result goes out that turns on it, whatever a call
 * says. The newest answer waits for the first calculation of its household, which
 * is one of the question's facts with the call's on top. After that it holds for the
 * same facts only: if anything but the income is missing, new or different, the
 * answer included, the question goes out again.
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
import { FEDERAL_WAGE, GENERAL_WAGE, type BuildOptions, type Facts } from "./request-builder";
import { CO_AID, coloradoEnergy, figureAsks, mentionsAid, namesAid, OWN_HEATING, repeat, withFacts } from "./snap-allowance";
import { isTableValue, memberFacts, statedAge, type ChatTurn, type Household, type HouseholdQuestion } from "./snap-household";
import { homeKey, homeLabel, householdSize, isAllotment, readResults, sameHome, Unchecked, withSettledFacts } from "./snap-members";
import type { Need } from "./snap-needs";

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
type Call = Household & { program: string; output?: string };
/** A question that the chat shows, with the call that raised it and the household that was calculated for it, and under how many answers without a calculation it stood since. `figure`: the amount was given beside it. */
interface Asked { form: ReadyQuestion; call: Call; home: BuildOptions; shown: number; text: string; figure: boolean }
/** An answer and its household: the facts of the question's call, from the first calculation on with that one's on top. `settles`: what this answer and the others of that calculation say in place of them.
 *  `waits`: there was no calculation yet. `spoken`: the visitor has written something else since. `first`: the call for the calculation, in the rest of its reply.
 *  `figure`: the amount was given beside the question. */
interface Said { form: ReadyQuestion; answer: string; home: BuildOptions; settles: Facts; waits: boolean; spoken?: boolean; first?: BuildOptions; figure?: boolean }
/** What the chat holds on these questions: whether somebody has spoken of help with energy costs, the households that are homeless, the answers, and the question that's open. */
export interface ReadyHistory { raised: boolean; homeless: BuildOptions[]; answers: Said[]; pending?: Asked }

const normalized = (text: string) => text.trim().replace(/\.$/, "").trim().replaceAll("\u2019", "'").replace(/\s+/g, " ").toLowerCase();
/** The ready answer that a reply is, or undefined. */
export const readyAnswer = (form: ReadyQuestion, text: string): string | undefined => readyAnswers(form).find((sentence) => normalized(sentence) === normalized(text));
const asksIn = (form: ReadyQuestion) => (form === PLACE_TO_STAY ? [CO, NY] : [CO]);

const [HOMELESS, COSTS, FREE, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_has_shelter_costs", "homeless_household_free_shelter_all_month", "household_shelter_costs_incurred"];
const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);
const paysRent = (call: Household) => memberFacts(call).some((own) => Number(own[RENT]) > 0);
/** Income, and what goes by it. Another one leaves an answer as it is. */
const INCOME = [
  "snap_countable_earned_income", "snap_gross_monthly_earned_income", "snap_total_monthly_unearned_income", "snap_income_exclusions", "household_has_earned_income_budgeted_for_snap",
  "member_weekly_wages", "student_self_employment_weekly_earnings", FEDERAL_WAGE, GENERAL_WAGE, "vacation_sick_or_bonus_pay", "assistance_payments", "member_family_assistance_or_nonemergency_safety_net_grant_amount",
  "retirement_disability_payments", "other_gain_or_benefit_payments", "direct_support_and_alimony_payments", "gifts_from_other_sources", "rental_property_gross_income", "available_trust_dividends", "trust_fund_withdrawals", "sponsor_income_deemed_to_household",
];
/** What a call says of a household, without some of the facts: State, size, every age, and all else that isn't the rules' own default. */
function stated(call: BuildOptions, without: readonly string[] = []): string {
  const usual = new Map(Object.values(call.program.inputs).flat().map((slot) => [slot.name, String(slot.default)]));
  const everyone = memberFacts(call).map((own) => Object.entries(own).filter(([name, value]) => value != null && name !== "household_size" && !without.includes(name) && String(value) !== usual.get(name)).map(([name, value]) => `${name}=${value}`).sort());
  return JSON.stringify([homeKey(call), ...everyone.map(String).sort()]);
}
/** The facts that an answer settles. */
function factsOf({ form, answer }: Pick<Said, "form" | "answer">): Facts {
  const yes = answer === form.yes;
  if (form !== PLACE_TO_STAY) return { [form === BILL ? OWN_HEATING : CO_AID]: yes };
  return yes ? { [COSTS]: true, [FREE]: false } : { [COSTS]: false, [RENT]: 0 };
}
/** The word of a call on a fact, for anybody in it. */
const wordOf = (call: BuildOptions, name: string) => memberFacts(call).map((own) => own[name]).find((value) => value != null);
/** Whether a call says the same of an answer's household, the answer too. The income can be another one, and what only another answer settles isn't compared.
 *  In the reply with the first calculation nobody has said anything since. So a call goes by the answer where it says nothing on it, or what the first one said. */
function holds({ home, settles, first, ...said }: Said, call: BuildOptions, history: ReadyHistory): boolean {
  const facts = factsOf(said), others = [OWN_HEATING, CO_AID, COSTS, FREE].filter((name) => !Object.hasOwn(facts, name));
  const left = first ? Object.entries(facts).filter(([name]) => [undefined, wordOf(first, name)].includes(wordOf(call, name))) : [];
  const read = (one: BuildOptions) => stated(asKnown(withSettledFacts(one), history).options, [...INCOME, ...others]);
  return read(withFacts(home, settles)) === read(withFacts(call, Object.fromEntries(left)));
}
/** A household with what a call says on top. Who has no age in the call is the next one of the household, and one age for several people is nobody's.
 *  If the call names an income, all of it goes by the call: the same one can have another name there. */
function onTop(home: BuildOptions, call: BuildOptions): BuildOptions {
  const several = (home.members?.length ?? 0) > 1;
  const facts = Object.fromEntries(Object.entries(call.facts ?? {}).filter(([name, value]) => !several || statedAge({ [name]: value }) === null));
  const out = [...Object.keys(facts), ...(INCOME.some((name) => wordOf(call, name) !== undefined) ? INCOME : [])];
  const rest = (own: Facts = {}) => Object.fromEntries(Object.entries(own).filter(([name]) => !out.includes(name)));
  const left = [...(home.members ?? [])];
  const placed = (call.members ?? []).map((member) => {
    const age = statedAge(member.facts ?? {});
    const at = age === null ? -1 : left.findIndex((one) => statedAge({ ...home.facts, ...one.facts }) === age);
    return { member, known: age !== null, before: at < 0 ? undefined : left.splice(at, 1)[0] };
  });
  const members = placed.map(({ member, known, before }) => ({ ...member, facts: { ...rest((known ? before : left.shift())?.facts), ...member.facts } }));
  const everyone = [...members, ...left.map((member) => ({ ...member, facts: rest(member.facts) }))];
  return { ...call, facts: { ...rest(home.facts), ...facts }, members: everyone.length > 0 ? everyone : call.members };
}
/** A call as it's calculated, and the answers that hold for it. The first calculation after an answer is one of the answer's whole household, and so is the same call again in that reply.
 *  Who has written something else since can have said the opposite. Then the answer is over. */
function taken(call: BuildOptions, history: ReadyHistory): { call: BuildOptions; answers: Said[] } {
  if (mayHaveHome(call, history)) return { call, answers: [] };
  const opposite = (one: Said) => Object.entries(factsOf(one)).some(([name, value]) => ![undefined, String(value)].includes(wordOf(call, name)?.toString()));
  const same = (first: BuildOptions, one: Said) => stated(first) === stated(call) && Object.keys(factsOf(one)).every((name) => wordOf(first, name) === wordOf(call, name));
  const own = history.answers.filter((one) => (one.waits ? sameHome(one.home, call) : !!one.first && same(one.first, one)));
  if (own.length > 0) return { call: onTop(own[0].home, call), answers: own.filter((one) => !(one.waits && one.spoken && opposite(one))) };
  return { call, answers: history.answers.filter((one) => !one.waits && holds(one, call, history)) };
}
/** What the chat holds after a call that calculated something: who is homeless, and the answers. Each ends with a call that says something else of its household. */
export function afterCall(history: ReadyHistory, call: BuildOptions): ReadyHistory {
  const { call: own, answers } = taken(call, history);
  const word = asksIn(PLACE_TO_STAY).includes(call.program.slug) ? wordOf(own, HOMELESS) : undefined;
  return {
    ...history,
    homeless: word === false ? history.homeless.filter((home) => !sameHome(home, own)) : word === true ? [...history.homeless, own] : history.homeless,
    answers: history.answers.flatMap((one) => {
      if (answers.includes(one)) return [one.waits ? { ...one, home: own, settles: Object.assign({}, ...answers.map(factsOf)), waits: false, first: call } : one];
      return (one.waits ? sameHome(one.home, call) : homeKey(one.home) === homeKey(call)) ? [] : [one];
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

const PERSON = "(?:my|our|a) (?:friend|neighbor|roommate|sister|brother|mother|father|mom|dad|daughter|son|parent|cousin|aunt|uncle|client)";
/** Somebody else, of whom no answer says anything, also with the same facts. Who only helps with the rent isn't one. */
const SOMEBODY_ELSE = new RegExp([
  String.raw`\b(?:another|different|new|second|separate) (?:household|family|case|applicant)\b`, String.raw`\b(?:for|about) (?:someone|somebody) else\b`,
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
      now.answers = now.answers.map((one) => ({ ...one, spoken: true, first: undefined }));
      if (open && answer !== undefined) {
        const { form, home, figure } = open;
        // Who chooses an answer says nothing else, so the ones before it on this household count with it, unless a message since said the opposite. One that still waits for another household ends.
        const own = [...now.answers.filter((one) => one.form !== form && homeKey(one.home) === homeKey(home)), { form, answer, spoken: false }];
        now.answers = [...now.answers.filter((one) => !one.waits && homeKey(one.home) !== homeKey(home)), ...own.map((one) => ({ form: one.form, answer: one.answer, home, settles: {}, waits: true, spoken: one.spoken, figure }))];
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
      const options: BuildOptions = { ...call, program }, counted = counts(call, one.result);
      calls.push({ call, result: one.result, home: counted ? taken(options, now).call : options });
      if (!counted) continue;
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
 *  `call`: the same before the app reads anything into it. `named`: it named the month of the application, or its day. */
export function settle(given: BuildOptions, history?: ReadyHistory): Settled & { call: BuildOptions; named: boolean } {
  const { call, answers } = history ? taken(given, history) : { call: given, answers: [] };
  const answerTo = (form: ReadyQuestion) => answers.find((one) => one.form === form)?.answer;
  const month = asKnown(withSettledFacts(call), history);
  const { options, energy } = coloradoEnergy(month.options, !!history?.raised, answerTo);
  const help = energy ? [energy] : [];
  const place = placeToStay(options, help, !!history, answerTo(PLACE_TO_STAY));
  return { call, options: place.options, ready: [...place.ready, ...help], named: month.named };
}
