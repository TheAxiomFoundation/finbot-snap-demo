/**
 * Questions on a household that only a ready answer settles (copy.ts): one of
 * its buttons, or the same sentence typed. A message or a call can raise one.
 * Until it's answered, no result goes out that turns on it, whatever a call
 * says. The reply to an answer calculates with it. After that it holds for the
 * same household only: if anything but the income is missing, new or different,
 * the answer included, the question goes out again.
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
import { isTableValue, memberFacts, type ChatTurn, type Household, type HouseholdQuestion } from "./snap-household";
import { homeKey, homeLabel, householdSize, isAllotment, readResults, sameHome, Unchecked, withSettledFacts } from "./snap-members";
import type { Need } from "./snap-needs";

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
type Call = Household & { program: string; output?: string };
/** A question that the chat shows, with the call that raised it, and under how many answers without a calculation it stood since. `figure`: the amount was given beside it. */
interface Asked { form: ReadyQuestion; call: Call; shown: number; text: string; figure: boolean }
/** An answer, with the call that raised the question, and what was calculated with it: what that call and those of the reply say of the household, and the answer. `latest`: the chat's last message is an answer of this household. */
interface Said { form: ReadyQuestion; answer: string; call: Call; homes: string[]; latest: boolean }
/** What the chat holds on these questions: whether somebody has spoken of help with energy costs, the households that are homeless, the answers, and the question that's open. */
export interface ReadyHistory { raised: boolean; homeless: Call[]; answers: Said[]; pending?: Asked }
type Known = Pick<ReadyHistory, "homeless" | "answers">;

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
/** The fact that an answer settles. */
const factOf = (form: ReadyQuestion) => (form === PLACE_TO_STAY ? COSTS : form === BILL ? OWN_HEATING : CO_AID);
/** What a call says of a household for an answer: without the income, and without what only another answer settles. */
const homeFor = (form: ReadyQuestion, call: BuildOptions) => stated(call, [...INCOME, FREE, ...[OWN_HEATING, CO_AID, COSTS].filter((name) => name !== factOf(form))]);
/** The same with the answer in place of the call's own word. */
const homeWith = ({ form, answer }: Pick<Said, "form" | "answer">, call: BuildOptions) =>
  homeFor(form, withFacts(call, { [factOf(form)]: answer === form.yes, ...(answer === PLACE_TO_STAY.no && { [RENT]: 0 }) }));
/** Whether an answer holds for a call: for every one of the reply to it, and then for those that say the same of the household, the answer too. */
const holds = (one: Said, call: BuildOptions): boolean => (one.latest ? sameHome(one.call, call) : one.homes.includes(homeFor(one.form, call)));

/** Whether a call says nothing on homelessness of a household that the chat knows as homeless. */
const leavesOut = (options: BuildOptions, { homeless }: Known) =>
  !memberFacts(options).some((own) => typeof own[HOMELESS] === "boolean") && homeless.some((call) => sameHome(call, options));
/** Whether that call names a rent: then the household can have a home now. */
const mayHaveHome = (options: BuildOptions, history: Known) =>
  leavesOut(options, history) && paysRent(options) && !history.answers.some((one) => one.latest && one.form === PLACE_TO_STAY && sameHome(one.call, options));
/** A call for a full month. A household that's homeless stays so in a call that leaves it out. */
function asKnown(given: BuildOptions, history?: Known) {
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

/** A call that calculated nothing, for the assistant to correct, says nothing of the household. */
const OPEN = ["fact_missing", "energy_aid_missing", "member_cannot_get_snap", "snap_not_determined"];
const corrected = (result: unknown) => { const { error, kind } = (result ?? {}) as { error?: string; kind?: string }; return !!error && !OPEN.includes(kind ?? ""); };

/** Reads it from the chat. Only a question that was shown takes the next reply, for the call that raised it. */
export function readyHistory(chat: readonly ChatTurn[]): ReadyHistory {
  let raised = false;
  let pending: Asked | undefined;
  let answers: Said[] = [];
  let homeless: Call[] = [];
  let calls: NonNullable<ChatTurn["calls"]> = [];
  const known = (call: Call) => asKnown(withSettledFacts({ ...call, program: getProgram(call.program)! }), { homeless, answers }).options;
  for (const turn of chat) {
    if (turn.role === "user") {
      calls = [];
      raised ||= mentionsAid(turn.text);
      const answer = pending && readyAnswer(pending.form, turn.text);
      // Who chooses an answer says nothing else, so the ones before it hold in this reply too.
      answers = answers.map((one) => ({ ...one, latest: answer !== undefined && sameHome(one.call, pending!.call) }));
      if (pending && answer !== undefined) {
        const { form, call } = pending;
        answers = [...answers.filter((one) => one.form !== form || !sameHome(one.call, call)), { form, answer, call, homes: [homeWith({ form, answer }, known(call))], latest: true }];
        pending = undefined;
      } else if (SOMEBODY_ELSE.test(turn.text) || (BACK.test(turn.text) && new Set(answers.map(({ call }) => homeKey(call))).size < 2)) {
        answers = [];
        homeless = [];
        pending = undefined;
      }
      continue;
    }
    for (const one of turn.calls ?? []) {
      calls = [...calls, one];
      const call = (one.args ?? {}) as Call;
      raised ||= namesAid(call);
      const program = getProgram(call.program);
      if (!program || corrected(one.result) || (call.output && isTableValue(program, call.output))) continue;
      const own = known(call);
      if (says(memberFacts(call), HOMELESS, false)) homeless = homeless.filter((home) => !sameHome(home, call));
      answers = answers.flatMap((said) => {
        if (said.latest ? !sameHome(said.call, call) : homeKey(said.call) !== homeKey(call)) return [said];
        return holds(said, own) ? [{ ...said, homes: [...said.homes, homeWith(said, own)] }] : [];
      });
      // An amount that was calculated later ends the question on the facts before.
      if (benefitsIn(one.result).length > 0) pending = undefined;
    }
    const form = readyQuestion(turn.text);
    if (!form) continue;
    raised ||= form === HELP || form === BILL;
    const line = turn.text.split("\n\n").find((words) => words.includes(form.question))!;
    const asking = calls.flatMap(({ args, result }) => {
      const call = args as Call, reply = result as { error?: string; figure_only?: true; extra_outputs_errors?: { error?: string; figure_only?: true }[] };
      const item = asksIn(form).includes(call?.program) && [reply, ...(reply?.extra_outputs_errors ?? [])].find((one) => one?.error?.includes(form.question));
      return item ? [{ call, figure: !!item.figure_only }] : [];
    });
    if (asking.length === 0) {
      if (pending) pending = pending.form === form ? { ...pending, shown: pending.shown + 1 } : undefined;
      continue;
    }
    const labeled = asking.filter(({ call }) => line.startsWith(`${homeLabel(call)} — `));
    const homes = new Map((labeled.length ? labeled : asking).map((one) => [homeKey(one.call), one]));
    const [one] = homes.values();
    // The same question on the same facts counts on. With other facts it starts anew.
    const before = pending?.form === form && stated(known(pending.call)) === stated(known(one.call)) ? pending.shown : 0;
    pending = homes.size === 1 ? { form, ...one, shown: before, text: `${homeLabel(one.call)} — ${CHOOSE} ${form.question}` } : undefined;
    if (form === PLACE_TO_STAY) homeless = [...homeless, ...[...homes.values()].map(({ call }) => call)];
  }
  return { raised, homeless, answers, pending };
}

/** The answer that stands for a call, or undefined. */
const answerOf = (form: ReadyQuestion, options: BuildOptions, history?: ReadyHistory): string | undefined => history?.answers.find((one) => one.form === form && holds(one, options))?.answer;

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
function placeToStay(options: BuildOptions, energy: readonly Need[], history?: ReadyHistory): Settled {
  const { slug } = options.program;
  const everyone = memberFacts(options);
  const said = answerOf(PLACE_TO_STAY, options, history);
  if (!asksIn(PLACE_TO_STAY).includes(slug) || !says(everyone, HOMELESS, true)) return { options, ready: [] };
  const paying: Facts = { [HOMELESS]: true, [COSTS]: true, [FREE]: false };
  const unpaid: Facts = { [HOMELESS]: true, [COSTS]: false, ...(said && { [RENT]: 0 }) };
  const stands = !history && (says(everyone, COSTS, true) || says(everyone, COSTS, false) || everyone.some((own) => Number(own[RENT]) > 0));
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
 *  `named`: the call named the month of the application, or its day. */
export function settle(given: BuildOptions, history?: ReadyHistory): Settled & { named: boolean } {
  const month = asKnown(given, history);
  const { options, energy } = coloradoEnergy(month.options, !!history?.raised, (form) => answerOf(form, month.options, history));
  const help = energy ? [energy] : [];
  const place = placeToStay(options, help, history);
  return { options: place.options, ready: [...place.ready, ...help], named: month.named };
}
