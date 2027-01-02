import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { BILL, CHOOSE, HELP, PLACE_TO_STAY, readyAnswers, readyQuestion, type ReadyQuestion } from "./copy";
import { answerStream } from "./paused-answer";
import type { Facts } from "./request-builder";
import type { Given } from "./snap-given";
import { memberFacts, SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { homeLabel } from "./snap-members";
import { afterCall, ASK_AGES, missingAges, readyAnswer, readyHistory, settle, stillHomeless, WITHOUT_AGES, type ReadyHistory } from "./snap-questions";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const PLACE = "Does your household pay anything for a place to stay in the month, or expect to? A motel, a shelter's fee or a share of somebody's rent counts.";
const [HOMELESS, FREE, COSTS, RENT] = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month", "homeless_household_has_shelter_costs", "household_shelter_costs_incurred"];
const HEATING = "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage";
const [LEAP, PHONE] = ["household_received_leap_or_e_ebt_payment_within_previous_12_months", "household_pays_telephone_service_cost"];
const [FLAG, DATE, DAY] = ["initial_application_month", "application_date", "application_for_initial_month_benefits_day_of_month"];
const people = (program: string, facts: Facts, ...own: Facts[]) => ({ program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: own.length, ...facts }, members: own.map((one) => ({ facts: one })) });
/** The app's question on this call, and the visitor's reply. */
const reply = (args: ReturnType<typeof people>, form: ReadyQuestion, text: string): ChatTurn[] => [
  { role: "assistant", text: `${homeLabel(args)} — ${form.question}`, calls: [{ args, result: { kind: "fact_missing", error: form.question } }] }, { role: "user", text },
];

const said = ({ answers }: ReadyHistory) => answers.map(({ form, answer }) => [form, answer]);

describe("questions with ready answers", () => {
  it("are three, each with whole sentences that no other one has", () => {
    expect(PLACE_TO_STAY.question).toBe(PLACE);
    expect(readyAnswers(PLACE_TO_STAY)).toEqual(["Yes, we pay something for a place to stay in the month, or expect to.", "No, we don't pay or expect to pay for a place to stay in the month."]);
    expect(readyAnswers(BILL)).toEqual(["Yes, we pay or expect to pay for heating or cooling separately.", "No, we don't pay or expect to pay for heating or cooling separately."]);
    const all = [HELP, BILL, PLACE_TO_STAY];
    for (const form of all) {
      expect(readyQuestion(`Colorado, 1 person, age 40 — Axiom can't give an amount without this: ${form.question} If you don't know, ask.`)).toBe(form);
      for (const sentence of readyAnswers(form)) for (const other of all) expect(readyAnswer(other, sentence)).toBe(other === form ? sentence : undefined);
    }
    expect(readyQuestion("Here is your amount.")).toBeUndefined();
  });

  it.each([PLACE_TO_STAY, BILL])("$question stays open after every other reply", (form) => {
    const args = people(CO, {}, { member_age: 40 });
    const free = [
      "Yes.", "No.", "Yes", "no", "I don't know.", "We pay nothing.", "We pay $300 for a motel.", "I sleep in my car.", "My sister lets us stay for free.", "Someone else pays for us.", "I also get TANF.", "That was before income taxes.", "Sometimes.", "We expect to pay.", "Nothing, but my brother pays.",
      "This month.", "I apply on the 16th.", "February.", "Both.", "I already applied.", "No, we don't pay for a place to stay", "Yes, we pay for heating",
      ...readyAnswers(form).flatMap((sentence) => [`${sentence} But not always.`, `I think ${sentence}`, sentence.replace("we pay", "we do pay").replace("don't", "do not")]),
    ].filter((text) => readyAnswer(form, text) === undefined);
    expect(free.length).toBeGreaterThanOrEqual(25);
    for (const text of free) {
      const history = readyHistory(reply(args, form, text));
      expect([history.answers.length, history.pending?.form], text).toEqual([0, form]);
    }
    for (const sentence of readyAnswers(form)) for (const text of [sentence, sentence.slice(0, -1).toUpperCase(), ` ${sentence.replaceAll(" ", "  ")}\n`, sentence.replaceAll("'", "\u2019")]) {
      const history = readyHistory(reply(args, form, text));
      expect(said(history), text).toEqual([[form, sentence]]);
      expect(history.pending).toBeUndefined();
    }
  });

  it("counts under how many answers without a calculation the question stood, and keeps it until an answer, an amount or somebody else", () => {
    const args = people(CO, { [HOMELESS]: true }, { member_age: 40 });
    const chat: ChatTurn[] = reply(args, PLACE_TO_STAY, "How do I apply?");
    expect(readyHistory(chat).pending).toMatchObject({ form: PLACE_TO_STAY, call: args, shown: 0, text: `Colorado, 1 person, age 40 \u2014 ${CHOOSE} ${PLACE}` });
    const once: ChatTurn[] = [...chat, { role: "assistant", text: `At your county.\n\n${readyHistory(chat).pending!.text}` }, { role: "user", text: "Thanks." }];
    expect(readyHistory(once).pending).toMatchObject({ call: args, shown: 1 });
    const later: ChatTurn[] = [...once, { role: "assistant", text: "You're welcome." }, { role: "user", text: "And?" }];
    expect(readyHistory(later).pending).toMatchObject({ call: args, shown: 1 });
    // The same calculation once more counts on, and one with other facts starts anew, also with another income.
    expect(readyHistory([...later, ...reply(args, PLACE_TO_STAY, "And?")]).pending).toMatchObject({ shown: 1 });
    for (const more of [{ [RENT]: 200 }, { snap_countable_earned_income: 900 }] as Facts[]) expect(readyHistory([...later, ...reply(people(CO, { [HOMELESS]: true, ...more }, { member_age: 40 }), PLACE_TO_STAY, "And?")]).pending, JSON.stringify(more)).toMatchObject({ shown: 0 });
    // An amount of SNAP ends it. Another result doesn't.
    const given = (result: object): ChatTurn[] => [...later, { role: "assistant", text: "Here it is.", calls: [{ args, result }] }, { role: "user", text: "Every month?" }];
    for (const result of [{ outputs: [{ name: "snap_benefit", value: 298 }] }, { name: "snap_monthly_allotment", value: 0 }]) expect(readyHistory(given(result)).pending, JSON.stringify(result)).toBeUndefined();
    for (const result of [{ name: "snap_gross_monthly_income", value: 1100 }, { name: "snap_maximum_allotment", value: 298 }, { kind: "fact_missing", error: PLACE }]) expect(readyHistory(given(result)).pending, JSON.stringify(result)).toBeDefined();
    expect(said(readyHistory([...later, { role: "user", text: PLACE_TO_STAY.yes }]))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.yes]]);
    for (const text of ["Now for my friend.", "A different household.", "And my sister? She's 40 too.", "My brother is also homeless."]) expect(readyHistory([...later, { role: "user", text }]).pending, text).toBeUndefined();
    for (const text of ["My sister lets us stay for free.", "I live with my friend and my son.", "I pay for my mother."]) expect(readyHistory([...later, { role: "user", text }]).pending, text).toBeDefined();
  });

  it("holds for its household from then on, until a call says the opposite or somebody has written about it", () => {
    const own = { member_age: 40 }, call = (more: Facts, person: Facts = own) => people(CO, more, person);
    type Later = Facts | ReturnType<typeof people>;
    const args = (more: Later) => ("program" in more ? more as ReturnType<typeof people> : call(more as Facts));
    const turn = (more: Later, result: object = {}, text = "And then?"): ChatTurn[] => [{ role: "assistant", text: "$210", calls: [{ args: args(more), result }] }, { role: "user", text }];
    /** The chat after the answer: the first call is the one of the reply to it. */
    const history = (first: Facts, form: ReadyQuestion, answer: string, ...later: Later[]) => readyHistory([...reply(call(first), form, answer), ...later.flatMap((more) => turn(more))]);
    const asks = (more: Later, past: ReadyHistory) => settle({ ...args(more), program: getProgram(CO)! }, past).ready.map(({ says }) => says);
    const [PAY, MEDICAL] = ["snap_countable_earned_income", "total_medical_expenses"];
    const [paid, free] = [{ [LEAP]: true, [RENT]: 700, [HEATING]: true }, { [LEAP]: true, [RENT]: 700 }];
    // The first calculation after the answer takes it, whatever else that call says or leaves out.
    for (const more of [paid, free, {}, { [RENT]: 900, [PAY]: 1000 }] as Later[]) expect(asks(more, history(free, BILL, BILL.no)), JSON.stringify(more)).toEqual([]);
    // Then it's a fact of the household, also in a call that leaves it out, whatever else is new, different or missing.
    const others = [free, { ...free, [PAY]: 1000 }, { ...free, retirement_disability_payments: 400 }, { [RENT]: "700" }, { ...free, [RENT]: 750 }, { ...free, [MEDICAL]: 50 }, { [LEAP]: true }, people(CO, free, { ...own, member_is_pregnant: true })] as Later[];
    for (const more of others) for (const answer of [BILL.no, BILL.yes]) for (const first of [free, paid]) expect(asks(more, history(free, BILL, answer, first, free)), JSON.stringify([more, answer, first])).toEqual([]);
    for (const [answer, same] of [[BILL.no, { ...free, [HEATING]: false }], [BILL.yes, paid]] as const) expect(asks(same, history(free, BILL, answer, free, free))).toEqual([]);
    // Once the visitor has written about the heat or the home, a call that leaves the bill out can mean that it's in the rent now. One that says it holds, and settles that.
    for (const text of ["The heat is in the rent now.", "It's included.", "We've moved.", "The gas company closed the account.", "My landlord took it over.", "Not any more.", "Sorry, I meant no.", "maria has the same but she never got any help from the state", "My aunt too, with no help at all.", "Mi hermana gana lo mismo, sin ayuda."]) {
      const since = (...more: Later[]) => readyHistory([...reply(call(free), BILL, BILL.yes), ...turn(free, {}, text), ...more.flatMap((one) => turn(one))]);
      expect([asks(free, since()), asks(paid, since()), asks({ ...free, [HEATING]: false }, since()), asks(free, since(paid))], text).toEqual([[BILL.question], [], [BILL.question], []]);
      // A "no" is also what the rules take where a call leaves the bill out.
      expect(asks(free, readyHistory([...reply(call(free), BILL, BILL.no), ...turn(free, {}, text)])), text).toEqual([]);
    }
    // So it is with help with energy costs.
    const older = { member_age: 70, snap_member_is_elderly_or_disabled: true }, aided = call({ [RENT]: 700 }, older);
    for (const text of ["maria has the same but she never got any help from the state", "My aunt too, with no help at all.", "Mi hermana nunca lo tuvo."]) {
      const since = readyHistory([...reply(aided, HELP, HELP.yes), ...turn(aided, {}, text)]);
      expect([asks(aided, since), asks(call({ [RENT]: 700, [LEAP]: true }, older), since), asks(call({ [RENT]: 700, [LEAP]: false }, older), since)].map((one) => one.includes(HELP.question)), text).toEqual([true, false, true]);
    }
    // A raise says nothing on it, and the "yes" goes along.
    const raised = settle({ ...aided, facts: { ...aided.facts, [PAY]: 1500 }, program: getProgram(CO)! }, readyHistory([...reply(aided, HELP, HELP.yes), ...turn(aided, {}, "I got a raise, it's $1,500 now.")]));
    expect([raised.ready, raised.options.facts![LEAP], raised.options.facts![PAY]]).toEqual([[], true, 1500]);
    // So it is over an answer that nothing was calculated with yet.
    const words = (text: string) => readyHistory([...reply(call(free), BILL, BILL.yes), { role: "assistant", text: "Thanks." }, { role: "user", text }]);
    expect([asks(free, words("And how much is it?")), asks(free, words("No, the heat is in the rent."))]).toEqual([[], [BILL.question]]);
    // Somebody else of the same age starts anew.
    for (const text of ["And a colleague of 40 with $600 a month?", "What about my grandmother?", "And another person, also 40?"]) expect(said(readyHistory([...reply(call(free), BILL, BILL.yes), ...turn(free, {}, text)])), text).toEqual([]);
    // A call without the age can be somebody else's. It changes nothing for this household.
    expect(asks(people(CO, free, {}), history(free, BILL, BILL.no, free))).toEqual([BILL.question]);
    expect(asks(free, history(free, BILL, BILL.no, free, people(CO, free, {})))).toEqual([]);
    // "We do pay a heating bill", or the heat is in the rent after all. The answer counts as said, not what the call said before it.
    for (const before of [free, paid, { ...free, [HEATING]: false }]) expect(asks(paid, history(free, BILL, BILL.no, before)), JSON.stringify(before)).toEqual([BILL.question]);
    expect(asks(paid, history(paid, BILL, BILL.no, paid))).toEqual([BILL.question]);
    expect(asks({ ...free, [HEATING]: false }, history(free, BILL, BILL.yes, paid))).toEqual([BILL.question]);
    expect(asks(free, history(paid, BILL, BILL.no, paid, paid))).toEqual([BILL.question]);
    // A call that calculated nothing, for the assistant to correct, says nothing of the household.
    for (const result of [{ error: "unknown input", suggestions: [] }, { kind: "household_facts_missing", error: "?" }]) expect(asks(free, readyHistory([...reply(call(free), BILL, BILL.no), ...turn(free), ...turn({ [RENT]: 5 }, result)]))).toEqual([]);
    // Two answers of one household each hold by themselves. Who pays a heating bill needs no help.
    const old = { member_age: 70, snap_member_is_elderly_or_disabled: true };
    const both = readyHistory([...reply(call(free, old), HELP, HELP.no), ...reply(call(free, old), BILL, BILL.yes), ...turn(call(free, old))]);
    for (const more of [{ [LEAP]: false, [HEATING]: true }, { [LEAP]: false }, { [LEAP]: true }, { [LEAP]: true, [HEATING]: true }] as Facts[]) expect(asks(call({ [RENT]: 700, ...more }, old), both), JSON.stringify(more)).toEqual([]);
    const neither = readyHistory([...reply(call(free, old), HELP, HELP.no), ...reply(call(free, old), BILL, BILL.no), ...turn(call(free, old))]);
    for (const [more, open] of [[{}, []], [{ [LEAP]: false }, []], [{ [LEAP]: false, [HEATING]: true }, [BILL.question]], [{ [LEAP]: true }, [HELP.question]]] as Array<[Facts, string[]]>) expect(asks(call({ [RENT]: 700, ...more }, old), neither), JSON.stringify(more)).toEqual(open);
    // A motel, and nothing to pay any more.
    const homeless = { [HOMELESS]: true };
    for (const more of [{}, { [FREE]: true }, { [COSTS]: false }, { [RENT]: 0 }] as Facts[]) expect(asks({ ...homeless, ...more }, history(homeless, PLACE_TO_STAY, PLACE_TO_STAY.no, homeless)), JSON.stringify(more)).toEqual([]);
    for (const before of [homeless, { ...homeless, [RENT]: 200 }]) for (const more of [{ [RENT]: 200 }, { [COSTS]: true }] as Facts[]) expect(asks({ ...homeless, ...more }, history(before, PLACE_TO_STAY, PLACE_TO_STAY.no, before)), JSON.stringify([before, more])).toEqual([PLACE]);
    for (const more of [{}, { [RENT]: 200 }, { [RENT]: 200, [COSTS]: true }, { [RENT]: 400, [COSTS]: true }] as Facts[]) expect(asks({ ...homeless, ...more }, history({ ...homeless, [RENT]: 200 }, PLACE_TO_STAY, PLACE_TO_STAY.yes, { ...homeless, [RENT]: 200 })), JSON.stringify(more)).toEqual([]);
    for (const more of [{ [FREE]: true }, { [COSTS]: false }, { [RENT]: 200, [COSTS]: true, [FREE]: true }] as Facts[]) expect(asks({ ...homeless, ...more }, history({ ...homeless, [RENT]: 200 }, PLACE_TO_STAY, PLACE_TO_STAY.yes, { ...homeless, [RENT]: 200 })), JSON.stringify(more)).toEqual([PLACE]);
    expect(asks({ [HOMELESS]: false, [RENT]: 900 }, history(homeless, PLACE_TO_STAY, PLACE_TO_STAY.yes, homeless))).toEqual([]);
    // A table value says nothing of the household.
    const looked = [...reply(call(free), BILL, BILL.no), ...turn(free), { role: "assistant" as const, text: "$298", calls: [{ args: { ...call({}), output: "snap_maximum_allotment" }, result: {} }] }, { role: "user" as const, text: "And mine?" }];
    expect(asks(free, readyHistory(looked))).toEqual([]);
  });

  it("remembers that a household is homeless, and asks the assistant where a call names a rent without a word on it", () => {
    const own = { member_age: 40 }, homeless = people(CO, { [HOMELESS]: true }, own);
    const turn = (facts: Facts, program = CO): ChatTurn[] => [{ role: "assistant", text: "$210", calls: [{ args: people(program, facts, own), result: {} }] }, { role: "user", text: "And then?" }];
    const known = (facts: Facts, chat: ChatTurn[]) => {
      const { options } = settle({ ...people(CO, facts, own), program: getProgram(CO)! }, readyHistory(chat));
      return [memberFacts(options)[0][HOMELESS], stillHomeless(options, readyHistory(chat))?.error];
    };
    const [open, yes] = ["How do I apply?", PLACE_TO_STAY.yes].map((text) => reply(homeless, PLACE_TO_STAY, text));
    const asks = "Is your household still homeless?";
    // While the question is open, after the answer, and also once another fact has taken the answer back.
    // A calculation that needed no question counts too.
    const given = turn({ [HOMELESS]: true });
    for (const chat of [given, open, yes, [...yes, ...given], [...yes, ...given, ...turn({ [COSTS]: false })]]) expect(known({ snap_countable_earned_income: 900 }, chat)).toEqual([true, undefined]);
    // So does a question on a figure by itself.
    const figure: ChatTurn[] = [{ role: "assistant", text: "That figure turns on your home.", calls: [{ args: { ...homeless, output: "snap_excess_shelter_deduction" }, result: { error: PLACE, figure_only: true } }] }, { role: "user", text: "And then?" }];
    for (const chat of [given, open, figure, [...yes, ...given]]) {
      expect(known({ [RENT]: 700 }, chat)).toEqual([undefined, asks]);
      for (const word of [true, false]) expect(known({ [RENT]: 700, [HOMELESS]: word }, chat)).toEqual([word, undefined]);
    }
    // Also in the reply to the answer.
    expect(known({ [RENT]: 300 }, yes)).toEqual([undefined, asks]);
    // Somebody who has a home since, somebody else, another State, and a chat that never came to it.
    for (const chat of [[...yes, ...turn({ [HOMELESS]: false, [RENT]: 700 })], [...yes, { role: "user" as const, text: "And for my friend?" }], turn({ [HOMELESS]: false }), ASKED]) expect(known({ [RENT]: 700 }, chat)).toEqual([undefined, undefined]);
    expect(stillHomeless({ ...people(NY, { [RENT]: 700 }, own), program: getProgram(NY)! }, readyHistory(open))).toBeNull();
  });

  it("waits alone for the first calculation of its household, which counts as it stands", () => {
    const [one, two] = [people(CO, { [HOMELESS]: true, total_medical_expenses: 20, snap_countable_earned_income: 300 }, { member_age: 40 }, { member_age: 5, member_is_us_citizen: false }), people(CO, { [HOMELESS]: true }, { member_age: 30 })];
    const clicked = reply(one, PLACE_TO_STAY, PLACE_TO_STAY.yes);
    const thanks: ChatTurn = { role: "assistant", text: "Thanks." };
    // Another answer to the same question, or the next question, ends one that nothing was calculated with.
    expect(said(readyHistory([...clicked, thanks, { role: "user", text: PLACE_TO_STAY.no }]))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no]]);
    const second = [...clicked, thanks, { role: "user" as const, text: "And somebody of 30?" }, ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.no)];
    expect(said(readyHistory(second))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no]]);
    const run = (call: ReturnType<typeof people> | { program: string; facts: Facts; members?: Array<{ facts: Facts }> }, chat = clicked) => settle({ ...call, program: getProgram(CO)! }, readyHistory(chat));
    // Nothing of the question's calculation comes back: what the call leaves out can be over.
    const calls: Array<Parameters<typeof run>[0]> = [one, people(CO, {}, { member_age: 40 }, {}), { program: CO, facts: { household_size: 2, member_age: 40 } }, people(CO, { total_medical_expenses: 60 }, {}, { member_age: 5 })];
    for (const call of calls) {
      const { options, ready } = run(call), own = (args: { facts?: Facts; members?: Array<{ facts?: Facts }> }) => [args.facts!.total_medical_expenses, args.facts!.snap_countable_earned_income, args.members?.map(({ facts }) => [facts!.member_age, facts!.member_is_us_citizen])];
      expect([own(options), options.facts![COSTS], ready], JSON.stringify(call)).toEqual([own(call), true, []]);
    }
    // A call without any age is for a household of its own, in that reply and after it, and the answer goes on waiting.
    const bare = { program: CO, facts: { [HOMELESS]: true } };
    const then = readyHistory([...clicked, { role: "assistant", text: "$270", calls: [{ args: bare, result: {} }] }, { role: "user", text: "And?" }]);
    expect(settle({ ...one, facts: { ...one.facts, [COSTS]: true }, program: getProgram(CO)! }, then).ready).toEqual([]);
    for (const past of [readyHistory(clicked), then]) expect(settle({ ...bare, program: getProgram(CO)! }, past).ready.map(({ says }) => says)).toEqual([PLACE]);
  });

  it("needs an age in every call once somebody has said one, and in Colorado once somebody has spoken of help with energy costs", () => {
    const old = { member_age: 70, snap_member_is_elderly_or_disabled: true }, facts = { household_size: 1, [RENT]: 700 }, user = (text: string): ChatTurn => ({ role: "user", text });
    const asks = (chat: ChatTurn[], call: { program: string; facts: Facts; members?: Array<{ facts: Facts }> }, told?: boolean) => missingAges({ ...call, program: getProgram(call.program)! }, readyHistory(chat), told)?.error;
    const bare = (program = CO, more: Facts = {}) => [{ program, facts: { ...facts, ...more } }, { program, facts: { ...facts, ...more }, members: [{ facts: {} }] }, { program, facts: { ...more } }];
    for (const program of [CO, NY, "us-ca-snap"]) {
      const args = people(program, facts, old), calculated: ChatTurn = { role: "assistant", text: "$150", calls: [{ args, result: {} }] };
      const refused: ChatTurn = { role: "assistant", text: "", calls: [{ args, result: { kind: "household_facts_missing", error: "" } }] };
      for (const call of bare(program)) {
        // After a call that named one, with an amount or without, and after a typed one. The assistant is told once.
        for (const chat of [[user("SNAP?"), calculated, user("And with $1,380?")], [user("SNAP?"), refused, user("$500")], [user("I'm 70. SNAP?")]]) expect([asks(chat, call), asks(chat, call, true)], JSON.stringify(call)).toEqual([WITHOUT_AGES, undefined]);
        expect(asks([user("SNAP? We're 3 and I make $1,800.")], call)).toBeUndefined();
      }
      // So it is for a household of another size or in another State.
      const chat = [user("SNAP?"), calculated, user("And for two?")];
      for (const call of [{ program, facts: { household_size: 2 } }, { program: program === CO ? NY : CO, facts }]) expect([asks(chat, call), asks(chat, call, true)]).toEqual([WITHOUT_AGES, undefined]);
      // One age is enough, for anybody and under either name.
      for (const call of [args, people(program, facts, {}, { member_age: 5 }), { program, facts: { ...facts, member_age: 40 } }]) expect(asks(chat, call)).toBeUndefined();
    }
    // A tax isn't SNAP.
    const tax = { program: "us-oasdi-wage-tax", facts: {} };
    expect(asks([user("My taxes?"), { role: "assistant", text: "$0", calls: [{ args: { ...tax, members: [{ facts: { member_age: 40 } }] }, result: {} }] }, user("And now?")], tax)).toBeUndefined();
    // Help with energy costs: without an age there's no amount, however often it is left out.
    const args = people(CO, { ...facts, [LEAP]: true }, old);
    for (const call of bare(CO, { [LEAP]: true })) for (const chat of [reply(args, HELP, HELP.yes), reply(args, HELP, HELP.no), reply(args, BILL, BILL.no), [user("I'm 70 and got LEAP.")]]) for (const told of [false, true]) expect(asks(chat, call, told), JSON.stringify([call, chat])).toBe(WITHOUT_AGES);
    for (const [program, without] of [[CO, WITHOUT_AGES], [NY, undefined]] as const) expect(asks([user("I'm 70 and got LEAP.")], bare(program)[0], true)).toBe(without);
    // The visitor is asked once, and only if nobody has said an age.
    for (const text of ["I got LEAP, $1,400 a month, rent 700.", "LEAP. A family of 3 in Denver, 40 hours a week at $15.50.", "Nobody is 60 or over. We got LEAP 2 months ago.", "LEAP. Nobody is 60 or disabled.", "I'm over 60 and got LEAP.", "LEAP. My mother is over 60, and nobody is 65.",
      "We're 4, and I'm 5 months pregnant. LEAP.", "LEAP. There are 4 of us, my pay is 18 an hour, and I apply on the 16th."]) expect(asks([user(text)], bare()[0]), text).toBe(ASK_AGES);
    for (const text of ["im 40 in denver, got leap", "LEAP. We're 3 people, ages 45, 14 and 6.", "We got LEAP. I'm 27, with a pregnant roommate of 25.", "LEAP. I\u2019m 62, alone.", "LEAP. We are 45 and 50.", "I got LEAP. 42 years old.", "LEAP. Tengo 40 a\u00f1os."]) expect(asks([user(text)], bare()[0]), text).toBe(WITHOUT_AGES);
    expect(asks([user("I got LEAP."), { role: "assistant", text: ASK_AGES }, user("Thanks")], bare()[0])).toBe(WITHOUT_AGES);
    // Nothing is filled in.
    for (const call of bare()) expect(memberFacts(settle({ ...call, program: getProgram(CO)! }, readyHistory(reply(args, HELP, HELP.yes))).options)[0].member_age).toBeUndefined();
  });

  it("knows the household of a question by any way of leaving out the ages", () => {
    const facts = { [HOMELESS]: true, household_size: 2 }, forms = [{ program: CO, facts }, { program: CO, facts, members: [{ facts: {} }, { facts: {} }] }];
    const asked: ChatTurn = { role: "assistant", text: `${homeLabel(forms[0])} \u2014 ${PLACE}`, calls: forms.map((args) => ({ args, result: { kind: "fact_missing", error: PLACE } })) };
    for (const call of forms) expect(settle({ ...call, program: getProgram(CO)! }, readyHistory([asked, { role: "user", text: PLACE_TO_STAY.no }])).ready).toEqual([]);
  });

  it("keeps the household for the next question, also where the call that raised it left out one of the ages", () => {
    const old = { member_age: 70, snap_member_is_elderly_or_disabled: true }, args = people(CO, { [LEAP]: true, [RENT]: 700 }, old, { member_age: 6 }), short = people(CO, { [LEAP]: true }, old, {});
    const chat: ChatTurn[] = [...reply(args, HELP, HELP.no), { role: "assistant", text: `${homeLabel(short)} \u2014 ${BILL.question}`, calls: [{ args: short, result: { kind: "energy_aid_missing", error: BILL.question } }] }, { role: "user", text: BILL.no }];
    for (const call of [args, short]) expect(settle({ ...call, program: getProgram(CO)! }, readyHistory(chat)).ready).toEqual([]);
  });

  it("ends an earlier answer to the same question of any household that it can be for", () => {
    const [one, two, bare] = [people(CO, { [HOMELESS]: true }, { member_age: 40 }, { member_age: 5 }), people(CO, { [HOMELESS]: true }, { member_age: 40 }, {}), people(CO, { [HOMELESS]: true }, {}, {})];
    for (const [first, second] of [[one, two], [two, one], [one, bare]]) {
      const chat: ChatTurn[] = [...reply(first, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "$210", calls: [{ args: first, result: {} }] }, { role: "user", text: "And now?" }, ...reply(second, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      expect(said(readyHistory(chat))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no]]);
    }
    // Somebody of another age, and one without an age beside one with it: that can be somebody else.
    const other = people(CO, { [HOMELESS]: true }, { member_age: 41 }, { member_age: 5 });
    for (const [first, second] of [[one, other], [bare, one]]) expect(said(readyHistory([...reply(first, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "$210", calls: [{ args: first, result: {} }] }, { role: "user", text: "And now?" }, ...reply(second, PLACE_TO_STAY, PLACE_TO_STAY.no)]))).toHaveLength(2);
  });

  it("counts with a later answer, unless a message in between said the opposite", () => {
    const args = people(CO, { [HOMELESS]: true, [LEAP]: false }, { member_age: 40 });
    const amount: ChatTurn = { role: "assistant", text: "$210", calls: [{ args, result: { outputs: [{ name: "snap_benefit", value: 210 }] } }] };
    for (const words of [[], ["There's a motel to pay now."]]) {
      const between = words.flatMap((text): ChatTurn[] => [{ role: "user", text }, { role: "assistant", text: `${homeLabel(args)} \u2014 ${CHOOSE} ${BILL.question}` }]);
      const [asked, clicked] = reply(args, BILL, BILL.yes);
      const history = readyHistory([...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no), amount, { role: "user", text: "And with the heat?" }, asked, ...between, clicked]);
      const asks = (more: Facts) => settle({ ...people(CO, { [HOMELESS]: true, ...more }, { member_age: 40 }), program: getProgram(CO)! }, history).ready.map(({ says }) => says);
      expect([asks({}).includes(PLACE), asks({ [COSTS]: true }).includes(PLACE)]).toEqual([false, true]);
    }
    // The one that's over has no say in the other's household: with a home now, the answer on the heat stands.
    const [asked, clicked] = reply(args, BILL, BILL.yes), flat = { [HOMELESS]: false, [RENT]: 500, [LEAP]: false };
    const moved = { ...people(CO, flat, { member_age: 40 }), program: getProgram(CO)! };
    const after = afterCall(readyHistory([...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no), amount, { role: "user", text: "I have a flat now." }, asked, clicked]), moved);
    expect(said(after)).toEqual([[BILL, BILL.yes]]);
    expect(settle(moved, { ...after, answers: after.answers.map((one) => ({ ...one, first: undefined })) }).ready).toEqual([]);
  });

  it("counts for every call of its reply, side by side too", () => {
    const old = { member_age: 70, snap_member_is_elderly_or_disabled: true }, args = people(CO, { [RENT]: 500, [LEAP]: false }, old);
    const run = (history: ReadyHistory, ...calls: Facts[]) => {
      let now = history;
      return calls.map((facts) => {
        const call = { ...people(CO, facts, old), program: getProgram(CO)! }, { options, ready } = settle(call, now);
        now = afterCall(now, call);
        return [options.facts![RENT], ready.map(({ says }) => says)];
      });
    };
    // Two answers, of which one call says one and the next one leaves it out.
    const both = readyHistory([...reply(args, HELP, HELP.no), ...reply(args, BILL, BILL.no)]);
    expect(run(both, { [RENT]: 500, [HEATING]: false }, { [RENT]: 500 }, { [LEAP]: false })).toEqual([[500, []], [500, []], [undefined, []]]);
    // Somebody takes the answer back: both calls ask.
    const back = readyHistory([...reply(people(CO, { [HOMELESS]: true }, old), PLACE_TO_STAY, PLACE_TO_STAY.no), { role: "assistant", text: "Thanks." }, { role: "user", text: "There's a motel to pay now." }]);
    const paying = { ...people(CO, { [HOMELESS]: true, [COSTS]: true }, old), program: getProgram(CO)! };
    for (const history of [back, afterCall(back, paying)]) expect(settle(paying, history).ready.map(({ says }) => says)).toEqual([PLACE]);
  });

  it("gives every calculation of a reply its own facts and the answers, in any order", () => {
    const own = { member_age: 40 }, PAY = "snap_countable_earned_income", MEDICAL = "total_medical_expenses";
    const args = (more: Facts) => people(CO, { [HOMELESS]: true, ...more }, own), no: ChatTurn = { role: "user", text: PLACE_TO_STAY.no };
    const asked = (...calls: Facts[]): ChatTurn => ({ role: "assistant", text: `${homeLabel(args({}))} \u2014 ${PLACE}`, calls: calls.map((more) => ({ args: args(more), result: { kind: "fact_missing", error: PLACE } })) });
    // Now and without the job, with and without the medicine, from one calculation or both.
    for (const both of [[{ [PAY]: 800 }, {}], [{ [MEDICAL]: 80 }, {}], [{ [PAY]: 800, [MEDICAL]: 80 }, { [MEDICAL]: 80 }]] as Facts[][]) {
      for (const before of [both, both.slice(0, 1), both.slice(1)]) for (const cases of [both, [...both].reverse(), [...both, ...both]]) {
        let now = readyHistory([asked(...before), no]);
        for (const more of cases) {
          const { options, ready } = settle({ ...args(more), program: getProgram(CO)! }, now);
          expect([options.facts![PAY], options.facts![MEDICAL], options.facts![COSTS], ready], JSON.stringify([before, cases])).toEqual([more[PAY], more[MEDICAL], false, []]);
          now = afterCall(now, { ...args(more), program: getProgram(CO)! });
        }
      }
    }
  });

  it("ends every answer with a change of home that somebody has written about", () => {
    const own = { member_age: 70, snap_member_is_elderly_or_disabled: true }, housed = { [RENT]: 500, [LEAP]: false, [HOMELESS]: false }, homeless = { [LEAP]: false, [HOMELESS]: true };
    const call = (facts: Facts) => ({ ...people(CO, facts, own), program: getProgram(CO)! });
    const then = (facts: Facts, text = "And now?"): ChatTurn[] => [{ role: "assistant", text: "$210", calls: [{ args: people(CO, facts, own), result: {} }] }, { role: "user", text }];
    for (const [form, answer] of [[BILL, BILL.yes], [BILL, BILL.no], [HELP, HELP.yes], [HELP, HELP.no], [PLACE_TO_STAY, PLACE_TO_STAY.yes]] as const) {
      // What each call says on the home, and nothing on the answer.
      for (const [before, after] of [[housed, { [HOMELESS]: true }], [homeless, { [HOMELESS]: false }]] as Facts[][]) {
        if (form === PLACE_TO_STAY && before === housed) continue;
        const chat = [...reply(people(CO, before, own), form, answer), ...then(before)], history = readyHistory(chat);
        const same = { [HOMELESS]: before[HOMELESS] };
        expect([said(afterCall(history, call(same))), said(afterCall(history, call(after)))], `${answer} ${JSON.stringify(before)}`).toEqual([[[form, answer]], []]);
        // Also where nothing was calculated with the answer yet.
        const waits = readyHistory([...reply(people(CO, before, own), form, answer), { role: "assistant", text: "Thanks." }, { role: "user", text: "And now?" }]);
        expect(afterCall(waits, call(after)).answers.filter(({ over }) => !over)).toEqual([]);
      }
    }
  });

  it("remembers that somebody has written something since an answer, also after a click on another question", () => {
    const own = { member_age: 70, snap_member_is_elderly_or_disabled: true }, args = people(CO, { [RENT]: 500, [LEAP]: false, [HOMELESS]: false }, own);
    const chat: ChatTurn[] = [...reply(args, BILL, BILL.yes), { role: "assistant", text: "$210", calls: [{ args, result: {} }] }, { role: "user", text: "And now?" }, ...reply(args, HELP, HELP.no)];
    expect(said(afterCall(readyHistory(chat), { ...people(CO, { [HOMELESS]: true }, own), program: getProgram(CO)! }))).toEqual([[HELP, HELP.no]]);
  });

  it("settles a request for two cases, with a home and without one, in a few answers", () => {
    const own = { member_age: 40 }, [flat, none] = [{ [RENT]: 700, [LEAP]: true, [HOMELESS]: false }, { [LEAP]: true, [HOMELESS]: true }];
    for (const cases of [[flat, none], [none, flat]]) {
      for (const heat of [BILL.yes, BILL.no]) for (const place of [PLACE_TO_STAY.yes, PLACE_TO_STAY.no]) {
        const chat: ChatTurn[] = [{ role: "user", text: "I got LEAP. SNAP now, and if I lose the flat?" }];
        let clicks = 0;
        for (; clicks < 9; clicks++) {
          let now = readyHistory(chat);
          const calls = cases.map((facts) => {
            const args = people(CO, facts, own), ask = settle({ ...args, program: getProgram(CO)! }, now).ready.find(({ answer }) => answer === "ask")?.says;
            now = afterCall(now, { ...args, program: getProgram(CO)! });
            return { args, result: ask ? { kind: "fact_missing", error: ask } : {} };
          });
          const question = calls.map(({ result }) => (result as { error?: string }).error).find(Boolean);
          if (!question) break;
          chat.push({ role: "assistant", text: `${homeLabel(calls[0].args)} \u2014 ${question}`, calls }, { role: "user", text: question === PLACE_TO_STAY.question ? place : heat });
        }
        expect(clicks, `${heat} ${place}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it("counts for the first calculation of its household, and another one in the same reply can say something else", () => {
    const own = { member_age: 40 }, home = (more: Facts) => ({ ...people(CO, { [HOMELESS]: true, ...more }, own), program: getProgram(CO)! });
    const asks = (past: ReadyHistory, more: Facts) => settle(home(more), past).ready.map(({ says }) => says);
    const clicked = reply(people(CO, { [HOMELESS]: true }, own), PLACE_TO_STAY, PLACE_TO_STAY.yes);
    const past = readyHistory(clicked);
    for (const first of [{}, { [COSTS]: true }] as Facts[]) {
      const then = afterCall(past, home(first));
      // The same household, with the answer or without a word on it.
      for (const more of [{}, { [COSTS]: true }, { other_gain_or_benefit_payments: 500 }, { [COSTS]: true, [RENT]: 300 }] as Facts[]) expect(asks(then, more), JSON.stringify([first, more])).toEqual([]);
      for (const more of [{ [COSTS]: false }, { [COSTS]: true, [FREE]: true }] as Facts[]) {
        expect(asks(then, more), JSON.stringify([first, more])).toEqual([PLACE]);
        // Then the answer is gone.
        expect(asks(afterCall(then, home(more)), { [COSTS]: true }), JSON.stringify([first, more])).toEqual([PLACE]);
      }
    }
    // What the first one says goes by the answer, and so does a second one with the same facts.
    for (const first of [{ [COSTS]: false }, { [RENT]: 300 }, { [FREE]: true }] as Facts[]) expect([asks(past, first), asks(afterCall(past, home(first)), first)], JSON.stringify(first)).toEqual([[], []]);
    // It waits for that calculation, also over an answer without one. But then somebody can have said the opposite.
    const waits = readyHistory([...clicked, { role: "assistant", text: "Thanks." }, { role: "user", text: "And how much do I get?" }]);
    expect([asks(waits, {}), asks(waits, { [COSTS]: true, [RENT]: 300 }), asks(waits, { [COSTS]: false }), asks(afterCall(waits, home({ [COSTS]: false })), {})]).toEqual([[], [], [PLACE], [PLACE]]);
    // Also where the question's call had said the opposite already.
    const before = people(CO, { [HOMELESS]: true, [COSTS]: false }, own);
    expect(asks(readyHistory([...reply(before, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "Thanks." }, { role: "user", text: "Sorry, I meant no." }]), { [COSTS]: false })).toEqual([PLACE]);
    // A table value is no calculation of the household.
    const looked = readyHistory([...clicked, { role: "assistant", text: "$298", calls: [{ args: { ...people(CO, {}, own), output: "snap_maximum_allotment" }, result: {} }] }, { role: "user", text: "And mine?" }]);
    expect(asks(looked, {})).toEqual([]);
  });

  it("belongs to the household and the States that it's asked in", () => {
    const [one, two] = [people(CO, {}, { member_age: 40 }), people(CO, {}, { member_age: 40 }, { member_age: 5 })];
    const history = readyHistory([...reply(one, PLACE_TO_STAY, PLACE_TO_STAY.no), { role: "assistant", text: "$210", calls: [{ args: one, result: {} }] }, { role: "user", text: "And with a child?" }, ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.yes)]);
    expect(said(history)).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no], [PLACE_TO_STAY, PLACE_TO_STAY.yes]]);
    for (const [program, form, size] of [[NY, PLACE_TO_STAY, 1], [CA, PLACE_TO_STAY, 0], [NY, BILL, 0], [CO, BILL, 1]] as const) {
      expect(readyHistory(reply(people(program, {}, { member_age: 40 }), form, readyAnswers(form)[0])).answers.length, `${program} ${form.question}`).toBe(size);
    }
  });

  it("takes the reply's call without everybody's age for the same household, needs every age after that, and keeps the answers to two questions apart", () => {
    const args = people(CO, {}, { member_age: 40 }, { member_age: 5 });
    const answered = reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no);
    expect(said(readyHistory([...answered, ...reply(args, HELP, HELP.no)]))).toEqual([[PLACE_TO_STAY, PLACE_TO_STAY.no], [HELP, HELP.no]]);
    const homeless = { [HOMELESS]: true };
    const calls = [
      people(CO, homeless, { member_age: 5 }, { member_age: 40 }),
      // Without an age, without any age, without the size, and with one of the two people only.
      people(CO, homeless, { member_age: 40 }, {}), people(CO, homeless, {}, {}), { program: CO, facts: homeless }, { program: CO, facts: { ...homeless, household_size: 2, member_age: 40 } },
      // Other people.
      people(CO, homeless, { member_age: 41 }, {}), people(CO, homeless, { member_age: 40 }, { member_age: 40 }), people(CO, homeless, {}, {}, {}),
    ];
    const asked = (chat: ChatTurn[]) => calls.map((call) => settle({ ...call, program: getProgram(CO)! }, readyHistory(chat)).ready.some(({ says }) => says === PLACE));
    expect(asked(answered)).toEqual([false, false, true, true, false, true, true, true]);
    expect(asked([...answered, { role: "assistant", text: "$210", calls: [{ args, result: {} }] }, { role: "user", text: "Once more." }])).toEqual([false, true, true, true, true, true, true, true]);
  });
});

describe("what a call says without a ready answer", () => {
  const facts = (args: ReturnType<typeof people>, chat?: ChatTurn[]) => {
    const { options, ready } = settle({ ...args, program: getProgram(args.program)! }, chat && readyHistory(chat));
    return [options.facts![HOMELESS], options.facts![COSTS], options.facts![FREE], ready.map(({ says }) => says)];
  };
  const one = (more: Facts) => people(CO, more, { member_age: 40 });

  it("settles nothing in a chat, and counts in a script", () => {
    for (const said of [{ [COSTS]: true }, { [COSTS]: false }, { [FREE]: true, [COSTS]: true }, { [RENT]: 300 }] as Facts[]) {
      // The calculation goes by the call until then.
      const pays = said[COSTS] === true && !said[FREE];
      expect(facts(one({ [HOMELESS]: true, ...said }), ASKED)).toEqual([true, pays, pays ? false : said[FREE], [PLACE]]);
      expect(facts(one({ [HOMELESS]: true, ...said }))).toEqual([true, said[COSTS], said[FREE], []]);
    }
    // Free shelter shuts out the standard amount whatever else the call says, so the phone isn't counted.
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [FREE]: true, [PHONE]: true }))[3]).toHaveLength(2);
    expect(facts(one({ [HOMELESS]: true, [COSTS]: true, [PHONE]: true }))[3]).toEqual([]);
    // A first month, or its day, is left out: the calculation is for a full month.
    for (const said of [{ [FLAG]: true }, { [FLAG]: false, [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true, [DAY]: 1 }] as Facts[]) expect(settle({ ...one(said), program: getProgram(CO)! }, readyHistory(ASKED)), JSON.stringify(said)).toMatchObject({ options: { facts: one({}).facts }, ready: [], named: true });
    for (const said of [{}, { [FLAG]: false }] as Facts[]) expect(settle({ ...one(said), program: getProgram(CO)! }, readyHistory(ASKED))).toMatchObject({ ready: [], named: false });
  });

  it("gives way to the ready answer, also if it says the opposite or leaves the fact out", () => {
    for (const said of [{ [HOMELESS]: true, [COSTS]: true }, { [HOMELESS]: true, [COSTS]: false, [FREE]: true }, { [HOMELESS]: true }, {}] as Facts[]) {
      const args = one(said);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([true, true, false, []]);
      expect(facts(args, [...ASKED, ...reply(args, PLACE_TO_STAY, PLACE_TO_STAY.no)])).toEqual([true, false, said[FREE], []]);
    }
    // A rent in the call goes with the answer that nothing is paid.
    const rented = one({ [HOMELESS]: true, [RENT]: 300 });
    for (const [form, rent] of [[PLACE_TO_STAY.yes, 300], [PLACE_TO_STAY.no, 0]] as const) {
      expect(settle({ ...rented, program: getProgram(CO)! }, readyHistory([...ASKED, ...reply(rented, PLACE_TO_STAY, form)])).options.facts![RENT], form).toBe(rent);
    }
    // A friend with the same age must be able to give a different answer.
    const later = [...ASKED, ...reply(one({}), PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant" as const, text: "$270" }, { role: "user" as const, text: "And for my friend?" }];
    expect(facts(one({}), later)).toEqual([undefined, undefined, undefined, []]);
    expect(facts(one({ [HOMELESS]: true }), later)).toEqual([true, false, undefined, [PLACE]]);
    // Who isn't homeless has no such costs.
    const housed = one({ [HOMELESS]: false });
    expect(facts(housed, [...ASKED, ...reply(housed, PLACE_TO_STAY, PLACE_TO_STAY.yes)])).toEqual([false, undefined, undefined, []]);
  });
});

describe.skipIf(!engineAvailable())("on the compiled rules", () => {
  type Result = { kind?: string; error?: string; hint?: string; value?: unknown; taken_as_given?: Given; outputs?: Array<{ name: string; value: unknown }>; extra_outputs_errors?: Array<{ name: string; error: string }> };
  const context = { toolCallId: "snap-questions-test", messages: [] };
  const adult: Facts = { member_age: 40, member_is_us_citizen: true };
  const older: Facts = { member_age: 70, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true };
  const income = (slug: string) => (slug === CO ? "other_gain_or_benefit_payments" : "snap_total_monthly_unearned_income");
  type Args = ReturnType<typeof people> & { extra_outputs?: string[] };
  const compute = async (args: Args, chat = ASKED) => (await createTools(undefined, chat).compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: Args, chat = ASKED) => (await createTools(undefined, chat).lookup_value.execute!({ ...args, output }, context)) as Result;
  const after = (args: Args, form: ReadyQuestion, text: string, chat = ASKED) => [...chat, ...reply(args, form, text)];
  const valueOf = (name: string, result: Result) => result.outputs?.find((one) => one.name === name)?.value;
  const said = (result: Result) => result.kind ?? valueOf("snap_benefit", result);
  /** What the visitor reads after this result if the assistant adds only this. */
  const read = (args: object, result: object, text: string) =>
    write([{ role: "user", text: "How much SNAP?" }], [{ type: "tool-result", toolName: "compute", args, result }, { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }]);
  const write = async (chat: ChatTurn[], parts: object[]) => {
    const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let all = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") all += part.textDelta;
    return all;
  };

  describe("a homeless household", () => {
    const home = (slug: string, amount: number, more: Facts = {}, own: Facts = adult) => people(slug, { [income(slug)]: amount, [HOMELESS]: true, ...more }, own);
    const no = (args: Args, chat = ASKED) => compute(args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.no, chat));
    const UTILITIES = (office: string) => `This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so no amount is given here. Your ${office} can tell you the amount.`;

    // The fixed deduction comes off whole. New York's engine puts it in the excess shelter step instead.
    // Colorado has $92 left and a $28 contribution. Without costs both have $291 left and an $88 contribution.
    it.each([[CO, 270, "Colorado"], [NY, "member_cannot_get_snap", "New York"]] as const)("%s: asks whether the household pays for a place to stay and uses only a supported result", async (slug, paying, state) => {
      for (const more of [{}, { [FREE]: true }, { [COSTS]: true }, { [COSTS]: false, [FREE]: false }, { [RENT]: 300 }] as Facts[]) {
        const args = home(slug, 500, more);
        const asked = await compute(args);
        expect(asked, JSON.stringify(more)).toMatchObject({ kind: "fact_missing", error: PLACE, hint: expect.stringContaining(`The app reads the chosen answer. Send the same as \`${COSTS}\``) });
        expect(await read(args, asked, "You'd get $210.")).toBe(`${state}, 1 person, age 40 — ${PLACE}`);
        expect(await lookup("snap_benefit", args)).toMatchObject({ error: PLACE });
        for (const [form, amount] of [[PLACE_TO_STAY.yes, paying], [PLACE_TO_STAY.no, 210], ["We pay $300.", "fact_missing"]] as const) expect(said(await compute(args, after(args, PLACE_TO_STAY, form))), form).toBe(amount);
      }
      // By hand: $300 less $209 is $91. With $199 or a heating allowance nothing is left and it's the whole $298. Without them it's $298 less $28.
      expect((await compute(home(slug, 300, { [COSTS]: true, [HEATING]: true }))).error).toBe(PLACE);
      // With heating costs the answer matters also where the standard amount is too small to count: with $1,009 less $209 half is $400.
      const heated = home(slug, 1009, { [HEATING]: true });
      if (slug === NY) expect((await compute(heated)).error).toBe(PLACE);
      const paid = await compute(home(slug, 1009), after(home(slug, 1009), PLACE_TO_STAY, PLACE_TO_STAY.yes));
      expect(said(paid)).toBe(slug === CO ? 117 : "member_cannot_get_snap");
      if (slug === CO) expect(JSON.stringify(paid.taken_as_given)).toContain("This calculation counts the fixed one.");
      else expect(paid.error).toContain("local SNAP office");
      expect((await compute(home(slug, 500), after(home(slug, 500), PLACE_TO_STAY, "I don't know."))).error).toBe(`${CHOOSE} ${PLACE} If you don't know, your State's SNAP office can work it out.`);
    }, 120_000);

    it.each([CO, NY])("%s: isn't asked where the answer changes nothing", async (slug) => {
      // $298 is the most. Who isn't homeless has no such question.
      expect(said(await compute(home(slug, 100)))).toBe(298);
      expect(said(await compute(people(slug, { [income(slug)]: 500 }, adult)))).toBe(210);
      // A low engine amount in New York can agree only because it skipped the fixed deduction.
      if (slug === NY) for (const more of [{ [COSTS]: true }, {}]) expect((await compute(home(NY, 1200, more, older))).error).toBe(PLACE);
      const most = await compute({ ...home(slug, 100), extra_outputs: ["snap_excess_shelter_deduction"] });
      if (slug === NY) expect(most.extra_outputs_errors![0].error).toBe(`I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${PLACE}`);
      expect((await lookup("snap_maximum_allotment", home(slug, 500))).value).toBe(298);
    }, 60_000);

    it("repeats the shelter question after an omitted fact and asks a same-aged friend separately", async () => {
      const args = home(CO, 500);
      const bare = people(CO, { [income(CO)]: 500 }, adult);
      const pending = after(args, PLACE_TO_STAY, "I don't know.");
      expect((await compute(bare, pending)).error).toContain(PLACE);
      expect((await lookup("snap_benefit", bare, pending)).error).toContain(PLACE);
      const mine = after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes);
      expect(said(await compute(bare, mine))).toBe(270);
      const friend: ChatTurn[] = [...mine, { role: "assistant", text: "$270" }, { role: "user", text: "And for my friend?" }];
      expect((await compute(args, friend)).error).toBe(PLACE);
      expect(said(await no(args, friend))).toBe(210);
      const back: ChatTurn[] = [...after(args, PLACE_TO_STAY, PLACE_TO_STAY.no, friend), { role: "user", text: "Back to the other household." }];
      expect((await compute(args, back)).error).toBe(PLACE);
    }, 60_000);

    it("keeps opposite answers of two households, and gives neither to a call without the age", async () => {
      const [one, two] = [home(CO, 500), home(CO, 500, {}, { ...adult, member_age: 30 })];
      const chat: ChatTurn[] = [...after(one, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "$270", calls: [{ args: one, result: {} }] }, { role: "user", text: "And somebody of 30?" }, ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      // Each answer goes with its household, whether the call says it or not.
      const paying = home(CO, 500, { [COSTS]: true });
      for (const [args, amount] of [[paying, 270], [two, 210], [one, 270]] as const) expect(said(await compute(args, chat))).toBe(amount);
      expect((await compute(home(CO, 500, {}, { ...adult, member_age: 50 }), chat)).error).toBe(PLACE);
      // "Run that last one again.": the assistant has to say whose household that is.
      const last = home(CO, 500, {}, { member_is_us_citizen: true });
      const later: ChatTurn[] = [...chat, { role: "assistant", text: "$210", calls: [{ args: two, result: {} }] }, { role: "user", text: "Run that last one again." }];
      for (const past of [chat, later]) expect((await compute(last, past)).error).toBe(WITHOUT_AGES);
      expect(said(await compute(two, later))).toBe(210);
    }, 60_000);

    it.each([[PLACE_TO_STAY.yes, PLACE_TO_STAY.no, 60, 24], [PLACE_TO_STAY.no, PLACE_TO_STAY.yes, 24, 60]])("%s: a call without an age brings no question once the age is known, and the newest answer counts", async (one, two, before, now) => {
      const [then, args, bare] = [home(CO, 1000), home(CO, 1200), home(CO, 1200, {}, { member_is_us_citizen: true })];
      const chat: ChatTurn[] = [...after(then, PLACE_TO_STAY, one), { role: "assistant", text: "$120", calls: [{ args: then, result: {} }] }, { role: "user", text: "What if it's $1,200?" }];
      const run = (tools: ReturnType<typeof createTools>, call: Args, step: number) => tools.compute.execute!(call, { ...context, messages: Array(step) }) as Promise<Result>;
      // Calls at the same moment are all told. The next one has the age.
      const tools = createTools(undefined, chat);
      for (const result of await Promise.all([run(tools, bare, 2), run(tools, { ...bare, members: undefined } as unknown as Args, 2)])) expect(result).toMatchObject({ kind: "household_facts_missing", error: WITHOUT_AGES, hint: expect.stringContaining("without an age") });
      expect(said(await run(tools, args, 4))).toBe(before);
      // One without it is for another household, and takes no answer.
      const other = createTools(undefined, chat);
      expect((await run(other, bare, 2)).error).toBe(WITHOUT_AGES);
      expect((await run(other, bare, 4)).error).toBe(PLACE);
      const asked: ChatTurn[] = [...chat, { role: "assistant", text: `${homeLabel(bare)} \u2014 ${PLACE}`, calls: [{ args: bare, result: { kind: "household_facts_missing", error: WITHOUT_AGES } }, { args: bare, result: { kind: "fact_missing", error: PLACE } }] }, { role: "user", text: two }];
      const reply = createTools(undefined, asked);
      expect((await run(reply, args, 2)).error).toBe(PLACE);
      expect((await run(reply, bare, 2)).error).toBe(WITHOUT_AGES);
      expect(said(await run(reply, bare, 4))).toBe(now);
      expect(said(await compute(args, [...asked, { role: "assistant", text: `${homeLabel(args)} \u2014 ${PLACE}`, calls: [{ args, result: { kind: "fact_missing", error: PLACE } }] }, { role: "user", text: two }]))).toBe(now);
    }, 60_000);

    it("gives two homeless people of one size their amounts after an answer for each, also where one of them has no known age", async () => {
      // By hand: $800 less a fifth of it and $209 is $431, and three tenths of that are $130. With $1,200 it's $751 and $226.
      const pay = "snap_countable_earned_income", one = people(CO, { [pay]: 800, [HOMELESS]: true }, adult), other = people(CO, { [pay]: 1200, [HOMELESS]: true }, {});
      const asked = (...some: Args[]): ChatTurn => ({ role: "assistant", text: `${homeLabel(some[0])} \u2014 ${PLACE}`, calls: some.map((args) => ({ args, result: { kind: "fact_missing", error: PLACE } })) });
      const no: ChatTurn = { role: "user", text: PLACE_TO_STAY.no }, start: ChatTurn[] = [{ role: "user", text: "Homeless in Denver, 40, $800 a month. A guy I know is homeless too, $1,200 a month, I don't know his age. No savings, not disabled. SNAP for each?" }];
      const both = async (chat: ChatTurn[]) => {
        const tools = createTools(undefined, chat), run = async (args: Args, step: number) => said(await tools.compute.execute!(args, { ...context, messages: Array(step) }) as Result);
        expect(await run(other, 1)).toBe("household_facts_missing");
        return [await run(one, 3), await run(other, 3)];
      };
      for (const [first, second] of [[one, other], [other, one]]) {
        const chat: ChatTurn[] = [...start, asked(first, second), no];
        expect(await both(chat)).toEqual(first === one ? [168, "fact_missing"] : ["fact_missing", 72]);
        const given = { args: first, result: { outputs: [{ name: "snap_benefit", value: first === one ? 168 : 72 }] } };
        const next: ChatTurn[] = [...chat, { ...asked(second), calls: [given, ...asked(second).calls!] }, no];
        if (first === one) {
          // The answer without an age can be for the first one too, whose question comes once more, and then no more.
          expect(await both(next)).toEqual(["fact_missing", 72]);
          next.push({ ...asked(one), calls: [{ args: other, result: { outputs: [{ name: "snap_benefit", value: 72 }] } }, ...asked(one).calls!] }, no);
        }
        for (const more of [[], [{ role: "assistant", text: "$168 and $72", calls: [one, other].map((args) => ({ args, result: { outputs: [{ name: "snap_benefit", value: 1 }] } })) }, { role: "user", text: "And now?" }]] as ChatTurn[][]) expect(await both([...next, ...more])).toEqual([168, 72]);
      }
    }, 60_000);

    it("tells the assistant once that an age is missing, for a neighbor in another State too, and asks nobody whether that household is still homeless", async () => {
      const own = home(CO, 500), run = async (chat: ChatTurn[], args: Args) => {
        const tools = createTools(undefined, chat), results = [];
        for (const step of [1, 1, 3]) results.push(await tools.compute.execute!(args, { ...context, messages: Array(step) }) as Result);
        return results;
      };
      const chat: ChatTurn[] = [{ role: "user", text: "I'm 40, no home, $500 a month in Colorado, no savings, not disabled. SNAP?" }, { role: "assistant", text: `${homeLabel(own)} \u2014 ${PLACE}`, calls: [{ args: own, result: { kind: "fact_missing", error: PLACE } }] }, { role: "user", text: PLACE_TO_STAY.no }];
      const neighbor = people(NY, { [income(NY)]: 1400, [RENT]: 500 }, {});
      expect((await run([...chat, { role: "assistant", text: "$210", calls: [{ args: own, result: {} }] }, { role: "user", text: "And my neighbor in New York, alone too, with $1,400 and a rent of $500?" }], neighbor)).map(said)).toEqual(["household_facts_missing", "household_facts_missing", said(await createTools().compute.execute!(neighbor, context) as Result)]);
      // A rent for the homeless household itself, without an age: no question, and with the age the assistant has to say it.
      const flat = (own: Facts) => people(CO, { [income(CO)]: 500, [RENT]: 450 }, own);
      for (const result of await run(chat, flat({}))) expect(result.error ?? "").not.toContain("homeless");
      expect((await run(chat, flat(adult)))[0]).toMatchObject({ kind: "household_facts_missing", error: "Is your household still homeless?" });
    }, 60_000);

    it("an answer counts once in its reply: a later call that says something else is asked about", async () => {
      const args = home(CO, 500);
      const tools = createTools(undefined, after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes));
      const run = async (period: string, more: Facts = {}) => (await tools.compute.execute!({ ...home(CO, 500, more), period }, context)) as Result;
      // A call that calculates nothing doesn't count, also at the same moment.
      const [wrong, right] = await Promise.all([tools.compute.execute!({ ...args, facts: { ...args.facts, no_such_input: 1 } }, context), run("2026-01", { [COSTS]: false })]);
      expect(wrong).toHaveProperty("error");
      expect(said(right)).toBe(270);
      expect((await tools.lookup_value.execute!({ ...home(CO, 500, { [COSTS]: false }), period: "2026-01", output: "snap_benefit" }, context) as Result).value).toBe(270);
      expect(said(await run("2026-02"))).toBe(270);
      expect((await run("2026-03", { [FREE]: true })).error).toBe(PLACE);
    }, 60_000);

    it.each([CO, NY])("%s: a household that one call names homeless is so for the next one of the same reply", async (slug) => {
      const [homeless, silent] = [home(slug, 100), people(slug, { [income(slug)]: 500 }, adult)];
      for (const output of ["snap_benefit", "snap_excess_shelter_deduction"]) {
        const tools = createTools(undefined, ASKED);
        await tools.lookup_value.execute!({ ...homeless, output }, context);
        expect((await tools.compute.execute!(silent, context) as Result).error, output).toBe(PLACE);
      }
    }, 60_000);

    it("gives the newest answer to its household only, also where nothing was calculated with the one before", async () => {
      const [one, two] = [home(CO, 500), home(CO, 500, {}, { ...adult, member_age: 30 })];
      const chat: ChatTurn[] = [...after(one, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "Thanks." }, { role: "user", text: "And somebody of 30?" }, ...reply(two, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      expect(said(await compute(two, chat))).toBe(210);
      expect((await compute(one, chat)).error).toBe(PLACE);
      expect((await compute(home(CO, 500, {}, { member_is_us_citizen: true }), chat)).error).toBe(WITHOUT_AGES);
    }, 60_000);

    it("a flat with a rent is no place to stay any more: the amount is the one of a household with a home", async () => {
      // By hand: $800 less a fifth of it and $209 is $431; $700 less half of that is $484.50, so nothing is left.
      const pay = { snap_countable_earned_income: 800 }, before = people(CO, { ...pay, [HOMELESS]: true }, adult);
      const later: ChatTurn[] = [...after(before, PLACE_TO_STAY, PLACE_TO_STAY.yes), { role: "assistant", text: "$228", calls: [{ args: before, result: {} }] }, { role: "user", text: "What if I get an apartment for $700, heat included?" }];
      const flat = (more: Facts) => people(CO, { ...pay, [RENT]: 700, ...more }, adult);
      expect(await compute(flat({}), later)).toMatchObject({ kind: "household_facts_missing", hint: expect.stringContaining(HOMELESS) });
      expect(said(await compute(flat({ [HOMELESS]: false }), later))).toBe(298);
      // With another income and no word on it the household is homeless as before: $900 less $180, $209 and $198.99 is $312.01.
      expect(said(await compute(people(CO, { snap_countable_earned_income: 900, [COSTS]: true }, adult), later))).toBe(204);
      expect((await compute(people(CO, { snap_countable_earned_income: 900 }, adult), later)).error).toBe(PLACE);
    }, 60_000);

    it("New York: what is held for one month says nothing of another one", async () => {
      const [january, february] = [{ ...home(NY, 500), period: "2026-01" }, { ...home(NY, 100), period: "2026-02" }];
      const chat = after(january, PLACE_TO_STAY, PLACE_TO_STAY.yes);
      const tools = createTools(undefined, chat);
      const run = async (args: Args) => (await tools.compute.execute!(args, context)) as Result;
      const [held, given] = [await run(january), await run(february)];
      expect([said(held), said(given)]).toEqual(["member_cannot_get_snap", 298]);
      // The same household and month again, without the fact that held it.
      expect((await run({ ...people(NY, { [income(NY)]: 500 }, adult), period: "2026-01" })).error).toBe(held.error);
      for (const order of [[[january, held], [february, given]], [[february, given], [january, held]]]) {
        const parts = [...order.map(([args, result]) => ({ type: "tool-result", toolName: "compute", args, result })), { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: "$226 and $298." }, { type: "step-finish", finishReason: "stop" }];
        const text = await write(chat, parts);
        expect(text).toContain(held.error);
        expect(text).toContain("New York, 1 person, age 40 (2026-02) \u2014 SNAP benefit is $298 a month.");
        expect(text).not.toContain("$226");
      }
    }, 60_000);

    it("New York holds the fixed deduction, including when the two engine amounts agree", async () => {
      for (const income of [500, 1009]) {
        const args = home(NY, income);
        expect((await compute(args)).error).toBe(PLACE);
        const chat = after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes);
        const held = await compute({ ...args, extra_outputs: ["snap_monthly_allotment", "snap_standard_deduction"] }, chat);
        expect(held.error).toContain("Axiom can't work out New York's standard shelter deduction");
        expect((await lookup("snap_eligible", args, chat)).value).toBe("holds");
        expect(await read(args, held, "$226")).toContain("$209");
        expect(await read(args, held, "$226")).not.toMatch(/\$(226|58)\b/);
        for (const name of ["snap_benefit", "snap_monthly_allotment", "snap_excess_shelter_deduction"]) expect((await lookup(name, args, chat)).error).toBe(held.error);
      }
    }, 60_000);

    it("New York: an income over the limit is $0 without a question, unless the net income decides", async () => {
      // One person's limit is 130 percent of the poverty line, $1,696.50. No deduction counts for it.
      for (const chat of [ASKED, [...ASKED, ...reply(home(NY, 2000), PLACE_TO_STAY, PLACE_TO_STAY.yes)]]) {
        const over = await compute(home(NY, 2000), chat);
        expect(over.outputs).toEqual(expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: 0 }), expect.objectContaining({ name: "snap_eligible", value: "not_holds" })]));
        expect((await lookup("snap_monthly_allotment", home(NY, 2000), chat)).error).toBeDefined();
      }
      // At 60 or over the net income decides above 200 percent, and the deduction counts for that.
      expect((await compute(home(NY, 2700, {}, older))).error).toBe(PLACE);
    }, 60_000);

    it("New York: counts verified higher costs, and holds the verdict for three people unless they get the most", async () => {
      // The actual costs count in place of the fixed deduction (7 CFR 273.9(d)(6)(i)), which the rules can do.
      // By hand: $500 less $209 is $291. $300 less half of it is $154.50, $136.50 is left, and $298 less $41 is $257.
      const higher = home(NY, 500, { verified_higher_homeless_shelter_costs: true, [RENT]: 300 });
      expect(said(await compute(higher, after(higher, PLACE_TO_STAY, PLACE_TO_STAY.yes)))).toBe(257);
      const three = (amount: number) => people(NY, { [income(NY)]: amount, [HOMELESS]: true }, adult, { member_age: 8 }, { member_age: 5 });
      expect(await compute(three(100))).toMatchObject({ outputs: expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: 785 }), expect.objectContaining({ name: "snap_eligible", value: "holds" })]) });
      expect((await lookup("snap_eligible", three(1500), after(three(1500), PLACE_TO_STAY, PLACE_TO_STAY.yes))).error).toContain("local SNAP office");
    }, 60_000);

    it("New York: gets no amount with utilities and nothing paid for a place to stay", async () => {
      for (const args of [home(NY, 1009, { [HEATING]: true }), home(NY, 1009, { [FREE]: true, [HEATING]: true })]) {
        const held = await no(args);
        expect(held, JSON.stringify(args)).toMatchObject({ kind: "member_cannot_get_snap", error: UTILITIES("local SNAP office") });
        expect(await read(args, held, "You'd get $58.")).toBe(UTILITIES("local SNAP office"));
        expect(await lookup("snap_excess_shelter_deduction", args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.no))).toMatchObject({ error: UTILITIES("local SNAP office") });
      }
      // By hand: $1,009 less $209 is $800, and $298 less $240.
      expect(said(await no(home(NY, 1009)))).toBe(58);
      // The most either way.
      const most = await no({ ...home(NY, 100, { [HEATING]: true }), extra_outputs: ["snap_excess_shelter_deduction"] });
      expect([said(most), valueOf("snap_excess_shelter_deduction", most)]).toEqual([298, undefined]);
      expect(most.extra_outputs_errors![0].error).toBe("This calculation leaves out the utilities of a homeless household that pays nothing for a place to stay, so the figures that rest on them, such as the shelter deduction, are left out here. The amount of SNAP is the same either way.");
    }, 60_000);

    it("Colorado: is asked on energy costs next if they matter, and gets no amount with utilities of its own", async () => {
      const [LEFT_OUT, chat] = [UTILITIES("county"), (args: Args) => after(args, PLACE_TO_STAY, PLACE_TO_STAY.no)];
      for (const args of [home(CO, 1009, { [LEAP]: true }, older), home(CO, 1009, { [LEAP]: false }, older)]) {
        expect((await compute(args)).error).toBe(PLACE);
        expect((await no(args)).error).toBe(HELP.question);
        expect((await compute(args, after(args, HELP, HELP.yes, chat(args)))).error).toBe(LEFT_OUT);
        const denied = after(args, HELP, HELP.no, chat(args));
        expect((await compute(args, denied)).error).toBe(BILL.question);
        expect((await compute(args, after(args, BILL, BILL.yes, denied))).error).toBe(LEFT_OUT);
        expect(said(await compute(args, after(args, BILL, BILL.no, denied)))).toBe(58);
      }
      // A table value says that it was looked at with the question on energy costs, which another one doesn't bring.
      const table = (args: Args) => lookup("snap_maximum_allotment", args);
      expect(await table(home(CO, 500, { [LEAP]: true }, older))).toMatchObject({ value: 298, compared_energy: true });
      expect(await table(home(CO, 500))).not.toHaveProperty("compared_energy");
      // Nobody has spoken of energy costs: a heating bill and a phone count as the call says. Free shelter all month shuts out the standard amount.
      for (const more of [{ [HEATING]: true }, { [PHONE]: true }] as Facts[]) expect((await no(home(CO, 1009, more))).error, JSON.stringify(more)).toBe(LEFT_OUT);
      for (const more of [{}, { [FREE]: true, [PHONE]: true }] as Facts[]) expect(said(await no(home(CO, 1009, more))), JSON.stringify(more)).toBe(58);
    }, 120_000);

    it("Colorado: is asked too where the answer decides on a limit on income", async () => {
      // By hand: $3,404 less $120.80, $209 and $1,665 is $1,409.20, which is more than $1,305. With $199 less it's $1,210.20, and one person gets $24.
      const args = home(CO, 2800, { snap_countable_earned_income: 604, total_medical_expenses: 1700 }, older);
      expect((await compute(args)).error).toBe(PLACE);
      expect((await lookup("snap_monthly_allotment", args)).error).toBe(PLACE);
      expect(said(await compute(args, after(args, PLACE_TO_STAY, PLACE_TO_STAY.yes)))).toBe(24);
      expect(said(await no(args))).toBe("snap_not_determined");
      // Above it either way nobody can tell.
      expect(said(await compute(home(CO, 3400, { snap_countable_earned_income: 604, total_medical_expenses: 1700 }, older)))).toBe("snap_not_determined");
    }, 60_000);

    it("isn't asked in California, which has the deduction as an amount", async () => {
      expect(said(await compute(people(CA, { snap_total_monthly_unearned_income: 501, snap_claimed_homeless_shelter_deduction: 199 }, adult)))).toBe(270);
    }, 60_000);
  });

  describe("the month of the application in Colorado", () => {
    const applying = (more: Facts) => people(CO, { [income(CO)]: 500, ...more }, adult);
    const FULL = "This is the amount for a full month. Your first payment can be smaller, or $0. Ask your county SNAP office what you get for the month you apply.";
    const NAMED = " Axiom can't work out the part for that month yet.";

    it("gets the amount for a full month at once, with a word on the month that the call names", async () => {
      for (const call of [{ [DATE]: "2026-01-16" }, { [DAY]: 16 }, { [FLAG]: true }, { [FLAG]: false, [DAY]: 31 }, { [DAY]: 1 }] as Facts[]) {
        const args = applying(call);
        const result = await compute(args);
        expect([said(result), said(await compute(args, [...ASKED, { role: "user", text: "And February?" }]))], JSON.stringify(call)).toEqual([210, 210]);
        expect((await lookup("snap_benefit", args)).value).toBe(210);
        const words = await read(args, result, "You'd get $210.");
        expect(words.startsWith("You'd get $210.")).toBe(true);
        expect(words.split(FULL + NAMED).length - 1).toBe(1);
        expect(words).not.toMatch(/application date|day of month|initial application/i);
      }
      for (const call of [{}, { [FLAG]: false }] as Facts[]) expect((await read(applying(call), await compute(applying(call)), "You'd get $210.")).endsWith(FULL)).toBe(true);
      expect(said(await compute(people(CO, { [income(CO)]: 500, [DATE]: "2026-01-16" }, { ...adult, member_is_us_citizen: false })))).toBe(0);
    }, 60_000);
  });

  it("says under each amount of SNAP, and nowhere else, that it's for a full month", async () => {
    for (const [slug, office] of [[CA, "county CalFresh office"], [CO, "county SNAP office"], [NY, "local SNAP office"]]) {
      const FULL = `This is the amount for a full month. Your first payment can be smaller, or $0. Ask your ${office} what you get for the month you apply.`;
      const args = (facts: Facts) => people(slug, { [income(slug)]: 500, ...facts }, adult);
      const times = async (call: Args, result: Result, words = "Here it is.") => (await read(call, result, words)).split(FULL).length - 1;
      const extra = { ...args({}), extra_outputs: ["snap_monthly_allotment", "snap_maximum_allotment"] };
      expect([await times(extra, await compute(extra)), await times(extra, await compute(extra), FULL)], slug).toEqual([1, 1]);
      for (const name of ["snap_benefit", "snap_monthly_allotment"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(1);
      for (const name of ["snap_maximum_allotment", "snap_eligible", "snap_total_gross_income"]) expect(await times(args({}), await lookup(name, args({}))), `${slug} ${name}`).toBe(0);
      for (const name of ["snap_calculated_monthly_allotment_before_minimums", "snap_allotment_before_minimum"]) {
        const low = args({ [income(slug)]: 1159 });
        expect(await times(low, await lookup(name, low)), name).toBe(0);
      }
      // A call that names the first month gets the full month's amount too.
      const named = args({ [slug === CO ? FLAG : "household_initial_month"]: true });
      for (const name of ["snap_benefit", "snap_monthly_allotment"]) expect(await times(named, await lookup(name, named)), `${slug} ${name}`).toBe(1);
      const none = people(slug, {}, { ...adult, member_is_us_citizen: false });
      expect(await times(none, await compute(none)), slug).toBe(0);
      // So does one with the share of a first month that somebody states.
      for (const share of [105, 8]) {
        const first = args({ household_initial_month: true, snap_initial_month_prorated_allotment: share });
        if (slug !== CO) expect([said(await compute(first)), (await lookup("snap_benefit", first)).value, await times(first, await compute(first))], slug).toEqual([210, 210, 1]);
      }
    }
  }, 120_000);

  it("Colorado: medical costs with cents are no figure here, and the amount stands", async () => {
    const MEDICAL = "I take medical costs in whole dollars, so I can't give this figure to the cent. Your county SNAP office can check it.";
    const costs = (amount: number) => people(CO, { [income(CO)]: 1000, total_medical_expenses: amount }, older);
    for (const amount of [100.5, 200.5, 240.01]) for (const name of ["snap_total_medical_expenses", "medical_excess"]) expect((await lookup(name, costs(amount))).error, `${name} ${amount}`).toBe(MEDICAL);
    expect((await lookup("medical_excess", costs(240))).value).toBe(205);
    // By hand: $1,000 less $209 and $205 is $586, and 30% of it is $175.80: $298 less $176.
    expect(said(await compute(costs(240.01)))).toBe(122);
  }, 60_000);
});
