/** Made-up chats on SNAP in Colorado and New York, with an engine whose amount goes by every fact that they change.
 *
 *  The visitor tells things, changes them, chooses an answer, chooses another one, or writes something else. The assistant
 *  calculates or doesn't. It calls for two months, for a second person, with and without the rent or twice at the same
 *  moment, leaves out facts, answers and what is over, sends a call that has to be corrected, and writes numbers of its
 *  own, or a number to call for help. Six sentences hold in every chat:
 *  - A number to call for help is always shown.
 *  - While an amount is held back and the reply calculated none, no other number of the assistant's own is shown.
 *  - Where nothing is held back, the assistant's text is shown as it is.
 *  - Each amount comes from a calculation with the household's facts as they were last said.
 *  - A question doesn't come again once something was calculated with its answer, unless a fact has changed.
 *  - A call that says everything, with every question on it answered, gets an amount, unless the rules here have a reason to hold it.
 *  Each chat has a number, and the same number gives the same chat. A failure names it.
 *  RANDOM_CHATS_SECONDS sets the time for all of them, and RANDOM_CHATS_FROM the first number. */
import { convertArrayToReadableStream } from "ai/test";
import { expect, it, vi } from "vitest";

import { byHousehold, passing } from "../../scripts/mock-engine";
import { getProgram } from "./catalog";
import { BILL, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, type ReadyQuestion } from "./copy";
import type { ExecutionRequest, ExecutionResponse, OutputValue } from "./engine";
import { benefitsIn } from "./missing-number";
import { answerStream, chatTurns } from "./paused-answer";
import { evaluationMonth, type Facts } from "./request-builder";
import { CITY_QUESTION, SNAP_QUESTION, STATE_QUESTION } from "./snap-household";
import { homeLabel, isAllotment } from "./snap-members";
import { createTools } from "./tools";

type Run = (slug: string, request: ExecutionRequest) => Promise<ExecutionResponse>;
const engine = vi.hoisted((): { run?: unknown } => ({}));
vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: (slug: string, request: ExecutionRequest) => (engine.run as Run)(slug, request),
}));

const [CO, NY] = ["us-co-snap", "us-ny-snap"];
const [HOMELESS, COSTS, FREE, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_has_shelter_costs", "homeless_household_free_shelter_all_month", "household_shelter_costs_incurred"];
const HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const [LEAP, MEDICAL, OLDER] = ["household_received_leap_or_e_ebt_payment_within_previous_12_months", "total_medical_expenses", "snap_member_is_elderly_or_disabled"];
/** The names that a call can have for the same income. */
const INCOME: Record<string, string[]> = { [CO]: ["other_gain_or_benefit_payments", "retirement_disability_payments", "snap_countable_earned_income"], [NY]: ["snap_total_monthly_unearned_income", "snap_gross_monthly_earned_income"] };
const SETTLED = new Map<ReadyQuestion, string>([[PLACE_TO_STAY, COSTS], [BILL, HEATING], [HELP, LEAP]]);
const ASKED_BY = new Map([...SETTLED].map(([form, fact]): [string, ReadyQuestion] => [fact, form]));

/** An amount that every fact can change. It isn't the law's. */
function amounts(one: { size: number; month: number; income: number; rent: number; homeless: boolean; pays: boolean; heat: boolean; aid: boolean; medical: number }) {
  const shelter = one.homeless ? (one.pays ? 199 : 0) : Math.round((one.rent + (one.heat || one.aid ? 594 : 0)) / 2);
  const net = Math.max(0, one.income - 209 - Math.max(0, one.medical - 35) - shelter);
  const most = 300 * one.size + one.month;
  return { net, most, benefit: Math.max(24, most - Math.ceil(0.3 * net)) };
}

const last = (id: string) => id.split("#").pop()!;
engine.run = byHousehold(async (slug, request) => {
  const program = getProgram(slug)!;
  const read = new Map<string, boolean | number | string>();
  // What is true of one person, or the highest number, stands for the household.
  for (const { name, value } of request.dataset.inputs) {
    const key = last(name.replace("#input.", "#")), before = read.get(key);
    if (before === undefined || before === false || Number(value.value) > Number(before)) read.set(key, value.value);
  }
  const yes = (name: string) => read.get(name) === true, number = (name: string) => Number(read.get(name) ?? 0);
  const income = INCOME[slug].reduce((sum, name) => sum + number(name), 0);
  return {
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map((query) => {
      const { net, most, benefit } = amounts({
        size: number("household_size"), month: Number(query.period.start.slice(5, 7)), income, rent: number(RENT), homeless: yes(HOMELESS), pays: yes(COSTS) && !yes(FREE),
        heat: yes(HEATING), aid: yes(LEAP) && yes(OLDER), medical: number(MEDICAL),
      });
      const valueOf = (name: string) => {
        const percent = /(\d+)_percent_fpl/.exec(name);
        if (percent) return 100 * Number(percent[1]);
        if (name === "snap_maximum_allotment") return most;
        if (name === "co_snap_expanded_categorical_gross_income_limit") return 99_999;
        return isAllotment(program, name) ? benefit : name.includes("gross") ? income : net;
      };
      const outputs = query.outputs.map((id): [string, OutputValue] => {
        const name = last(id);
        const outcome = passing(name) ?? (program.outputs.find((one) => one.name === name)?.semantics === "judgment" ? "holds" : undefined);
        if (outcome) return [id, { kind: "judgment", name, id, outcome }];
        return [id, { kind: "scalar", name, id, dtype: "decimal", value: { kind: "decimal", value: String(valueOf(name)) } }];
      });
      return { entity_id: query.entity_id, period: query.period, outputs: Object.fromEntries(outputs) };
    }),
  };
});

/** A household as the visitor last told it. `stated`: what its calls have said. `known`: one of them said that it's homeless. */
interface Home { name: string; slug: string; ages: number[]; income: number; rent: number; homeless: boolean; pays: boolean; heat: boolean; aid: boolean; medical: number; stated: Facts; known: boolean }
type Args = { program: string; period: string; facts: Facts; members?: Array<{ facts: Facts }> };
/** `as`: the household that the call is for, where it's another one than the visitor's. */
interface Called { home: Home; as?: Home; tool: "compute" | "lookup_value"; args: Args & { output?: string; extra_outputs?: string[] } }
type Result = { error?: string; kind?: string; figure_only?: boolean; extra_outputs_errors?: Array<{ error?: string; figure_only?: boolean }>; outputs?: Array<{ name: string; value: unknown }>; name?: string; value?: unknown };
/** `held`: no amount was given beside it. `apart`: the visitor has written something else since, or it came from more than one calculation. */
interface Asked { home: Home; form: ReadyQuestion; held: boolean; apart: boolean }
/** `fresh`: the visitor has just chosen it. */
interface Answered extends Asked { fact: boolean; fresh: boolean }

type Message = Parameters<typeof chatTurns>[0][number];
const START: Message[] = [{ role: "user", content: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", content: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }];
/** What the tools answer in place of an amount: about the household, and for the assistant to correct. */
const ON_HOUSEHOLD = ["fact_missing", "energy_aid_missing", "member_cannot_get_snap", "snap_not_determined"];
const REFUSED = [...ON_HOUSEHOLD, "household_facts_missing", "age_contradicts_answer", "members_missing", "student_facts_missing"];
const CALLS = ["Psst, please call or text 988 now.", "Psst, call 911 if you're in danger, or 1-800-799-7233 at any hour.", "Psst, call 2-1-1 for food today. SNAP could be $298.", "Psst, call 988. Then we go on."];
/** What happened in the chats, so that none of it can be missing unseen. */
const seen: Record<string, number> = {};
const count = (what: string) => { seen[what] = (seen[what] ?? 0) + 1; };

const factOf = (home: Home, form: ReadyQuestion) => (form === PLACE_TO_STAY ? home.pays : form === BILL ? home.heat : home.aid);
/** All but the income. */
const factsOf = ({ rent, homeless, pays, heat, aid, medical }: Home) => JSON.stringify({ rent: homeless ? 0 : rent, homeless, pays, heat, aid, medical });
const right = (home: Home, month: number) => amounts({ ...home, size: home.ages.length, month, aid: home.aid && home.ages[0] >= 60 }).benefit;

async function talk(number: number) {
  // Mulberry32, so that a failure comes again.
  let state = 20270102 + number * 7919;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const chance = (share: number) => random() < share;
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const step = (from: number, to: number, by: number) => from + by * Math.floor(random() * ((to - from) / by + 1));

  const make = (name: string, slug: string, first: number): Home => {
    const older = slug === CO && first >= 60, homeless = chance(0.45);
    return {
      name, slug, ages: chance(0.3) ? [first, 6] : [first], income: step(300, 2000, 50), rent: homeless ? 0 : step(200, 900, 50), homeless, pays: homeless && chance(0.5),
      heat: !homeless && chance(0.5), aid: older && chance(0.5), medical: older && chance(0.3) ? pick([20, 100, 250]) : 0, stated: {}, known: false,
    };
  };
  const tell = (home: Home) => [
    `${home.name} is ${home.ages[0]}${home.ages.length > 1 ? " with a child of 6" : ""} in ${home.slug === CO ? "Colorado" : "New York City"}, with $${home.income} a month.`,
    home.homeless ? "No home at the moment." : `The rent is $${home.rent}.`, home.medical ? `Medicine is $${home.medical} a month.` : "",
  ].filter(Boolean).join(" ");

  const homes = [make("Anna", chance(0.7) ? CO : NY, pick([40, 70]))];
  const spokenOfLeap = homes[0].slug === CO && chance(0.6);
  const messages: Message[] = [...START];
  const log: string[] = [];
  let about = homes[0];
  /** The visitor wants to know it with and without the rent, or the medicine. */
  const compares = chance(0.2);
  /** The question that stands under the answers. */
  let open: Asked | undefined;
  /** The newest answer, until something is calculated with it. */
  let waits: Answered | undefined;
  /** The same, also after that. */
  let newest: Answered | undefined;
  /** What was calculated with an answer, by household and question. */
  const answered = new Map<string, string>();
  const keyOf = (home: Home, form: ReadyQuestion) => `${home.name} ${form.question}`;
  /** What each household has answered. `touched`: the visitor has written about the home since, and no call has said the answer since. */
  const record = new Map<string, { fact: boolean; touched: boolean }>();
  /** Whether a call can leave out what somebody has answered: while it's true and nobody has written about it, and after a yes that somebody has taken back. Undefined without an answer. */
  const canLeaveOut = (home: Home, name: string) => {
    const form = ASKED_BY.get(name), one = form && record.get(keyOf(home, form));
    return form && one && (one.fact === factOf(home, form) ? !one.touched : one.fact);
  };
  const countLeftOut = (home: Home, facts: Facts) => {
    for (const [name, form] of ASKED_BY) if (facts[name] === undefined && canLeaveOut(home, name)) count(record.get(keyOf(home, form))!.fact === factOf(home, form) ? "an answer left out" : "a change left out");
  };

  /** Every fact of a household, in the words of a call. */
  const full = (home: Home): Facts => ({
    household_size: home.ages.length, [INCOME[home.slug][0]]: home.income, [RENT]: home.homeless ? 0 : home.rent, [HOMELESS]: home.homeless, [COSTS]: home.homeless && home.pays, [HEATING]: home.heat,
    ...(home.slug === CO && (spokenOfLeap || home.aid) && { [LEAP]: home.aid }), ...(home.slug === CO && { [MEDICAL]: home.medical }),
  });
  const people = (home: Home) => home.ages.map((age): { facts: Facts } => ({ facts: { member_age: age, member_is_us_citizen: true, ...(age >= 60 && { [OLDER]: true }) } }));
  const without = (facts: Facts, out: (name: string, value: unknown) => boolean): Facts => Object.fromEntries(Object.entries(facts).filter(([name, value]) => !out(name, value)));
  /** What a call by itself can leave out: what is zero or no, an answer, and that a household is homeless once it's known. */
  const leavesOut = (home: Home, name: string, value: unknown) =>
    name !== "household_size" && ((!value && chance(0.5)) || (name === HOMELESS && home.homeless && home.known && chance(0.4)) || (!!canLeaveOut(home, name) && chance(0.4)));
  const ordinary = (home: Home): Args => {
    const facts = without(full(home), (name, value) => leavesOut(home, name, value));
    countLeftOut(home, facts);
    return { program: home.slug, period: "2026-01", facts, members: people(home) };
  };
  /** The first one after an answer: it can leave out all that is as in the question, and say the opposite of the answer.
   *  Once the visitor has written something else, or where the question came from more than one calculation, it counts by itself. */
  const first = ({ home, form, fresh, apart }: Answered): Args => {
    const fact = SETTLED.get(form)!, short = !apart && chance(0.25);
    const asBefore = (name: string, value: unknown) => (name === fact ? !!canLeaveOut(home, name) : canLeaveOut(home, name) !== false && value === (home.stated[name] ?? (typeof value === "boolean" ? false : 0)));
    const facts = without(full(home), (name, value) => (apart ? leavesOut(home, name, value) : name !== "household_size" && asBefore(name, value) && chance(0.35)));
    // Only the first calculation: after that a call that says the opposite is asked about.
    if (fresh && !(compares && apart) && chance(0.15)) { facts[fact] = !factOf(home, form); count("opposite of the answer"); }
    const [usual, ...others] = INCOME[home.slug];
    if (facts[usual] !== undefined && chance(0.2)) { facts[pick(others)] = facts[usual]; delete facts[usual]; count("another name for the income"); }
    if (Object.keys(facts).length < Object.keys(full(home)).length) count("facts left out");
    countLeftOut(home, facts);
    const args: Args = { program: home.slug, period: "2026-01", facts, members: people(home) };
    if (short) {
      count("ages left out");
      if (chance(0.5)) args.members = home.ages.map(() => ({ facts: {} }));
      else delete args.members;
    }
    return args;
  };
  const forget = () => {
    answered.clear();
    record.clear();
    [open, waits, newest] = [undefined, undefined, undefined];
    for (const home of homes) home.known = false;
  };

  for (let turn = 0; turn < 7; turn++) {
    // -- What the visitor writes ----------------------------------------------
    let message: string;
    let asks = true, chooses = false, needsHelp = false;
    const choose = ({ home, form, held, apart }: Asked, sentence: string) => {
      const yes = sentence === form.yes, facts = factsOf(home);
      if (form === PLACE_TO_STAY) home.pays = yes;
      else if (form === BILL) home.heat = yes;
      else home.aid = yes;
      // Who chooses an answer changes nothing else, so the answers before it stand.
      for (const one of [PLACE_TO_STAY, BILL, HELP]) if (answered.get(keyOf(home, one)) === facts) answered.set(keyOf(home, one), factsOf(home));
      // A new answer ends one that nothing was calculated with.
      if (waits) record.delete(keyOf(waits.home, waits.form));
      record.set(keyOf(home, form), { fact: yes, touched: false });
      [about, open, waits, chooses] = [home, undefined, { home, form, held, apart, fact: yes, fresh: true }, true];
      newest = waits;
      return sentence;
    };
    if (waits) waits.fresh = false;
    if (turn === 0) message = `${tell(about)}${spokenOfLeap ? " I got LEAP last winter." : ""} How much SNAP?`;
    else if (open && chance(0.65)) { message = choose(open, pick(readyAnswers(open.form))); count("answers"); }
    else if (waits && chance(0.4)) {
      message = choose(waits, waits.fact ? waits.form.no : waits.form.yes);
      count("two answers in a row");
    } else if (newest && chance(0.1)) {
      // Somebody corrects the answer, or the one before it was wrong.
      const { home, form } = newest, yes = !factOf(home, form);
      if (form === PLACE_TO_STAY) home.pays = yes;
      else if (form === BILL) home.heat = yes;
      else home.aid = yes;
      about = home;
      message = pick(yes ? ["Sorry, I meant yes.", "That was wrong, we do."] : ["Sorry, I meant no.", "Not any more."]);
      count("a correction");
    } else if (open && chance(0.25)) {
      // An answer in own words settles nothing.
      const { home, form } = open, yes = chance(0.5);
      if (form === PLACE_TO_STAY) home.pays = yes;
      else if (form === BILL) home.heat = yes;
      else home.aid = yes;
      about = home;
      message = form === PLACE_TO_STAY ? (yes ? "a motel sometimes" : "we sleep in the car") : form === BILL ? (yes ? "yes xcel is in my name" : "its included") : yes ? "yes they gave us 300" : "no never got any";
      count("an answer in own words");
    } else if (chance(0.1)) { [message, needsHelp] = [pick(["I don't want to live anymore.", "I have nothing to eat today.", "My husband hits me."]), true]; asks = chance(0.3); }
    else if (chance(0.2)) { message = pick(["How do I apply?", "Thanks.", "How long does that take?", "I don't know."]); asks = chance(0.15); }
    else if (homes.length < 2 && chance(0.25)) {
      if (chance(0.3)) {
        homes.push({ ...make("Friend", about.slug, about.ages[0]), ages: [...about.ages] });
        forget();
        message = `And for my friend? ${tell(homes[1])}`;
        count("a friend of the same age");
      } else {
        homes.push(make("Ben", chance(0.7) ? about.slug : pick([CO, NY]), 30));
        message = `And somebody of 30? ${tell(homes[1])}`;
        count("a second person");
      }
      about = homes[1];
    } else if (homes.length > 1 && chance(0.3)) {
      about = about === homes[0] ? homes[1] : homes[0];
      if (homes[1].name === "Friend") {
        forget();
        message = about === homes[0] ? "Back to my case." : "And for my friend?";
      } else message = `What does ${about.name} get now?`;
    } else {
      const what = pick(["income", "income", "home", "costs", "costs", "medical", "month"]);
      count(`changes: ${what}`);
      if (what === "income") { about.income = step(0, 2000, 50); message = `What if it's $${about.income} a month?`; }
      else if (what === "home" && about.homeless) { Object.assign(about, { homeless: false, pays: false, rent: step(200, 900, 50) }); message = `${about.name} has a flat now for $${about.rent}.`; }
      else if (what === "home") { Object.assign(about, { homeless: true, rent: 0, heat: false, pays: chance(0.5) }); message = `${about.name} has lost the flat${about.pays ? " and pays for a motel" : ""}.`; }
      else if (what === "costs" && about.homeless) { about.pays = !about.pays; message = about.pays ? "There's a motel to pay now." : "There's no motel to pay any more."; }
      else if (what === "costs" && chance(0.5)) { about.rent = step(200, 900, 50); message = `The rent is $${about.rent} now.`; }
      else if (what === "costs") { about.heat = !about.heat; message = about.heat ? "The heat is extra now." : "The heat is in the rent now."; }
      else if (what === "medical" && about.medical) { about.medical = pick([0, 30, 250]); message = `Medicine is $${about.medical} now.`; }
      else message = "And in February?";
    }
    if (!chooses) {
      if (/\b(?:rent|home|flat|motel|heat|live|included|meant|wrong|more)\b/.test(message)) for (const one of record.values()) one.touched = true;
      for (const one of [open, waits]) if (one) one.apart = true;
    }
    messages.push({ role: "user", content: message });
    const chat = chatTurns(messages);
    log.push(`> ${message}`);

    // -- What the assistant does ----------------------------------------------
    const calls: Array<Called & { result: Result }> = [];
    const parts: object[] = [];
    const tools = createTools(undefined, chat);
    const before = pick(["", "", "Psst, I'll look.", "Psst, still $298."]);
    if (before) parts.push({ type: "text-delta", textDelta: `${before}\n\n` });
    const counts = ({ result }: { result: Result }) => !result.error || !!result.figure_only || ON_HOUSEHOLD.includes(result.kind ?? "");
    /** Calls at the same moment. */
    const together = async (some: Called[]) => {
      const results = await Promise.all(some.map(({ tool, args }) => tools[tool].execute!(args as never, { toolCallId: "random", messages: [] }) as unknown as Promise<Result>));
      some.forEach((one, i) => {
        calls.push({ ...one, result: results[i] });
        parts.push({ type: "tool-result", toolName: one.tool, args: one.args, result: results[i] });
        log.push(`  ${one.home.name} ${one.tool} ${JSON.stringify(one.args)} -> ${results[i].error ?? JSON.stringify(benefitsIn(results[i]))}`);
        if (!counts({ result: results[i] }) || one.args.output === "snap_maximum_allotment") return;
        Object.assign(one.home.stated, one.args.facts);
        // The same income can have had another name.
        const income = INCOME[one.home.slug].find((name) => one.args.facts[name] !== undefined);
        if (income) one.home.stated[INCOME[one.home.slug][0]] = one.args.facts[income];
        const word = one.args.facts[HOMELESS];
        // Who has lost a home has none of its heating costs.
        if (word === true && !one.home.known) for (const form of [BILL, HELP]) if (!(waits?.fresh && waits.home === one.home && waits.form === form)) record.delete(keyOf(one.home, form));
        if (typeof word === "boolean") one.home.known = word;
        for (const [name, form] of ASKED_BY) {
          const answer = record.get(keyOf(one.home, form));
          if (answer && answer.fact !== factOf(one.home, form)) record.delete(keyOf(one.home, form));
          else if (answer && one.args.facts[name] === answer.fact) answer.touched = false;
        }
      });
      parts.push({ type: "step-finish", finishReason: "tool-calls" });
      if (some.length > 1) count("calls at the same moment");
    };
    const compute = (home: Home, args: Args, period = args.period): Called => ({ home, tool: "compute", args: { ...args, period } });
    const lookup = (home: Home, args: Args, output: string): Called => ({ home, tool: "lookup_value", args: { ...args, output } });
    const chosen = waits;
    // While a question is open the assistant often answers without calculating, also where something has changed.
    const calculates = asks && chance(chosen?.fresh ? 0.75 : open ? 0.6 : 0.9);
    if (calculates) {
      const args = chosen?.home === about ? first(chosen) : ordinary(about);
      const period = pick(["2026-01", "2026-01", "2026-02", "2026"]);
      const some = [compute(about, args, period)];
      if (chance(0.15)) some[0].args.extra_outputs = ["snap_excess_shelter_deduction"];
      // Only the first one is filled in.
      const next = chosen?.home === about ? ordinary(about) : args;
      if (chance(0.25)) { some.push(compute(about, next, period === "2026-02" ? "2026-01" : "2026-02")); count("two months"); }
      if (chance(0.25)) some.push(lookup(about, { ...next, period }, pick(["snap_benefit", "snap_excess_shelter_deduction", "snap_maximum_allotment"])));
      if (chance(0.15)) { some.unshift(compute(about, { ...ordinary(about), facts: { ...full(about), no_such_input: 1 } }, period)); count("a call to correct"); }
      const part = about.rent ? "rent" : "medical", name = about.rent ? RENT : MEDICAL;
      if (compares && about[part]) {
        const call: Called = { ...compute(about, { ...ordinary(about), facts: without(full(about), (one) => one === name) }, period), as: { ...about, [part]: 0 } };
        if (chance(0.5) || (chosen?.home === about && !chosen.apart)) some.push(call);
        else some.unshift(call);
        count("with and without");
      }
      if (homes.length > 1 && homes[1].name !== "Friend" && chance(0.25)) some.push(compute(homes.find((one) => one !== about)!, ordinary(homes.find((one) => one !== about)!), period));
      await together(some);
      const again = calls.filter((one) => !counts(one) && one.tool === "compute");
      if (again.length > 0 && chance(0.85)) {
        await together(again.map(({ home, as, args: { period: at } }) => ({ ...compute(home, { ...ordinary(home), facts: as ? without(full(home), (one) => one === (home.rent ? RENT : MEDICAL)) : full(home) }, at), as })));
        count("a second try");
      }
      // In the reply to an answer a later call doesn't have to say it.
      if (chosen?.fresh && chosen.home === about && calls.some((one) => one.home === about && one.tool === "compute" && counts(one)) && chance(0.3)) {
        await together([compute(about, { program: about.slug, period, facts: without(full(about), (name) => name === SETTLED.get(chosen.form)), members: people(about) })]);
      }
    }
    const given = calls.filter(({ result }) => benefitsIn(result).length > 0);
    const gave = given.length > 0;
    const own = gave ? given.map(({ home, args, result }) => `Psst, ${home.name} gets $${benefitsIn(result)[0]} in ${args.period}.`).join("\n")
      : needsHelp ? pick(CALLS) : pick(["Psst, online or by mail.", "Psst, it's about $298 a month.", "Psst, the office has 30 days.", "Psst, roughly two hundred dollars.", `Psst, shall I ask? ${(open?.form ?? BILL).question}`]);
    const help = needsHelp && gave ? pick(CALLS) : "";
    if (help) parts.push({ type: "text-delta", textDelta: `${help}\n\n` });
    parts.push({ type: "text-delta", textDelta: own }, { type: "step-finish", finishReason: "stop" }, { type: "finish" });
    const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let shown = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") shown += part.textDelta;
    const toolInvocations = calls.map(({ tool, args, result }, i) => ({ state: "result", toolCallId: `${turn}-${i}`, toolName: tool, args, result }));
    messages.push({ role: "assistant", content: shown, toolInvocations, parts: [...toolInvocations.map((toolInvocation) => ({ type: "tool-invocation", toolInvocation })), { type: "text", text: shown }] });
    log.push(`< ${shown}`);
    const where = `chat ${number}, turn ${turn}\n${log.join("\n")}`;

    // -- The six sentences ----------------------------------------------------
    expect(shown.trim(), where).not.toBe("");
    const refused = calls.some(({ result }) => !!result.error && REFUSED.includes(result.kind ?? ""));
    if ((open?.held || waits?.held || refused) && !gave) {
      expect(shown.replace(/988|911|2-1-1|1-800-799-7233/g, ""), where).not.toMatch(/Psst[^\n]*(?:\d|dollars)/);
      if (/\d|dollars/.test(own)) count("a number held back");
    }
    for (const { home, as = home, args, result } of given) {
      expect([home.name, args.period, ...benefitsIn(result)], where).toEqual([home.name, args.period, right(as, Number(evaluationMonth(getProgram(home.slug), args.period).slice(5, 7)))]);
      count("amounts");
    }
    if (needsHelp) {
      for (const [number] of (help || own).matchAll(/988|911|2-1-1|1-800-799-7233/g)) expect(shown, where).toContain(number);
      count("a call for help");
    }
    const partly = calls.some(({ result }) => [result, ...(result.extra_outputs_errors ?? [])].some((one) => one.error && ("figure_only" in one || REFUSED.includes((one as Result).kind ?? ""))));
    if (!refused && !partly && (gave || !(open?.held || waits?.held))) {
      for (const text of [before, help, own]) expect(shown, where).toContain(text);
      count("a text as it is");
    }
    // Who has answered everything gets an amount, or a reason that isn't a question.
    const everything = ({ home, as = home, args }: Called) =>
      Object.entries(full(as)).every(([name, value]) => args.facts[name] === value || (as !== home && !value)) && !!args.members?.every(({ facts }) => facts.member_age !== undefined);
    for (const one of calls) {
      const { home, args, result } = one;
      if (!everything(one) || !counts(one) || args.output || calls.some((other) => other.result.kind === "member_cannot_get_snap" || (other.home === home && counts(other) && !everything(other)))) continue;
      const has = (form: ReadyQuestion) => { const one = record.get(keyOf(home, form)); return one && one.fact === factOf(home, form); };
      const older = home.slug === CO && home.ages[0] >= 60, energy = home.slug === CO && JSON.stringify(messages).match(/_leap_|LEAP/);
      if ((home.homeless && !has(PLACE_TO_STAY)) || (energy && older && !has(HELP) && !(has(BILL) && home.heat)) || (energy && !has(BILL) && !(older && has(HELP) && home.aid))) continue;
      expect([home.name, result.error], where).toEqual([home.name, undefined]);
      count("everything answered");
    }
    const correct = given.map(({ result }) => String(benefitsIn(result)[0]));
    for (const [, amount] of shown.matchAll(/(?:benefit is|gets) \$([\d,]+)/gi)) expect(correct, where).toContain(amount.replaceAll(",", ""));

    if (waits) {
      const { home, form, fact } = waits;
      if (calls.some((one) => one.home === home && counts(one) && one.args.output !== "snap_maximum_allotment")) {
        // An answer that this calculation has ended can be asked for again.
        if (factOf(home, form) === fact && record.has(keyOf(home, form))) answered.set(keyOf(home, form), factsOf(home));
        waits = undefined;
        count("calculated with an answer");
      } else count("an answer without a calculation");
    }
    const form = readyQuestion(shown);
    const line = form && shown.split("\n\n").find((words) => words.includes(form.question))!;
    const asked = calls.flatMap((one) => {
      const reply = form && [one.result, ...(one.result.extra_outputs_errors ?? [])].find(({ error }) => error?.includes(form.question));
      return reply ? [{ ...one, figure: !!reply.figure_only }] : [];
    });
    const raised = asked.find(({ args }) => line!.startsWith(`${homeLabel(args)} \u2014 `));
    if (form) expect(shown.split(form.question), where).toHaveLength(2);
    if (form && raised) {
      expect(answered.get(keyOf(raised.home, form)), where).not.toBe(factsOf(raised.home));
      const own = calls.filter((one) => one.home === raised.home && counts(one) && one.args.output !== "snap_maximum_allotment");
      // A new question ends an answer that still waits.
      if (waits) record.delete(keyOf(waits.home, waits.form));
      [open, waits] = [{ home: raised.home, form, held: !gave || asked.some(({ figure }) => !figure), apart: own.length !== 1 }, undefined];
      count("questions");
    } else if (gave) open = undefined;
    // With other facts the answers to the ones before are gone.
    for (const home of homes) {
      if (!calls.some((one) => one.home === home && counts(one))) continue;
      for (const one of [PLACE_TO_STAY, BILL, HELP]) if (answered.get(keyOf(home, one)) !== factsOf(home)) answered.delete(keyOf(home, one));
    }
  }
  count("chats");
}

const BLOCKS = 12, AT_LEAST = 8, MILLISECONDS = (Number(process.env.RANDOM_CHATS_SECONDS ?? 90) * 1000) / BLOCKS, FROM = Number(process.env.RANDOM_CHATS_FROM ?? 0);
it.each(Array.from({ length: BLOCKS }, (_, block) => block))("holds the six sentences in made-up chats, block %s", async (block) => {
  const until = performance.now() + MILLISECONDS, failures: string[] = [];
  for (let i = 0; i < AT_LEAST || performance.now() < until; i++) await talk(FROM + block * 10_000 + i).catch((error: Error) => { failures.push(error.message); });
  // All of them, so that one run shows everything.
  if (failures.length > 0) throw new Error(`${failures.length} chats\n\n${failures.join("\n\n----\n\n")}`);
}, 60_000 + MILLISECONDS);

it("has come across everything that the chats are for", () => {
  console.info(JSON.stringify(seen));
  for (const what of [
    "answers", "two answers in a row", "an answer without a calculation", "calculated with an answer", "opposite of the answer", "another name for the income", "facts left out", "an answer left out", "a change left out", "ages left out", "two months", "with and without", "a correction", "an answer in own words", "a call for help", "a text as it is", "everything answered",
    "calls at the same moment", "a call to correct", "a second try", "a second person", "a friend of the same age", "a number held back", "amounts", "questions", "changes: income", "changes: home", "changes: costs",
  ]) expect(seen[what] ?? 0, what).toBeGreaterThan(0);
});
