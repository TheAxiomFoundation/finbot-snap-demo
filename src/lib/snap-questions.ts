/**
 * Questions on a household that only a ready answer settles (copy.ts): one of
 * its buttons, or the same sentence typed. A message or a call can raise one.
 * Until it's answered, no result goes out that turns on it, whatever a call
 * says. An answer stands until a later call says something else, or the chat
 * comes to somebody else. Then the question goes out again.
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
import { forFullMonth } from "./missing-number";
import type { BuildOptions, Facts } from "./request-builder";
import { CO_AID, coloradoEnergy, figureAsks, mentionsAid, namesAid, OWN_HEATING, withFacts } from "./snap-allowance";
import { isTableValue, memberFacts, type ChatTurn, type Household } from "./snap-household";
import { homeKey, homeLabel, householdSize, isAllotment, readResults, sameHome } from "./snap-members";
import type { Need } from "./snap-needs";

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
type Call = Household & { program: string; output?: string };
/** A question that the chat shows, with the call that raised it, and how often it stands there. `figure`: the amount was given beside it. */
interface Asked { form: ReadyQuestion; call: Call; shown: number; text: string; figure: boolean }
/** An answer, with the last call of its household. `latest`: it's the chat's last message. */
interface Said { form: ReadyQuestion; answer: string; call: Call; latest: boolean }

const normalized = (text: string) => text.trim().replace(/\.$/, "").trim().replaceAll("\u2019", "'").replace(/\s+/g, " ").toLowerCase();
/** The ready answer that a reply is, or undefined. */
export const readyAnswer = (form: ReadyQuestion, text: string): string | undefined => readyAnswers(form).find((sentence) => normalized(sentence) === normalized(text));
const asksIn = (form: ReadyQuestion) => (form === PLACE_TO_STAY ? [CO, NY] : [CO]);

const [HOMELESS, COSTS, FREE, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_has_shelter_costs", "homeless_household_free_shelter_all_month", "household_shelter_costs_incurred"];
const says = (everyone: readonly Facts[], name: string, value: boolean) => everyone.some((own) => own[name] === value);
const paysRent = (call: Household) => memberFacts(call).some((own) => Number(own[RENT]) > 0);
/** What a call itself says on a question: yes, no or nothing. */
function wordOn(form: ReadyQuestion, call: Household): boolean | undefined {
  const everyone = memberFacts(call);
  const place = form === PLACE_TO_STAY;
  const name = place ? COSTS : form === BILL ? OWN_HEATING : CO_AID;
  if (says(everyone, name, true) || (place && paysRent(call))) return true;
  return says(everyone, name, false) || (place && says(everyone, FREE, true)) ? false : undefined;
}
/** Whether a later call goes against an answer, with something else than the last one said. A heating bill or an energy payment says nothing of another home. */
function goesAgainst({ form, answer, call }: Said, later: Household): boolean {
  const word = wordOn(form, later);
  if (word !== undefined && word !== (answer === form.yes)) return word !== wordOn(form, call);
  return form !== PLACE_TO_STAY && answer === form.yes && paysRent(later) !== paysRent(call);
}

const PERSON = "(?:my|our|a) (?:friend|neighbor|roommate|sister|brother|mother|father|mom|dad|daughter|son|parent|cousin|aunt|uncle|client)";
/** Somebody else, of whom no answer says anything, also at the same age. Who only helps with the rent isn't one. */
const SOMEBODY_ELSE = new RegExp([
  String.raw`\b(?:another|different|new|second|separate) (?:household|family|case|applicant)\b`, String.raw`\b(?:for|about) (?:someone|somebody) else\b`,
  String.raw`(?<!\bpa(?:y|ys|id|ying) )\b(?:for|about|do|does|would|could|can) ${PERSON}\b`, String.raw`(?:^|[.?!]\s*)(?:and|now) ${PERSON}\b`,
  String.raw`\b${PERSON}(?:'s| is)? (?:also|another|homeless|\d+|appl(?:y|ies|ied)|wants?|lives (?:alone|in))\b`,
].join("|"), "i");
/** The way back from there. Two households of the same size and ages have one place for their answers. */
const BACK = /\bback to (?:me|us|my|our)\b|\bother (?:household|family|case|person)\b/i;

/** What the chat holds on these questions: whether somebody has spoken of help with energy costs, the answers, and the
 *  question that's open. Only a question that was shown takes the next reply, for the call that raised it. */
export function readyHistory(chat: readonly ChatTurn[]) {
  let raised = false;
  let pending: Asked | undefined;
  let answers: Said[] = [];
  let calls: NonNullable<ChatTurn["calls"]> = [];
  for (const turn of chat) {
    if (turn.role === "user") {
      calls = [];
      raised ||= mentionsAid(turn.text);
      const answer = pending && readyAnswer(pending.form, turn.text);
      answers = answers.map((one) => ({ ...one, latest: false }));
      if (pending && answer !== undefined) {
        const { form, call } = pending;
        answers = [...answers.filter((one) => one.form !== form || !sameHome(one.call, call)), { form, answer, call, latest: true }];
        pending = undefined;
      } else if (SOMEBODY_ELSE.test(turn.text) || (BACK.test(turn.text) && new Set(answers.map(({ call }) => homeKey(call))).size < 2)) {
        answers = [];
        pending = undefined;
      }
      continue;
    }
    for (const one of turn.calls ?? []) {
      calls = [...calls, one];
      const call = (one.args ?? {}) as Call;
      raised ||= namesAid(call);
      const program = getProgram(call.program);
      if (!program || (call.output && isTableValue(program, call.output))) continue;
      answers = answers.flatMap((said) => (homeKey(said.call) !== homeKey(call) ? [said] : said.latest || !goesAgainst(said, call) ? [{ ...said, call }] : []));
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
    const labeled = asking.filter(({ call }) => line.startsWith(`${homeLabel(call)} — `));
    const homes = new Map((labeled.length ? labeled : asking).map((one) => [homeKey(one.call), one]));
    const again = pending?.form === form && [...homes.values()].every(({ call }) => sameHome(pending!.call, call)) ? pending : undefined;
    if (again) pending = { ...again, shown: again.shown + 1 };
    else if (homes.size === 1) {
      const [one] = homes.values();
      pending = { form, ...one, shown: 1, text: `${homeLabel(one.call)} — ${CHOOSE} ${form.question}` };
    } else pending = undefined;
  }
  return { raised, answers, pending };
}
export type ReadyHistory = ReturnType<typeof readyHistory>;

/** The answer that stands for a call, or undefined. */
function answerOf(form: ReadyQuestion, options: BuildOptions, history?: ReadyHistory): string | undefined {
  const said = history?.answers.find((one) => one.form === form && sameHome(one.call, options));
  return said && (said.latest || !goesAgainst(said, options)) ? said.answer : undefined;
}

const REPEAT = "After the next message repeat this call with the same household, including everyone's ages. The app reads the chosen answer. Send the same in the call.";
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
  const now = (await readResults(withFacts(options, unpaid), [MONTH, MOST, NO_LIMIT, "snap_eligible", GROSS, NET]))?.values;
  const most = typeof now?.[MONTH] === "number" && now[MONTH] === now[MOST];
  const barred = now?.snap_eligible === "not_holds" && (now[GROSS] === "not_holds" || now[NET] === "holds");
  const settled = most || barred || (now?.[NO_LIMIT] === "holds" && (householdSize(options) ?? 3) < 3);
  return new Set(options.program.outputs.filter(({ name }) => (!most && !(barred && name === "snap_benefit") && isAllotment(options.program, name)) || (!settled && name === "snap_eligible") || ON_SHELTER.test(name)).map(({ name }) => name));
};

/** Whether a homeless household pays for a place to stay. In a chat a rent in the call doesn't say so either. `energy` is a question that can still bring it an allowance. */
function placeToStay(options: BuildOptions, energy: readonly Need[], history?: ReadyHistory): Settled {
  const { slug } = options.program;
  const everyone = memberFacts(options);
  const said = answerOf(PLACE_TO_STAY, options, history);
  const { pending } = history ?? {};
  const open = pending?.form === PLACE_TO_STAY && sameHome(pending.call, options);
  const homeless = says(everyone, HOMELESS, true) || ((said || open) && !says(everyone, HOMELESS, false));
  if (!asksIn(PLACE_TO_STAY).includes(slug) || !homeless) return { options, ready: [] };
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
      answer: "ask", says: PLACE_TO_STAY.question, figure: figureAsks(PLACE_TO_STAY.question), hint: `${REPEAT} If they aren't homeless, send \`${HOMELESS}\` false.`,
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
  const month = forFullMonth(given);
  const { options, energy } = coloradoEnergy(month.options, !!history?.raised, (form) => answerOf(form, month.options, history));
  const help = energy ? [energy] : [];
  const place = placeToStay(options, help, history);
  return { options: place.options, ready: [...place.ready, ...help], named: month.named };
}
