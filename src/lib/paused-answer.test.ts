import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import * as answeringRoutes from "./answering";
import { getProgram } from "./catalog";
import * as copy from "./copy";
import { runCompiled } from "./engine";
import * as grounding from "./grounding";
import { fullMonthNotice } from "./missing-number";
import * as pausedAnswers from "./paused-answer";
import { answerStream, chatTurns, pausedComparison, NOT_YET, UNANSWERED, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { isSnapSlug, PAUSED_PROGRAMS, pausedReply } from "./paused-programs";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
import { CANNOT_TELL, MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { CITY_QUESTION, SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { ASK_AGES, WITHOUT_AGES } from "./snap-questions";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";
import { REASONS } from "./withheld-results";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const GEORGIA = pausedReply("us-ga-snap");
const ASKED = "How much SNAP would I get in Georgia? We're 3 and I make $1,800 a month.";
const QUESTION = `${SNAP_QUESTION} ${STATE_QUESTION}`;
const FULL_MONTH = fullMonthNotice("us-ca-snap");
const FIRST_MONTH_SENTENCE = "Axiom can't calculate the part of the first month yet. Your State's SNAP office can tell you what you get for the first month.";
const chat = (...texts: Array<string | ChatTurn>): ChatTurn[] => texts.map((text, i) => (typeof text === "string" ? { role: i % 2 ? "assistant" : "user", text } : text));
const outcome = (program: string, result: object, toolName = "compute"): ToolOutcome => ({ toolName, args: { program }, result });
const TAX = outcome("us-oasdi-wage-tax", { outputs: [{ name: "oasdi_wage_tax", value: 3360 }] });

const SMALLER_ALLOWANCE =
  "This doesn't count California's smaller allowance for some households that pay for other utilities, such as water, sewer, trash or a phone, but not for heating or cooling. If you pay for any of these, ask your county CalFresh office whether it changes your result.";

/** The text an answer shows, from the parts of its steps. */
async function shown(parts: object[], texts: Array<string | ChatTurn>): Promise<string> {
  const stream = answerStream(chat(...texts))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const reader = convertArrayToReadableStream(parts).pipeThrough(stream).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    if (value.type === "text-delta") text += value.textDelta;
  }
}
const text = (textDelta: string) => ({ type: "text-delta", textDelta });
const result = (program: string, value: object, toolName = "compute", args: object = {}) =>
  [{ type: "tool-result", toolName, args: { program, ...args }, result: value }, { type: "step-finish", finishReason: "tool-calls" }];
const END = [{ type: "step-finish", finishReason: "stop" }, { type: "finish" }];
const NY = "How much SNAP would I get in New York?";

describe("an answer in which a paused State's SNAP was refused", () => {
  const refused = result("us-ga-snap", { error: GEORGIA, kind: "program_paused", program: "us-ga-snap" });

  it("shows only the fixed reply once", async () => {
    for (const line of ["**Estimated SNAP: $485/month.**", "Food stamps would be about 485 dollars.", "- EBT: $ 485"]) {
      expect(await shown([...refused, text(`${line}\nAnything else?`), ...END], [ASKED]), line).toBe(GEORGIA);
      // Also when it was written before the tool was called.
      expect(await shown([text(line), ...refused, ...END], [ASKED]), line).toBe(GEORGIA);
      expect(await shown([...refused, text(`${GEORGIA}\n\n${line}`), ...END], [ASKED]), line).toContain(GEORGIA);
    }
    expect(await shown([...refused, ...END], [ASKED])).toBe(GEORGIA);
    expect(await shown([...refused, text(GEORGIA), ...END], [ASKED])).toBe(GEORGIA);
    expect(await shown([...refused, ...refused, text("Sorry."), ...END], [ASKED])).toBe(GEORGIA);
  });

  it("keeps another program's lines, and another State's SNAP result", async () => {
    const tax = result("us-oasdi-wage-tax", TAX.result as object);
    const words = "**Estimated tax: $280/month** ($3,360 a year).\n\nYour SNAP doesn't count as income.";
    expect(await shown([...tax, ...refused, text(words), ...END], ["My tax, and SNAP in Georgia?"])).toBe(`${GEORGIA}\n\nUnited States, size unknown, ages unknown — OASDI wage tax is $3,360 a year.`);
    const both = [...refused, ...result("us-ny-snap", { outputs: [{ name: "snap_benefit", value: 571 }] }), text("**SNAP in New York: $571/month.**"), ...END];
    expect(await shown(both, [NY])).toBe(`${GEORGIA}\n\nNew York, size unknown, ages unknown — SNAP benefit is $571 a month.`);
  });

  it("no other answer is changed", async () => {
    for (const answer of [
      "**You'd get $4,400** ($2,200 for each child). Your SNAP stays at $300.",
      "**Yes, you likely qualify: your SNAP benefits don't count as income for TANF.**",
      "**Estimated SNAP: $485/month.**",
    ]) {
      for (const question of ["I'm in Georgia on SNAP. What's my federal income tax?", ASKED, "Hello"]) expect(await shown([text(answer), ...END], [question])).toBe(answer);
    }
  });
});

describe("an answer in which cash assistance was refused", () => {
  const CASH = pausedReply("us-ca-tanf");
  const refused = result("us-ca-tanf", { error: CASH, kind: "program_paused", program: "us-ca-tanf" });

  it("holds the reply once, and keeps every line on SNAP", async () => {
    expect(await shown([...refused, ...END], ["Cash aid in California?"])).toBe(CASH);
    expect(await shown([...refused, text(CASH), ...END], ["Cash aid in California?"])).toBe(CASH);
    // An amount from an earlier turn, which no tool of this answer gave.
    const line = "**Your SNAP stays at $298 a month.**";
    expect(await shown([...refused, text(line), ...END], ["SNAP and cash aid in California?"])).toBe(`${CASH}\n\n${line}`);
    const snap = result("us-ca-snap", { taken_as_given: { result: "$298", facts: "A" } });
    expect(await shown([...refused, ...snap, text(line), ...END], ["SNAP and cash aid in California?"])).toBe(`${CASH}\n\n${line}\n\nThis takes as given: A. If one of these is wrong, tell me.`);
  });

  it("holds both replies where the State's SNAP is paused too", async () => {
    const both = [...result("us-ga-snap", { error: GEORGIA, kind: "program_paused", program: "us-ga-snap" }), ...result("us-ga-tanf", { error: pausedReply("us-ga-tanf"), kind: "program_paused", program: "us-ga-tanf" })];
    const shownBoth = await shown([...both, text("SNAP: $485"), ...END], ["SNAP and TANF in Georgia?"]);
    expect(shownBoth.split("\n\n").sort()).toEqual([GEORGIA, pausedReply("us-ga-tanf")].sort());
  });
});

describe("an answer with a SNAP result for California", () => {
  const HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
  /** A tool's own result, with the rules' engine stood in for. */
  const calculated = async (program: string, facts: object, output?: string) => {
    const args = { program, ...answers(program), facts: { ...answers(program).facts, ...facts }, ...(output && { output }) };
    const name = output ? "lookup_value" : "compute";
    return result(program, await (createTools()[name].execute as unknown as (args: object, options: object) => Promise<object>)(args, { toolCallId: "t", messages: [] }), name);
  };
  const count = (answer: string) => answer.split(SMALLER_ALLOWANCE).length - 1;

  it("ends once with the sentence on the smaller allowance, where a figure behind the benefit counts no heating or cooling", async () => {
    const [without, no, heated] = [
      await calculated("us-ca-snap", {}, "snap_net_income"), await calculated("us-ca-snap", { [HEATING]: false }, "snap_excess_shelter_deduction"), await calculated("us-ca-snap", { [HEATING]: true }, "snap_net_income"),
    ];
    const ny = await calculated("us-ny-snap", {});
    for (const parts of [without, no, [...without, ...no], [...heated, ...without, ...ny]]) {
      const answer = await shown([...parts, text("**Done.**"), ...END], ["CalFresh?"]);
      expect(count(answer)).toBe(1);
      // New York's amount has its own sentence before it.
      expect(answer.endsWith(`${parts.includes(ny[0]) ? fullMonthNotice("us-ny-snap") : "tell me."}\n\n${SMALLER_ALLOWANCE}`), answer).toBe(true);
    }
    // What the assistant wrote stays as it is, also the sentence itself.
    expect((await shown([...without, text(`**Done.** ${SMALLER_ALLOWANCE}`), ...END], ["CalFresh?"])).startsWith(`**Done.** ${SMALLER_ALLOWANCE}\n\nThis takes as given: `)).toBe(true);
    // The benefit has sentences of its own (snap-cases.ts).
    const [benefit, eligible] = [await calculated("us-ca-snap", {}), await calculated("us-ca-snap", {}, "snap_eligible")];
    for (const parts of [benefit, eligible, [...without, ...benefit], [...eligible, ...without]]) expect(count(await shown([...parts, text("**Done.**"), ...END], ["CalFresh?"]))).toBe(0);
    for (const parts of [heated, ny, await calculated("us-co-snap", {})]) expect(count(await shown([...parts, text("**Done.**"), ...END], ["SNAP?"]))).toBe(0);
    // An answer without a word from the assistant gets nothing more than before.
    const credit = result("us-fiit", { error: "No.", kind: "result_withheld", reason: Object.keys(REASONS)[0] });
    const cash = result("us-ca-tanf", { error: pausedReply("us-ca-tanf"), kind: "program_paused", program: "us-ca-tanf" });
    for (const parts of [without, [...without, ...credit], [...without, ...cash]]) expect(count(await shown([...parts, text(" "), ...END], ["CalFresh, cash aid and my tax credit?"]))).toBe(0);
  });

  it("comes after every other text of the answer, before the closing event, and never alone", async () => {
    const california = (more: object = {}) => [{}, { [HEATING]: true }].map((facts_applied) => result("us-ca-snap", { name: "snap_net_income", value: 0, applied: { facts_applied }, taken_as_given: { result: "$298", facts: "A" }, ...more }, "lookup_value"));
    const [cold, heated] = california();
    /** A sentence of the app's cut in two by a call, at every place. */
    const cut = async (words: string, parts: (first: object, second: object) => [object[], object[]]) => {
      for (let at = 1; at < words.length; at += 1) {
        const [without, counted] = parts(text(words.slice(0, at)), text(words.slice(at)));
        const before = await shown([...counted, ...END], ["CalFresh, and my tax?"]);
        expect(await shown([...without, ...END], ["CalFresh, and my tax?"]), `${at} ${words}`).toBe(`${before}\n\n${SMALLER_ALLOWANCE}`);
      }
    };
    for (const [reason, { reply, answer }] of Object.entries(REASONS)) {
      const refused = result("us-fiit", { error: reply, kind: "result_withheld", reason });
      for (const words of new Set([reply, answer])) await cut(words, (a, b) => [[...cold, a, ...refused, b], [...heated, a, ...refused, b]]);
    }
    const [first, firstHeated] = california({ not_calculated: { outputs: ["snap_benefit"] }, taken_as_given: undefined });
    for (const parts of [first, firstHeated]) expect(await shown([...parts, text("Guess"), ...END], ["CalFresh?"])).toBe(`${FIRST_MONTH_SENTENCE}\n\nCalifornia, size unknown, ages unknown — SNAP net income is $0 a month.`);

    const stream = answerStream(chat("CalFresh?"))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string }>;
    const reader = convertArrayToReadableStream<object>([...cold, text("**Done.**"), ...END]).pipeThrough(stream).getReader();
    const types: string[] = [];
    for (let next = await reader.read(); !next.done; next = await reader.read()) types.push(next.value.type);
    expect(types.slice(-3)).toEqual(["text-delta", "step-finish", "finish"]);

    const contradiction = result("us-ca-snap", { error: "The person is 67.", kind: "age_contradicts_answer", program: "us-ca-snap" });
    expect(await shown([...cold, text("Let me check."), ...contradiction, ...END], ["CalFresh?"])).not.toContain("Let me check.");
  });

  it("leaves an amount in two pieces, and the replies on withheld results, as they were", async () => {
    const zero = result("us-ca-snap", { name: "snap_standard_utility_allowance_state_option", value: 0, applied: { facts_applied: {} } }, "lookup_value");
    expect(await shown([text("Your utility allowance is"), ...zero, text(" 0. Ask your county for details."), ...END], ["What's my utility allowance?"]))
      .toBe(`Your utility allowance is 0. Ask your county for details.\n\n${SMALLER_ALLOWANCE}`);
    for (const [reason, { answer, reply }] of Object.entries(REASONS)) {
      const refused = result("us-fiit", { error: reply, kind: "result_withheld", reason });
      const asked = `You asked: "${answer.replaceAll(".", "?")}"`;
      expect(await shown([...refused, text(asked), ...END], ["And that?"]), reason).toBe(`${asked}\n\n${answer}`);
      // Beside a result for California the sentence comes after the reply.
      const cold = result("us-ca-snap", { name: "snap_net_income", value: 0, applied: { facts_applied: {} } }, "lookup_value");
      expect(await shown([...cold, ...refused, text(asked), ...END], ["And that?"]), reason).toBe(`${asked}\n\n${answer}\n\n${SMALLER_ALLOWANCE}`);
    }
  });

  const LOOKED_UP = [
    "snap_allotment_before_minimum", "snap_calculated_monthly_allotment_before_minimums",
    "snap_standard_income_eligible", "snap_standard_net_income_eligible", "calfresh_income_and_resource_eligible", "calfresh_categorical_zero_benefit_denial_applies",
    "snap_household_food_contribution", "snap_net_income", "snap_net_income_for_allotment", "snap_net_monthly_income",
    "shelter_costs", "snap_total_allowable_shelter_expenses", "snap_excess_shelter_cost", "snap_excess_shelter_deduction", "snap_excess_shelter_deduction_for_net_income",
    "snap_standard_utility_allowance", "snap_standard_utility_allowance_eligible", "snap_utility_allowance_for_shelter_costs",
  ];
  /** The benefit, and whether there is one: with sentences of their own (snap-cases.ts). */
  const BENEFIT = ["snap_benefit", "snap_monthly_allotment", "snap_regular_month_allotment", "snap_eligible"];
  const ALLOWANCES = ["snap_standard_utility_allowance_state_option", "snap_limited_utility_allowance_state_option", "snap_individual_utility_allowance_state_option"];

  it("has it for each looked-up result that heating costs change, and for no other", async () => {
    const looked = (name: string, facts_applied: object = {}) => result("us-ca-snap", { name, value: 0, applied: { facts_applied } }, "lookup_value");
    const has = async (parts: object[]) => count(await shown([...parts, text("**Done.**"), ...END], ["CalFresh?"])) === 1;
    for (const { name } of getProgram("us-ca-snap")!.outputs) expect(await has(looked(name)), name).toBe([...LOOKED_UP, ...ALLOWANCES].includes(name));
    for (const name of [...LOOKED_UP, ...ALLOWANCES]) expect([await has(looked(name, { [HEATING]: false })), await has(looked(name, { [HEATING]: true }))], name).toEqual([true, false]);
    expect(await has(result("us-ca-snap", { error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: "us-ca-snap" }))).toBe(false);
    // A first month without an amount.
    expect(await has(result("us-ca-snap", { outputs: [], not_calculated: { outputs: ["snap_benefit"] }, applied: { facts_applied: {} } }))).toBe(false);
  });

  const RULES = path.join(process.env.AXIOM_ARTIFACTS_DIR ?? path.resolve("engine/artifacts"), "us-ca-snap.compiled.json");
  it.skipIf(!existsSync(RULES))("names all of them, as the rules have them", () => {
    const rules = (JSON.parse(readFileSync(RULES, "utf8")) as { program: { derived: Array<{ name: string }> } }).program.derived;
    const resting = new Set([HEATING]);
    for (let before = 0; before < resting.size; ) {
      before = resting.size;
      for (const { name, ...rule } of rules) if ([...resting].some((one) => JSON.stringify(rule).includes(`"name":"${one}"`))) resting.add(name);
    }
    expect([...resting].sort()).toEqual([HEATING, ...BENEFIT, ...LOOKED_UP, ALLOWANCES[0]].sort());
  });
});

describe("an answer in which a tool withheld SNAP's first month", () => {
  const [flagged, plain] = ["1 person, household initial month: yes", "1 person"];
  const FORMULA = "first_month_allotment_computed_by_reciprocal_table_or_formula";
  const none = (facts: string, name = "snap_benefit") => ({ name, value: null, not_calculated: { outputs: [name] }, taken_as_given: { result: "The first month", facts } });
  const full = { outputs: [{ name: "snap_benefit", value: 298 }], taken_as_given: { result: "$298", facts: plain } };
  const whole = { ...full, taken_as_given: { ...full.taken_as_given, full_month: FULL_MONTH } };
  const line = (facts: string) => `This takes as given: ${facts}. If one of these is wrong, tell me.`;
  const ca = (value: object, toolName?: string) => result("us-ca-snap", value, toolName);
  const prorated = ca({ name: FORMULA, value: 153.8, taken_as_given: { result: "First month ($154)", facts: plain } }, "lookup_value");

  it("says so, whom to ask, and what was calculated, whatever the visitor wrote", async () => {
    for (const question of ["I just applied for CalFresh. What do I get this month and next month?", "How much CalFresh would I get?"]) {
      const answer = `${FIRST_MONTH_SENTENCE}\n\nCalifornia, size unknown, ages unknown — SNAP benefit is $298 a month.\n\n${FULL_MONTH}`;
      expect(await shown([...ca(none(flagged)), ...ca(whole), text("**$298**"), ...END], [question])).toBe(answer);
      expect(await shown([...ca(whole), ...ca(none(plain, "snap_initial_month_issued_allotment")), text("**$298**"), ...END], [question])).toBe(answer);
      expect(await shown([...ca({ ...whole, not_calculated: { outputs: ["snap_initial_month_issued_allotment"] } }), text("**$298**"), ...END], [question])).toBe(answer);
      expect(await shown([...ca(none(flagged)), text("Not yet."), ...END], [question])).toBe(FIRST_MONTH_SENTENCE);
    }
  });

  it("says nothing of it where no tool withheld one, whatever the visitor wrote", async () => {
    const answer = `**$298**\n\n${line(plain)}`;
    for (const texts of [
      ["I just applied for CalFresh in California. How much do I get this month?"], ["What's my first-month CalFresh?"], ["I applied for a job. How much CalFresh?"],
      ["I applied for CalFresh", QUESTION, "No savings, nobody is disabled, I'm 40."], ["I applied for CalFresh", answer, "What about my first month?"],
      // The month after a first month that was calculated.
      ["I applied for CalFresh January 16. My full benefit is $298. What's the prorated amount before rounding?", "The prorated amount is about $153.80.", "How much would I get for the following month?"],
    ]) expect(await shown([...ca(full), text("**$298**"), ...END], texts), texts.at(-1)).toBe(answer);
    expect(await shown([...result("us-ny-snap", { taken_as_given: { result: "$370", facts: "2 people" } }), text("**$370**"), ...END], [
      "I applied for CalFresh January 16. My full benefit is $298. What's the prorated amount before rounding?", "The prorated amount is about $153.80.", "And my mother's ongoing SNAP in NYC?",
    ])).toBe(`**$370**\n\n${line("2 people")}`);
    const tax = result("us-fiit", { outputs: [{ name: "income_tax_before_refundable_credits", value: 3360 }] });
    expect(await shown([...ca(full), ...tax, text("**Yes.** Your tax for last year is $3,360."), ...END], ["I applied for CalFresh. Do I qualify, and what was my federal tax last year?"])).toBe(`**Yes.** Your tax for last year is $3,360.\n\n${line(plain)}`);
    // The model's own $0, for an age that nobody stated.
    const [question, words] = ["I applied for CalFresh. I live alone, $300 unearned income, $600 rent, four countable ABAWD months, no savings or disability.", "**$0** if you're between 18 and 59. How old are you?"];
    expect(await shown([...ca({ ...full, applied: { unstated_ages: [{ member: 1 }] } }), text(words), ...END], [question])).toBe(`${words}\n\n${line(plain)}`);
    // A member who can't get SNAP, whichever call ends first.
    const [member, alone] = [result("us-ny-snap", { error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: "us-ny-snap" }), result("us-ny-snap", full)];
    for (const parts of [[...member, ...alone], [...alone, ...member]]) {
      expect(await shown([...parts, text(MEMBER_CANNOT_GET_SNAP), ...END], ["I applied for SNAP in NYC. My husband can't get SNAP. What can I get on my own?"])).toBe(MEMBER_CANNOT_GET_SNAP);
    }
  });

  it("keeps what is said of another result beside a refusal that leaves it, and nothing beside one that doesn't", async () => {
    const refusal = { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-ca-snap" };
    const [asked, words] = [["SNAP in California? Would I get faster service?"], "Faster service: yes."];
    const answer = (value: object) => shown([...result("us-ca-snap", value), text(words), ...END], asked);
    expect(await answer({ ...refusal, other_results: [{ name: "expedited_service_available", value: "holds" }] })).toBe(`${CANNOT_TELL}\n\nCalifornia, size unknown, ages unknown — Expedited service available is yes.`);
    expect(await answer(refusal)).toBe(CANNOT_TELL);
  });

  it("drops a refusal that a later call of the answer corrected, and keeps one that none did", async () => {
    const open = result("us-ca-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-ca-snap", until_corrected: true });
    const [asked, words] = [["SNAP in California?"], "**$298** a month."];
    const benefit = result("us-ca-snap", full);
    expect(await shown([...open, ...benefit, text(words), ...END], asked)).toBe(`${words}\n\n${line(plain)}`);
    expect(await shown([...open, text("I can't say."), ...END], asked)).toBe(CANNOT_TELL);
    // The text waits for the correction also in a chat without a word for SNAP, and beside a result for another State.
    expect(await shown([...open, text("About $298 a month."), ...END], ["How much help with groceries can I get in California?"])).toBe(CANNOT_TELL);
    const colorado = result("us-co-snap", { ...full, taken_as_given: { result: "$298", facts: "Colorado" } });
    const beside = await shown([...colorado, ...open, text("**$298** in Colorado."), ...END], asked);
    expect(beside.startsWith(`${CANNOT_TELL}\n\nColorado, size unknown, ages unknown — SNAP benefit is $298 a month.`)).toBe(true);
    // A result on how the office handles the case corrects nothing, and neither does one for another State.
    const other = result("us-ca-snap", { name: "expedited_service_available", value: "holds", program: "us-ca-snap" }, "lookup_value", { output: "expedited_service_available" });
    expect(await shown([...open, ...other, text("Faster service: yes."), ...END], asked)).toContain(CANNOT_TELL);
    expect(await shown([...benefit, ...open, text(words), ...END], asked)).toContain(CANNOT_TELL);
    // One that holds for the answer goes only with a result that the tools gave for a fuller call.
    const barred = result("us-ca-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-ca-snap" });
    const fuller = result("us-ca-snap", { ...full, after_refusal: true });
    expect(await shown([...barred, ...fuller, text(words), ...END], asked)).toBe(`${words}

${line(plain)}`);
    expect(await shown([...barred, ...benefit, text(words), ...END], asked)).toContain(CANNOT_TELL);
    expect(await shown([...barred, ...fuller, ...barred, text(words), ...END], asked)).toContain(CANNOT_TELL);
    const handled = result("us-ca-snap", { name: "expedited_service_available", value: "holds", program: "us-ca-snap", after_refusal: true }, "lookup_value", { output: "expedited_service_available" });
    expect(await shown([...barred, ...handled, text("Faster service: yes."), ...END], asked)).toContain(CANNOT_TELL);
  });

  describe("while a question with ready answers is open", () => {
    const HOME = "Colorado, 1 person, age 40";
    const args = { program: "us-co-snap", facts: { household_size: 1, all_household_members_experiencing_homelessness: true }, members: [{ facts: { member_age: 40 } }] };
    const shownOnce = (text: string): ChatTurn[] => [
      { role: "user", text: "How much SNAP in Colorado?" },
      { role: "assistant", text: `${HOME} \u2014 ${copy.PLACE_TO_STAY.question}`, calls: [{ args, result: { kind: "fact_missing", error: copy.PLACE_TO_STAY.question } }] },
      { role: "user", text },
    ];
    const AGAIN = `${HOME} \u2014 ${copy.CHOOSE} ${copy.PLACE_TO_STAY.question}`;

    /** The chat after `count` answers without a calculation, each with the question under it. */
    const after = (count: number, asked: string): ChatTurn[] => [...shownOnce(asked), ...Array.from({ length: count }, (): ChatTurn[] => [{ role: "assistant", text: `Here.\n\n${AGAIN}` }, { role: "user", text: asked }]).flat()];

    it("answers everything else, with the question under two such answers at most", async () => {
      const words = "You can apply online, by mail or at your county office.\n\n- Bring proof of who you are.\n- Bring proof of what you earn.";
      for (const asked of ["How do I apply?", "Thanks, bye"]) {
        for (const count of [0, 1]) expect(await shown([text(words), ...END], after(count, asked)), String(count)).toBe(`${words}\n\n${AGAIN}`);
        for (const count of [2, 3]) expect(await shown([text(words), ...END], after(count, asked)), String(count)).toBe(words);
      }
      // Without words of its own the answer is the question, and the third time a sentence on what is missing.
      for (const own of [[], [text("You'd get $298.")]]) {
        for (const count of [0, 1]) expect(await shown([...own, ...END], after(count, "yes"))).toBe(AGAIN);
        expect(await shown([...own, ...END], after(2, "yes!!"))).toBe(UNANSWERED);
      }
    });

    it("takes each call of a message once, which the page sends among the parts and beside them", () => {
      const toolInvocations = ["2026-01", "2026-02"].map((period, i) => ({ state: "result", toolCallId: `call-${i}`, toolName: "compute", args: { ...args, period }, result: { kind: "fact_missing", error: copy.PLACE_TO_STAY.question } }));
      const [turn] = chatTurns([{ role: "assistant", content: AGAIN, toolInvocations, parts: [...toolInvocations.map((toolInvocation) => ({ type: "tool-invocation", toolInvocation })), { type: "text", text: AGAIN }] }]);
      expect(turn.calls!.map((one) => (one.args as { period: string }).period)).toEqual(["2026-01", "2026-02"]);
    });

    describe("never cuts a number to call for help", () => {
      const HELP = [
        "You can call 2-1-1 for food today.", "Call 211 or 311.", "The National Hunger Hotline is 1-866-348-6479.", "Call the National Domestic Violence Hotline at 1-800-799-SAFE (7233).", "Call (800) 273-8255, 24 hours a day, 7 days a week.",
        "Text HOME to 741741.", "LEAP has a line of its own: 1 866 432 8435.", "Call 1.800.985.5990. People who listen are there.", "I'm sorry to hear that. Text **HOME** to **741741**.", "Text the word HOME to the number 741741.", "Text HOME to 741-741.", "Text HOPENY (467369).",
        "Call 1-877-846-7369 or text 467369.", "Call the domestic violence hotline at 1\u2011800\u2011799\u20117233.", "Call (800)799-7233.", "[Call the hotline](tel:18007997233).", "I'm sorry to hear that. Call 211 or visit www.211colorado.org.", "I'm sorry to hear that. Call 211 or visit [211colorado.org](https://www.211colorado.org).", "I'm sorry to hear that. Call 211 or visit 211colorado.org.",
        "Colorado Crisis Services: 1-844-493-8255, or text TALK to 38255.", "Call 1-800-RUNAWAY.", "Call (800) 799-SAFE.", "Call the National Hunger Hotline\u20141-866-3-HUNGRY.", "Env\u00ede HOLA al 741741.",
      ];
      /** With these no question stands. */
      const URGENT = [
        "I'm so sorry that you feel this way. Please call or text 988 now. It's free and open 24/7.", "Call 911 if you're in danger.", "Please dial 9-1-1 right away.", "The number is 988, and you can press 1 for the Veterans Crisis Line.", "- **988 Suicide & Crisis Lifeline**: call or text 9-8-8",
        "I'm so sorry. Please call or text **988** right now. You're not alone.", "Call 9\u20118\u20118 now.", "If you're in danger, call 911 (24/7).", "I'm so sorry. 988 is open 24\u202fhours a day.", "Call 988 (press **1** for veterans).", "Call 988. In the next 24 hours, stay with somebody.", "Please call the Lifeline\u2014988\u2014now.",
      ];
      /** With other numbers in them, which aren't money. */
      const HOURS = [
        "Call the National Hunger Hotline at 1-866-3-HUNGRY (1-866-348-6479), Monday through Friday, 7 a.m. to 10 p.m.", "If you're under 18, call 1-800-422-4453.", "Call 211, they speak more than 180 languages.", "The county can help at 303-866-4451 ext. 2, 8 to 5.",
        "Por favor, llama o env\u00eda un mensaje de texto al 988, disponible las 24 horas.", "Llama al 988. Est\u00e1 abierto las 24 horas, los 7 d\u00edas de la semana.",
      ];
      const refused = result("us-co-snap", { error: copy.PLACE_TO_STAY.question, kind: "fact_missing", program: "us-co-snap" }, "compute", args);

      it("in a text without another number, which goes out whole", async () => {
        for (const words of [...HELP, ...URGENT]) {
          const whole = URGENT.includes(words) ? words : `${words}\n\n${AGAIN}`;
          for (const count of [0, 1]) expect(await shown([text(words), ...END], after(count, "I don't want to live anymore")), words).toBe(whole);
          expect(await shown([text(words), ...END], shownOnce(copy.PLACE_TO_STAY.yes)), words).toBe(words);
          // As the assistant writes it, in pieces.
          expect(await shown([...words.split(/(?<= )/).map(text), ...END], after(0, "I have nothing to eat today")), words).toBe(whole);
        }
      });

      it("beside hours, ages and other numbers that aren't money", async () => {
        for (const words of HOURS) {
          const sentence = words.startsWith("Llama") ? words.slice(0, words.indexOf(".") + 1) : words;
          expect(await shown([text(words), ...END], after(0, "I have nothing to eat today")), words).toBe(words.includes("988") ? sentence : `${sentence}\n\n${AGAIN}`);
          expect(await shown([...refused, text(words), ...END], ["SNAP in Colorado? I have nothing to eat today."]), words).toContain(sentence);
        }
      });

      it("without a question under 988 or 911, until the next calculation asks", async () => {
        const words = "Please call 988 now.", asked = ["SNAP in Colorado? I don't want to live anymore."];
        expect(await shown([...refused, text(words), ...END], asked)).toBe(words);
        expect(await shown([...refused, text(words), ...END], after(0, "I don't want to live anymore"))).toBe(words);
        // The question is still open: an amount without a calculation waits, and the next one asks.
        const later: ChatTurn[] = [...after(0, "I don't want to live anymore"), { role: "assistant", text: words }, { role: "user", text: "Thanks. And SNAP?" }];
        expect(await shown([text("You'd get $298."), ...END], later)).toBe(AGAIN);
        expect(await shown([...refused, ...END], later)).toBe(`${HOME} \u2014 ${copy.PLACE_TO_STAY.question}`);
        // Another reason stays, and a telephone number is no emergency.
        expect(await shown([...result("us-co-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-co-snap" }), text(words), ...END], asked)).toBe(`${words}\n\n${CANNOT_TELL}`);
        expect(await shown([text("Call 303-988-4451."), ...END], after(0, "Who can help?"))).toBe(`Call 303-988-4451.\n\n${AGAIN}`);
      });

      it("in a text with an amount, a list or the question, of which the sentences for help stay", async () => {
        const first = `${HOME} \u2014 ${copy.PLACE_TO_STAY.question}`;
        for (const [words, left] of [
          ["Please call or text 988 now. You'd get $298 a month.", "Please call or text 988 now."], ["SNAP would be about $298. If you have nothing to eat, call 2-1-1 today! Offices open at 8.", "If you have nothing to eat, call 2-1-1 today!"],
          ["- **Food today:** 211\n- **Shelter tonight:** 2-1-1\n- **SNAP:** about $298", "- **Food today:** 211\n\n- **Shelter tonight:** 2-1-1"], ["Call 1-866-348-6479, 7 a.m. to 10 p.m. You'd get 298.", "Call 1-866-348-6479, 7 a.m. to 10 p.m."],
          ["The most for one person is $298. 211 can help you find food today.", "211 can help you find food today."], ["You'd get 298. 988 is there for you day and night.", "988 is there for you day and night."], ["It's 298. 2-1-1 can help.", "2-1-1 can help."],
          ["1. Call 911 if you're in danger.\n2. Call 988 to talk to somebody.\n3. Apply for SNAP.", "Call 911 if you're in danger.\n\nCall 988 to talk to somebody."], ["1) Call 988.\n2) It's $211.", "1) Call 988."],
          [`You can call 211. ${copy.PLACE_TO_STAY.question}`, "You can call 211."],
        ]) {
          const question = (words: string) => (/988|911/.test(left) ? left : `${left}\n\n${words}`);
          expect(await shown([text(words), ...END], after(0, "I have nothing to eat today")), words).toBe(question(AGAIN));
          expect(await shown([text(words), ...END], shownOnce(copy.PLACE_TO_STAY.yes)), words).toBe(left);
          // Beside the question where it comes the first time, and beside another reason.
          expect(await shown([...refused, text(words), ...END], ["SNAP in Colorado? I have nothing to eat today."]), words).toBe(question(first));
          expect(await shown([...result("us-co-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-co-snap" }), text(words), ...END], ["SNAP in Colorado? I have nothing to eat today."]), words).toBe(`${left}\n\n${CANNOT_TELL}`);
        }
      });

      it("and lets no amount through", async () => {
        for (const words of ["You'd get $211.", "You'd get $ 988 now.", "It's 211 a month.", "It comes to 911 dollars.", "You'd get 211.", "You'd receive about 311.", "It's 988/month.", "That's 211 in SNAP.", "Your SNAP would be 311 dollars.", "Call 988, and you'd get $298.", "Call 211, you get 298 a month.", "Llama al 211, recibes 298 al mes.", "Son 211 d\u00f3lares.", "1800 monthly.", "The limit is 1800 total.", "About 2110.", "It's 211.50.", "24 a month.", "You get $24 hours from now."]) {
          expect(await shown([text(words), ...END], after(0, "And now?")), words).toBe(AGAIN);
        }
      });
    });

    it("holds the amount back after an answer too, until a calculation gives it", async () => {
      const clicked = shownOnce(copy.PLACE_TO_STAY.yes);
      const later: ChatTurn[] = [...clicked, { role: "assistant", text: "Thanks." }, { role: "user", text: "And how long does it take?" }];
      const given = result("us-co-snap", { outputs: [{ name: "snap_benefit", value: 270 }] }, "compute", args);
      for (const chat of [clicked, later]) {
        expect(await shown([text("You'd get $298."), ...END], chat)).toBe(NOT_YET);
        expect(await shown([text("Thanks. The office usually has a month."), ...END], chat)).toBe("Thanks. The office usually has a month.");
        expect(await shown([...given, text("You'd get $270."), ...END], chat)).toBe("You'd get $270.");
      }
    });

    it("holds nothing back any more for an answer without an age once an amount was calculated with one", async () => {
      const { members: _ages, ...bare } = args, words = "The office has 30 days.";
      const asked: ChatTurn[] = [{ role: "user", text: "I'm 40, no home. How much SNAP in Colorado?" }, { role: "assistant", text: `Colorado, 1 person, age unknown \u2014 ${copy.PLACE_TO_STAY.question}`, calls: [{ args: bare, result: { kind: "fact_missing", error: copy.PLACE_TO_STAY.question } }] }, { role: "user", text: copy.PLACE_TO_STAY.yes }];
      const moved: ChatTurn[] = [...asked, { role: "assistant", text: "Thanks." }, { role: "user", text: "I have a flat now." }];
      expect(await shown([text(words), ...END], moved)).toBe(NOT_YET);
      const flat = { ...args, facts: { household_size: 1, all_household_members_experiencing_homelessness: false, household_shelter_costs_incurred: 450 } };
      const after = (one: object): ChatTurn[] => [...moved, { role: "assistant", text: "$116", calls: [{ args: one, result: { outputs: [{ name: "snap_benefit", value: 116 }] } }] }, { role: "user", text: "How long does it take?" }];
      expect(await shown([text(words), ...END], after(flat))).toBe(words);
      // An amount for a household of two says nothing on it.
      expect(await shown([text(words), ...END], after({ ...flat, facts: { ...flat.facts, household_size: 2 } }))).toBe(NOT_YET);
    });

    it("leaves what the assistant says on something else where it calculates again, unless that has a number in it or puts the question", async () => {
      const again = result("us-co-snap", { error: `${copy.CHOOSE} ${copy.PLACE_TO_STAY.question}`, kind: "fact_missing", program: "us-co-snap" }, "compute", args);
      const words = "You can apply online, by mail or at your county office.";
      for (const count of [0, 1, 2]) for (const own of [words, `Applying online? ${words}`]) expect(await shown([...again, text(own), ...END], after(count, "How do I apply?"))).toBe(`${own}\n\n${AGAIN}`);
      for (const own of [`${words} You'd get $298.`, `${words} ${copy.PLACE_TO_STAY.question}`]) expect(await shown([...again, text(own), ...END], after(0, "How do I apply?")), own).toBe(AGAIN);
      // The first time the question stands alone.
      expect(await shown([...again, text(words), ...END], ["How much SNAP in Colorado, and how do I apply?"])).toBe(AGAIN);
    });

    it("asks whether the household is still homeless only where the assistant's next call doesn't say it", async () => {
      const still = result("us-co-snap", { error: "Is your household still homeless?", kind: "household_facts_missing", program: "us-co-snap" }, "compute", args);
      const refused = result("us-co-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-co-snap", withheld_outputs: ["snap_benefit"] }, "compute", args);
      const given = result("us-co-snap", { outputs: [{ name: "snap_benefit", value: 298 }] }, "compute", args);
      const asked = ["What if I rent a room in Colorado? How much SNAP?"];
      expect(await shown([...still, text("You'd get $298."), ...END], asked)).toBe("Is your household still homeless?");
      // Only a result answers it.
      expect(await shown([...still, ...refused, text("No amount."), ...END], asked)).toBe(`Is your household still homeless?\n\n${CANNOT_TELL}`);
      expect(await shown([...still, ...given, text("You'd get $298."), ...END], asked)).toBe("You'd get $298.");
    });

    it("says that the ages are missing only where the assistant's next call doesn't name them", async () => {
      for (const error of [ASK_AGES, WITHOUT_AGES]) {
        const { members: _ages, ...bare } = args;
        const missing = result("us-co-snap", { error, kind: "household_facts_missing", program: "us-co-snap" }, "compute", bare);
        const refused = result("us-co-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-co-snap", withheld_outputs: ["snap_benefit"] }, "compute", args);
        const asked = ["SNAP in Colorado?"];
        expect(await shown([...missing, text("You'd get $298."), ...END], asked)).toBe(error);
        expect(await shown([...missing, ...refused, text("No amount."), ...END], asked)).toBe(CANNOT_TELL);
        const question = result("us-co-snap", { error: copy.PLACE_TO_STAY.question, kind: "fact_missing", program: "us-co-snap" }, "compute", args);
        expect(await shown([...missing, ...question, text("Which one?"), ...END], asked)).toBe(`Colorado, 1 person, age 40 \u2014 ${copy.PLACE_TO_STAY.question}`);
      }
    });

    it("lets a question on an amount that came later alone", async () => {
      const later: ChatTurn[] = [...shownOnce("I lost the job."), { role: "assistant", text: "You could get **$298** a month.", calls: [{ args, result: { outputs: [{ name: "snap_benefit", value: 298 }] } }] }, { role: "user", text: "Is that every month?" }];
      const words = "Yes. You'd get $298 each month while your situation stays the same.";
      expect(await shown([text(words), ...END], later)).toBe(words);
    });

    it("asks one question at a time, also for two households", async () => {
      const waits = (program: string, form: copy.ReadyQuestion) => result(program, { error: form.question, kind: "fact_missing", program }, "compute", { ...args, program });
      const both = await shown([...waits("us-co-snap", copy.BILL), ...waits("us-ny-snap", copy.PLACE_TO_STAY), text("You'd get $298."), ...END], ["How much SNAP in Colorado, and in New York City?"]);
      expect(both).toBe(`${HOME} \u2014 ${copy.BILL.question}`);
    });

    it("leaves an answer with an amount of SNAP from a call as it is", async () => {
      const york = result("us-ny-snap", { outputs: [{ name: "snap_benefit", value: 298 }], taken_as_given: { result: "$298", facts: plain } });
      const words = "**$298 a month** in New York.";
      expect(await shown([...york, text(words), ...END], shownOnce("And if I lived in New York City?"))).toBe(`${words}\n\n${line(plain)}`);
    });

    const LINE = (name: string, value: string) => `${HOME} \u2014 SNAP ${name} is ${value} a month.`;

    it.each([
      "You can apply online. You'd get about $298.", "You can apply online. Or 298 a month.", "**SNAP: $298**\nAsk your county.", "Yes, $298.", "So that's **298** each month.", "Your SNAP benefit works out to $298 a month.", "You'd get 298.",
      "Your SNAP benefit for the month would be 298.", "You'd get **298** per **month**.", "Your benefit would be roughly two hundred dollars.", "You'd likely get between 200 and 298 per month.", "You\u2019d get the maximum, $298.", "In New York you'd get $298, as I said.",
      // Every other number too. The visitor can ask again after the question.
      "The office has 30 days. If your income for the month is under $150, it has to give you SNAP within 7 days.", "The maximum SNAP benefit for one person is $298 a month.", "You renew every 6 months.", "1. Apply online.\n2. Talk to the office.",
      `How to apply: online or by mail. ${copy.PLACE_TO_STAY.question}`,
    ])("says nothing of the assistant's where it has a number in it and this answer calculated no SNAP, or puts the question itself: %s", async (words) => {
      for (const count of [0, 1]) expect(await shown([text(words), ...END], after(count, "How do I apply?"))).toBe(AGAIN);
      expect(await shown([text(words), ...END], after(2, "How do I apply?"))).toBe(UNANSWERED);
      // A gross income that was looked up in the same answer is no amount of SNAP. It has a line of the app's own.
      const looked = result("us-co-snap", { name: "snap_gross_monthly_income", value: 1100, taken_as_given: { result: "$1,100", facts: plain } }, "lookup_value", { ...args, output: "snap_gross_monthly_income" });
      expect(await shown([...looked, text(words), ...END], shownOnce("And that?"))).toBe(`${LINE("gross monthly income", "$1,100")}\n\n${AGAIN}`);
    });

    it.each([
      "The office usually has a month to decide. Ask for expedited SNAP when you apply.", "Applying online? Start with your county's page.", "Who works at least half time has no time limit.",
      "LEAP pays once a winter. It goes to your utility.", "These count as income: Social Security and wages. These don't count: Loans.",
    ])("keeps an answer without a number whole: %s", async (words) => {
      expect(await shown([text(words), ...END], shownOnce("How does that work?"))).toBe(`${words}\n\n${AGAIN}`);
      // What the app adds to it has numbers of its own.
      const looked = result("us-co-snap", { name: "snap_net_income", value: 500, taken_as_given: { result: "$500", facts: plain } }, "lookup_value", { ...args, output: "snap_net_income" });
      expect(await shown([text("I'll look."), ...looked, text(words), ...END], shownOnce("And my net income?"))).toBe(`I'll look.\n\n${words}\n\n${LINE("net income", "$500")}\n\n${AGAIN}`);
    });

    it("counts only what this answer calculated as SNAP, and gives other results on lines of the app's own", async () => {
      const york: ChatTurn[] = [{ role: "user", text: "SNAP in New York City?" }, { role: "assistant", text: "**$298**", calls: [{ args: { ...args, program: "us-ny-snap" }, result: { outputs: [{ name: "snap_benefit", value: 298 }] } }] }, ...shownOnce("How do I apply?")];
      expect(await shown([text("In Colorado you'd get $298 in SNAP."), ...END], york)).toBe(AGAIN);
      const tax = result("us-oasdi-wage-tax", { outputs: [{ name: "oasdi_wage_tax", value: 744 }] });
      const taxed = "United States, size unknown, ages unknown \u2014 OASDI wage tax is $744 a year.";
      expect(await shown([...tax, text("It's $744 a year."), ...END], shownOnce("And my Social Security tax?"))).toBe(`${taxed}\n\n${AGAIN}`);
      expect(await shown([...tax, text("It's $744 a year."), ...END], after(2, "And my Social Security tax?"))).toBe(`${taxed}\n\n${UNANSWERED}`);
      // The most for one person is no amount of this household.
      const most = result("us-co-snap", { name: "snap_maximum_allotment", value: 298 }, "lookup_value", { ...args, output: "snap_maximum_allotment" });
      for (const words of ["Yes, $298.", "The most for one person is $298 a month."]) expect(await shown([...most, text(words), ...END], shownOnce("Is my benefit the maximum?")), words).toBe(`${LINE("maximum allotment", "$298")}\n\n${AGAIN}`);
      expect(await shown([...most, text("That depends on the question below."), ...END], shownOnce("Is my benefit the maximum?"))).toBe(`That depends on the question below.\n\n${LINE("maximum allotment", "$298")}\n\n${AGAIN}`);
    });

    it("leaves the answer alone where the amount was given and only a figure beside it waits", async () => {
      const waits = `I leave out the figures that change with one more answer. The amount of SNAP is the same either way. ${copy.PLACE_TO_STAY.question}`;
      const chat: ChatTurn[] = [
        { role: "user", text: "How much SNAP in Colorado, and what's the net income?" },
        { role: "assistant", text: `$298\n\n${HOME} \u2014 ${waits}`, calls: [{ args, result: { outputs: [{ name: "snap_benefit", value: 298 }], extra_outputs_errors: [{ name: "snap_net_income", error: waits, figure_only: true }] } }] },
        { role: "user", text: "How do I apply for the $298?" },
      ];
      expect(await shown([text("You can apply for the $298 online."), ...END], chat)).toBe("You can apply for the $298 online.");
      expect(await shown([text("It stays at $298."), ...END], [chat[0], chat[1], { role: "user", text: copy.PLACE_TO_STAY.yes }])).toBe("It stays at $298.");
      // A figure that was asked for by itself has no amount beside it.
      const alone: ChatTurn[] = [chat[0], { role: "assistant", text: `${HOME} \u2014 ${waits}`, calls: [{ args, result: { error: waits, figure_only: true } }] }, chat[2]];
      expect(await shown([text("You'd get $250."), ...END], alone)).toBe(AGAIN);
    });
  });

  it("waits with what the assistant writes before its call once the visitor has given a ready answer, which has no word for SNAP", async () => {
    for (const form of [copy.BILL, copy.PLACE_TO_STAY]) {
      const chat = ["How much SNAP in Colorado?", `Colorado, 1 person, age 40 — ${form.question}`, form.no];
      const held = result("us-co-snap", { error: CANNOT_TELL, kind: "member_cannot_get_snap", program: "us-co-snap" });
      expect(await shown([text("You'd get $210."), ...held, ...END], chat), form.no).toBe(CANNOT_TELL);
    }
  });

  it("waits with it in every chat that has calculated SNAP, whatever the last message says", async () => {
    const gives = { outputs: [{ name: "snap_benefit", value: 298 }], taken_as_given: { result: "$298", facts: "A" } };
    const before: ChatTurn[] = [{ role: "user", text: "Help with groceries in Colorado?" }, { role: "assistant", text: "**$298**", calls: [{ args: { program: "us-co-snap" }, result: gives }] }, { role: "user", text: "Actually I earn $2,200 a month." }];
    const held = result("us-co-snap", { error: UNDETERMINED["us-co-snap"], kind: "snap_not_determined", program: "us-co-snap" });
    expect(await shown([text("You'll still get $298."), ...held, ...END], before)).toBe(UNDETERMINED["us-co-snap"]);
    expect(await shown([text("You'll still get $298."), ...END], before)).toBe("You'll still get $298.");
  });

  it("stays away from a first month that was calculated, in any State", async () => {
    const asked = ["I applied for CalFresh January 16. My full benefit is $298. What's the prorated amount before rounding?"];
    const missing = ca({ ...full, outputs: [...full.outputs, { name: FORMULA, value: null }], not_calculated: { outputs: [FORMULA] } });
    for (const parts of [[...missing, ...prorated], [...prorated, ...missing]]) {
      const answer = await shown([...parts, text("The prorated amount is about $153.80."), ...END], asked);
      expect(answer).toBe(`The prorated amount is about $153.80.\n\n${line(plain)}`);
    }
    const colorado = result("us-co-snap", { outputs: [{ name: "snap_benefit", value: 298 }, { name: "snap_initial_month_prorated_allotment", value: 149 }], taken_as_given: { result: "$298", facts: plain } });
    const words = "Your sister: **$149** for the first month. You: **$298** a month.";
    for (const own of [full, none(flagged)]) for (const parts of [[...colorado, ...ca(own)], [...ca(own), ...colorado]]) {
      const answer = await shown([...parts, text(words), ...END], ["My sister applied in Colorado Jan 16. Estimate her first month of SNAP and my regular full month in California."]);
      if (own === full) expect(answer.startsWith(words)).toBe(true);
      else {
        expect(answer).toContain(FIRST_MONTH_SENTENCE);
        expect(answer).toContain("Colorado, size unknown, ages unknown — SNAP benefit is $298 a month.");
        expect(answer).not.toContain("Your sister");
      }
    }
    // The first month's own amount, with the share stated.
    const stated = `${flagged}, initial month share: $202`;
    expect(await shown([...ca(none(flagged)), ...ca({ taken_as_given: { result: "$202", facts: stated } }), text("**$202**"), ...END], asked)).not.toContain("Axiom can't");
  });

  it("writes each sentence once, also where the model wrote it", async () => {
    const own = "Axiom can't calculate the part of the first month yet. A full month is $298.";
    expect(await shown([...ca(none(flagged)), ...ca(whole), text(own), ...END], ["My first month?"])).toBe(
      `${FIRST_MONTH_SENTENCE}\n\nCalifornia, size unknown, ages unknown — SNAP benefit is $298 a month.\n\n${FULL_MONTH}`
    );
    const FULL = `${FIRST_MONTH_SENTENCE} ${FULL_MONTH}`;
    const cash = result("us-ca-tanf", { error: pausedReply("us-ca-tanf"), kind: "program_paused", program: "us-ca-tanf" });
    for (const written of [FIRST_MONTH_SENTENCE, FULL, FULL.replaceAll("'", "\u2019")]) for (const before of [[], cash]) {
      const answer = (await shown([...before, ...ca(none(flagged)), ...ca(whole), text(written), ...END], ["My first month?"])).replaceAll("\u2019", "'");
      expect(FULL.split(/(?<=\.) /).map((sentence) => answer.split(sentence).length - 1), written).toEqual([1, 1, 1, 1, 1]);
    }
    // Beside a figure that isn't an amount of SNAP too.
    const income = ca({ name: "snap_net_income", value: 500, taken_as_given: { result: "Snap net income ($500)", facts: plain } }, "lookup_value");
    for (const parts of [[...ca(whole), ...income], [...income, ...ca(whole)]]) expect((await shown([...parts, text("Here."), ...END], ["How much CalFresh?"])).endsWith(`\n\n${FULL_MONTH}`)).toBe(true);
    // The same under an answer that the assistant wrote, also where it wrote the sentence itself.
    for (const words of ["**$298** a month.", `**$298** a month. ${FULL_MONTH}`]) expect(await shown([...ca(whole), text(words), ...END], ["How much CalFresh?"])).toBe(words.includes(FULL_MONTH) ? `${words}\n\n${line(plain)}` : `${words}\n\n${line(plain)}\n\n${FULL_MONTH}`);
    // One call that named the month of the application, and one that didn't.
    const named = { ...whole, taken_as_given: { ...whole.taken_as_given, full_month: fullMonthNotice("us-ca-snap", true) } };
    for (const parts of [[...ca(whole), ...ca(named)], [...ca(named), ...ca(whole)]]) expect(await shown([...parts, text("Here."), ...END], ["How much CalFresh?"])).toBe(`Here.\n\n${line(plain)}\n\n${fullMonthNotice("us-ca-snap", true)}`);
  });
});

describe("a question on SNAP and on a paused program", () => {
  const CASH = pausedReply("us-ca-tanf");
  const asked = ["How much SNAP and cash assistance in California?"];
  const question = result("us-ca-snap", { error: QUESTION, kind: "household_facts_missing", program: "us-ca-snap" });
  const refused = result("us-ca-tanf", { error: CASH, kind: "program_paused", program: "us-ca-tanf" });

  it("gets SNAP's question and only the paused replies returned by a tool", async () => {
    const both = [QUESTION, CASH].sort();
    for (const parts of [

      [...refused, ...question], [...refused, ...question, text(CASH)], [...question, text(CASH), ...refused],
    ]) expect((await shown([...parts, ...END], asked)).split("\n\n").sort()).toEqual(both);
    expect(await shown([...question, text(CASH), ...END], asked)).toBe(QUESTION);
    expect(await shown([...question, text(GEORGIA), ...END], asked)).toBe(QUESTION);
    expect(await shown([...question, text("Cash assistance is about $400."), ...END], asked)).toBe(QUESTION);
  });

  it("a member's question stays beside the reply for one who can't get SNAP, in both orders", async () => {
    const ny = (kind: string, error: string) => result("us-ny-snap", { error, kind, program: "us-ny-snap" });
    const [student, barred] = [ny("student_facts_missing", "Which of these apply?"), ny("member_cannot_get_snap", MEMBER_CANNOT_GET_SNAP)];
    for (const parts of [[...student, ...barred], [...barred, ...student]]) {
      expect(await shown([...parts, ...END], [NY])).toBe(`Which of these apply?\n\n${MEMBER_CANNOT_GET_SNAP}`);
    }
  });
});

describe("the line under a SNAP amount", () => {
  const given = (amount: number, facts: string) => ({ taken_as_given: { result: `$${amount}`, facts } });
  const LINE = "This takes as given: A. If one of these is wrong, tell me.";

  it("stands under every answer with a SNAP result, once for each set of facts", async () => {
    const base = result("us-ny-snap", given(571, "A"));
    expect(await shown([...base, text("**Estimated"), text(" SNAP: $571/month.**"), ...END], [NY])).toBe(`**Estimated SNAP: $571/month.**\n\n${LINE}`);
    expect(await shown([...result("us-ny-snap", given(571, "A"), "lookup_value"), text("$571."), ...END], [NY])).toBe(`$571.\n\n${LINE}`);
    // Whatever the model writes in its place.
    expect(await shown([...base, text("$571. This takes as given: B."), ...END], [NY])).toBe(`$571. This takes as given: B.\n\n${LINE}`);
    expect(await shown([...base, ...result("us-ny-snap", given(646, "B")), text("$571, or $646."), ...END], [NY])).toBe(
      "$571, or $646.\n\n$571 takes as given: A.\n\n$646 takes as given: B. If one of these is wrong, tell me."
    );
    // Cut off after the last tool call.
    expect(await shown([text("I'll look."), ...base, { type: "finish" }], [NY])).toBe(`I'll look.\n\n${LINE}`);
    // No result, no line.
    expect(await shown([...result("us-oasdi-wage-tax", { outputs: [] }), text("**Tax: $789.**"), ...END], ["My tax in New York?"])).toBe("**Tax: $789.**");
  });

  it("a refusal stands whatever was calculated before it, until a later call gives the amount for the same household and month", async () => {
    const gives = { ...given(571, "A"), outputs: [{ name: "snap_benefit", value: 571 }] };
    const amount = result("us-ny-snap", gives);
    const YORK = "New York, size unknown, ages unknown";
    for (const kind of ["household_facts_missing", "members_missing", "student_facts_missing", "snap_not_determined", "age_contradicts_answer", "care_costs_contradict_answer", "energy_aid_missing", "fact_missing"]) {
      const refusal = result("us-ny-snap", { error: "Refused.", kind, program: "us-ny-snap" });
      // The questions for a fact that another one needs stand alone, whatever amount of that household the answer has besides.
      const waits = ["care_costs_contradict_answer", "energy_aid_missing", "fact_missing"].includes(kind);
      const answer = waits ? "Refused." : `**$571**\n\n${LINE}`;
      expect(await shown([...refusal, ...amount, text("**$571**"), ...END], [NY]), kind).toBe(answer);
      // The call before it left out the size and the ages.
      const whole = result("us-ny-snap", gives, "compute", { facts: { household_size: 1 }, members: [{ facts: { member_age: 40 } }] });
      if (!waits) expect(await shown([...refusal, ...whole, text("**$571**"), ...END], [NY]), kind).toBe(answer);
      // Another month settles nothing.
      expect(await shown([...refusal, ...result("us-ny-snap", gives, "compute", { period: "2026-02" }), text("**$571**"), ...END], [NY]), kind).toBe(`Refused.\n\n${YORK} (2026-02) \u2014 SNAP benefit is $571 a month.`);
      // Another result settles what the assistant can correct, not who gets SNAP.
      const net = result("us-ny-snap", { name: "snap_net_income", value: 500, ...given(500, "A") }, "lookup_value");
      expect(await shown([...refusal, ...net, text("**$500**"), ...END], [NY]), kind).toBe(waits || kind === "snap_not_determined" ? `Refused.\n\n${YORK} \u2014 SNAP net income is $500 a month.` : `**$500**\n\n${LINE}`);
      // An amount from before doesn't count, in this answer or in the chat.
      expect(await shown([...amount, ...refusal, text("**$571**"), ...END], [NY]), kind).toBe("Refused.");
      expect(await shown([...refusal, text("It stays at that."), ...END], [NY, { role: "assistant", text: "**$571**", calls: [{ args: { program: "us-ny-snap" }, result: gives }] }, "And if I earn $2,200?"]), kind).toBe("Refused.");
      // Without a result the refusal is the whole reply.
      expect(await shown([...refusal, text("Roughly $485."), ...END], [NY]), kind).toBe("Refused.");
      expect(await shown([text("Roughly $485."), ...refusal, ...END], [NY]), kind).toBe("Refused.");
      const other = result("us-co-snap", { ...given(298, "A"), outputs: [{ name: "snap_benefit", value: 298 }] });
      expect(await shown([...other, ...refusal, text("**$298**"), ...END], [NY]), kind).toBe("Refused.\n\nColorado, size unknown, ages unknown — SNAP benefit is $298 a month.");
    }
    // One refusal takes no other one away. Of two questions on a household only the newer one is asked.
    const refused = (kind: string, error: string) => result("us-ny-snap", { error, kind, program: "us-ny-snap" });
    const [unclear, student] = [refused("snap_not_determined", "Axiom can't tell yet."), refused("student_facts_missing", "Is the student enrolled at least half time?")];
    const net = result("us-ny-snap", { name: "snap_net_income", value: 500 }, "lookup_value");
    expect(await shown([...unclear, ...student, text("$298"), ...END], [NY])).toBe("Is the student enrolled at least half time?\n\nAxiom can't tell yet.");
    expect(await shown([...unclear, ...student, ...net, text("$298"), ...END], [NY])).toBe(`Axiom can't tell yet.\n\n${YORK} \u2014 SNAP net income is $500 a month.`);
    expect(await shown([...unclear, ...student, ...amount, text("**$571**"), ...END], [NY])).toBe(`**$571**\n\n${LINE}`);
    expect(await shown([...refused("members_missing", "How many people live in your household?"), ...student, text("$298"), ...END], [NY])).toBe("Is the student enrolled at least half time?");
    const barred = result("us-ny-snap", { error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: "us-ny-snap" });
    expect(await shown([...amount, ...barred, text("**$571**"), ...END], [NY])).toBe(MEMBER_CANNOT_GET_SNAP);
    expect(await shown([...barred, text("About $400 for the others."), ...END], [NY])).toBe(MEMBER_CANNOT_GET_SNAP);
  });
});

describe("the history of an open chat", () => {
  const georgia = { program: "us-ga-snap", outputs: [{ name: "snap_benefit", value: 485 }] };
  const user = (content: string) => ({ role: "user", content, parts: [{ type: "text", text: content }] });
  /** A turn as the page sends it: the calls twice, in parts and beside them. */
  const turn = (text: string, toolName: string, args: object, result: object) => {
    const toolInvocation = { state: "result", step: 0, toolCallId: `${toolName}-1`, toolName, args, result };
    return {
      role: "assistant", content: text, toolInvocations: [toolInvocation],
      parts: [{ type: "tool-invocation", toolInvocation }, { type: "text", text }],
    };
  };

  it("loses an earlier amount for a paused State, and later turns that repeat it", () => {
    const { messages, outcomes } = withoutPausedResults([
      user(ASKED),
      turn("**Estimated SNAP: $485/month.**", "compute", { program: "us-ga-snap", facts: { household_size: 3 } }, georgia),
      user("And per year?"),
      { role: "assistant", content: "That's $5,820 a year.", parts: [{ type: "text", text: "That's $5,820 a year." }] },
      user("What was my amount again?"),
    ]);
    const reply = { role: "assistant", content: GEORGIA, parts: [{ type: "text", text: GEORGIA }] };
    expect(messages).toEqual([user(ASKED), reply, user("And per year?"), reply, user("What was my amount again?")]);
    expect(outcomes).toEqual([]);
  });

  it("the same in the AI SDK's own message format, without orphaned tool results", () => {
    const call = { type: "tool-call", toolCallId: "a", toolName: "compute", args: { program: "us-ga-snap" } };
    const kept = { type: "tool-call", toolCallId: "b", toolName: "compute", args: { program: "us-oasdi-wage-tax" } };
    const { messages } = withoutPausedResults([
      { role: "user", content: ASKED },
      { role: "assistant", content: [call] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "compute", result: georgia }] },
      { role: "assistant", content: [{ type: "text", text: "**Estimated SNAP: $485/month.**" }] },
      { role: "user", content: "And my tax?" },
      { role: "assistant", content: [kept] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "b", toolName: "compute", result: TAX.result }] },
    ]);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant", "user", "assistant", "tool"]);
    expect(JSON.stringify(messages)).not.toContain("485");
    expect(messages[1]).toEqual({ role: "assistant", content: GEORGIA });
  });

  it("gets both of Florida's replies for a food stamp value asked for beside the cash program", async () => {
    const output = "recurring_monthly_benefit_for_eligible_assistance_group";
    const [cash, snap] = [pausedReply("us-fl-tca"), pausedReply("us-fl-snap")];
    const refused = await (createTools().compute.execute as unknown as (args: object, options: object) => Promise<object>)({ program: "us-fl-tca", extra_outputs: [output, "tca_cash_benefit_to_issue", "no_such_output"] }, { toolCallId: "t", messages: [] });
    expect(refused).toMatchObject({ kind: "program_paused", program: "us-fl-tca", error: cash, extra_outputs_errors: [{ name: output, kind: "program_paused", program: "us-fl-snap", error: snap }] });
    const answer = await shown([...result("us-fl-tca", refused), text("SNAP: $487 per month."), ...END], ["Cash and food stamps in Florida?"]);
    expect(answer.split("\n\n").sort()).toEqual([snap, cash].sort());
  });

  it("loses Florida's food stamp amount from the cash program", () => {
    const output = "recurring_monthly_benefit_for_eligible_assistance_group";
    const { messages } = withoutPausedResults([
      user("Florida, 3 people"),
      turn("$485 a month", "lookup_value", { program: "us-fl-tca", output }, { program: "us-fl-tca", name: output, value: 485 }),
    ]);
    expect(messages[1].content).toBe(pausedReply("us-fl-snap"));
  });

  it("loses the cash amounts, and nothing else, in every form of a message", async () => {
    const CASH = pausedReply("us-ca-tanf");
    const now = { error: CASH, kind: "program_paused", program: "us-ca-tanf" };
    const snap = { program: "us-ca-snap", outputs: [{ name: "snap_benefit", value: 298 }] };
    const cash = { program: "us-ca-tanf", outputs: [{ name: "calworks_monthly_aid_payment", value: 480 }] };
    const calls = (result: object) => [
      { state: "result", toolCallId: "a", toolName: "compute", args: { program: "us-ca-snap" }, result: snap },
      { state: "result", toolCallId: "b", toolName: "compute", args: { program: "us-ca-tanf" }, result },
    ];
    const page = (text: string, result: object) => ({
      role: "assistant", content: text, toolInvocations: calls(result),
      parts: [...calls(result).map((toolInvocation) => ({ type: "tool-invocation", toolInvocation })), { type: "text", text }],
    });
    const asked = "What was my CalFresh estimate again, and what if I enroll in college?";
    const open = (answer: ReturnType<typeof page>) => [user("CalFresh and CalWORKs? My rent is $900."), answer, user("Per year?"), { role: "assistant", content: "CalFresh: $3,576. I used a rent of $900. The law says up to $2,200 for each child." }, user(asked)];
    const { messages } = withoutPausedResults(open(page("CalFresh: **$298** a month.\nCalWORKs: **$480** a month.\nRent: $900.", cash)));
    expect(messages).toEqual(open(page("CalFresh: **$298** a month.\nRent: $900.", now)));
    // The question on college stands alone, whatever was calculated before.
    const student = result("us-ca-snap", { error: "Does the student work 20 hours?", kind: "student_facts_missing", program: "us-ca-snap" });
    const words = "Your previous CalFresh estimate was $298 per month. Would you be enrolled at least half time?";
    expect(await shown([...student, text(words), ...END], ["CalFresh?", { role: "assistant", text: "**$298**", calls: [{ args: { program: "us-ca-snap" }, result: snap }] }, asked])).toBe("Does the student work 20 hours?");

    const core = (text: string, result: object) => [
      { role: "user", content: "CalFresh and CalWORKs?" },
      { role: "assistant", content: [{ type: "text", text }, ...calls(result).map(({ toolCallId, toolName, args }) => ({ type: "tool-call", toolCallId, toolName, args }))] },
      { role: "tool", content: calls(result).map(({ toolCallId, toolName, result }) => ({ type: "tool-result", toolCallId, toolName, result })) },
    ];
    expect(withoutPausedResults(core("CalFresh is $298.\nCash aid is $480.", cash)).messages).toEqual(core("CalFresh is $298.", now));
    // Nothing else was said.
    expect(withoutPausedResults([user("CalWORKs?"), page("**CalWORKs: $480 a month.**", cash)]).messages[1]).toEqual(page(CASH, now));
    // A chat without a cash result stays as it is, and so do the visitor's own words.
    const other = [user("I get $480 in CalWORKs. CalFresh?"), turn("CalWORKs: $480 counts as income.\n**$298**", "compute", { program: "us-ca-snap" }, snap)];
    expect(withoutPausedResults(other).messages).toEqual(other);
    expect(withoutPausedResults([user("I get $480 in CalWORKs."), page("Fine.", cash)]).messages[0]).toEqual(user("I get $480 in CalWORKs."));
  });

  it("keeps the results of the other States, however they were calculated", () => {
    const open = [
      user("How much CalFresh would we get in California?"),
      turn("**Estimated SNAP: $254/month.**", "compute", { program: "us-ca-snap", facts: { household_size: 3 } }, { program: "us-ca-snap", outputs: [{ name: "snap_benefit", value: 254 }] }),
      user("Per year?"),
      { role: "assistant", content: "$3,048 a year." },
    ];
    const { messages, outcomes } = withoutPausedResults(open);
    expect(messages).toEqual(open);
    expect(outcomes.some((o) => o.toolName === "compute")).toBe(true);
  });

  it("keeps everything else as it was", () => {
    const open = [
      user("How much tax in Georgia?"),
      turn("**Estimated tax: $280/month.**", "compute", { program: "us-oasdi-wage-tax" }, TAX.result as object),
      user("And on $40,000?"),
      { role: "assistant", content: "Your tax is $2,650." },
    ];
    expect(withoutPausedResults(open).messages).toEqual(open);
    expect(chatTurns(open)).toEqual(chat("How much tax in Georgia?", "**Estimated tax: $280/month.**", "And on $40,000?", "Your tax is $2,650."));
  });

  it("gives the SNAP calls of a turn with it, in each form of a message", () => {
    const args = { program: "us-co-snap", facts: { household_size: 1 } };
    const result = { error: "Do you pay?", kind: "energy_aid_missing", program: "us-co-snap" };
    const [question, answer] = [user("SNAP?"), user("No.")];
    const wanted = [{ role: "user", text: "SNAP?" }, { role: "assistant", text: "Do you pay?", calls: [{ args, result }] }, { role: "user", text: "No." }];
    const call = { state: "result", toolCallId: "a", toolName: "compute", args, result };
    for (const messages of [
      [question, { role: "assistant", content: "Do you pay?", toolInvocations: [call] }, answer],
      [question, { role: "assistant", content: "Do you pay?", parts: [{ type: "tool-invocation", toolInvocation: call }, { type: "text", text: "Do you pay?" }] }, answer],
      [question, { role: "assistant", content: [{ type: "text", text: "Do you pay?" }, { type: "tool-call", toolCallId: "a", toolName: "compute", args }] }, { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "compute", result }] }, answer],
    ]) expect(chatTurns(messages)).toEqual(wanted as never);
  });
});

// The real routes, with the model replaced. Each inner array is one step.
describe("the routes", () => {
  type Part = ai.LanguageModelV1StreamPart;
  const say = (text: string): Part[] => text.split(/(?<= )/).map((textDelta) => ({ type: "text-delta", textDelta }));
  const callTool = (toolName: string, args: object): Part[] => [
    { type: "tool-call", toolCallType: "function", toolCallId: `call-${toolName}`, toolName, args: JSON.stringify(args) },
  ];
  function modelOf(steps: Part[][]) {
    let step = 0;
    return new MockLanguageModelV1({
      doStream: async () => {
        const parts = steps[step++] ?? say("(no more steps)");
        const finishReason = parts.some((p) => p.type === "tool-call") ? ("tool-calls" as const) : ("stop" as const);
        return {
          stream: convertArrayToReadableStream<Part>([...parts, { type: "finish", finishReason, usage: { promptTokens: 1, completionTokens: 1 } }]),
          rawCall: { rawPrompt: null, rawSettings: {} },
        };
      },
      doGenerate: async () => ({
        text: steps[step++].map((p) => (p.type === "text-delta" ? p.textDelta : "")).join(""),
        finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1 }, rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
  }
  const quiet = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn() };
  function route(file: string, model: MockLanguageModelV1) {
    const filename = path.resolve(__dirname, "../app/api", file);
    const modules: Record<string, unknown> = {
      ai, "@/lib/copy": copy, "@/lib/grounding": grounding, "@/lib/paused-answer": pausedAnswers,
      "@/lib/prefetch": prefetch, "@/lib/prompts": prompts, "@/lib/tools": { createTools },
      "@/lib/rate-limit": { enforceRateLimit: () => null }, "@/lib/answering": answeringRoutes,
      "@/lib/model": { FINBOT_MODEL_NAME: "offline-test", REASONING_EFFORT: "low", finbotModel: () => model },
    };
    const exports = {} as { POST: (request: Request) => Promise<Response> };
    runInNewContext(ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, {
      exports, console: quiet, Error, Response, AbortSignal, process: { env: { OPENAI_API_KEY: "offline-test" } },
      require: (name: string) => modules[name],
    }, { filename });
    const raw = (messages: object[]) => exports.POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ messages }) }));
    return Object.assign(async (...texts: string[]) => raw(chat(...texts).map(({ role, text }) => ({ role, content: text }))), { raw });
  }
  /** The visible text of a chat answer, one entry per piece sent. */
  async function pieces(steps: Part[][], ...texts: string[]): Promise<string[]> {
    const body = await (await route("chat/route.ts", modelOf(steps))(...texts)).text();
    expect(body).not.toMatch(/^3:/m);
    return body.split("\n").filter((line) => line.startsWith("0:")).map((line) => JSON.parse(line.slice(2)) as string);
  }
  const answer = async (...args: Parameters<typeof pieces>) => (await pieces(...args)).join("");
  beforeEach(() => {
    vi.mocked(runCompiled).mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("write the reply themselves once a tool refused, whatever the model writes or leaves out", async () => {
    const refused = callTool("compute", { program: "us-ga-snap", facts: { household_size: 3 } });
    expect(await answer([refused, say("Sorry, I can't help with that one.")], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, []], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, say("About $485 a month in SNAP.")], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, []], "How much SNAP would I get in Atlanta?")).toBe(GEORGIA);
  });

  it("put the question as the whole reply, once, then calculate and print what was taken as given", async () => {
    const question = "How much SNAP would I get in Colorado?";
    const madeUp = callTool("compute", { program: "us-co-snap", ...answers("us-co-snap") });
    for (const text of ["Roughly $485/month, if you have no savings.", "How old are you?", ""]) {
      expect(await answer([madeUp, say(text)], question)).toBe(QUESTION);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    const amount = "**Estimated SNAP: $298/month.**";
    for (const reply of ["None, no.", "Just estimate"]) {
      const text = await answer([madeUp, say(amount)], question, QUESTION, reply);
      expect(text).toMatch(/^\*\*Estimated SNAP: \$298\/month\.\*\*\n\nThis takes as given: you live in Colorado, 1 person, .*no earnings, .*savings.*\. If one of these is wrong, tell me\.\n\nRent for a home .*\n\nThis is the amount for a full month\. .*$/);
    }
    // Colorado's "not eligible" isn't shown, whatever the model makes of it.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule))));
    expect(await answer([madeUp, say("You don't qualify: $0.")], question, QUESTION, "None, no.")).toBe(UNDETERMINED["us-co-snap"]);
    vi.mocked(runCompiled).mockImplementation(mockRun());
    // Beside another program's result, before the answer about that.
    const both = [...callTool("lookup_value", { program: "us-oasdi-wage-tax", output: "oasdi_wage_tax" }), ...madeUp];
    expect(await answer([both, say("**Tax: $559.**")], "SNAP in Colorado, and my tax?")).toBe(QUESTION);
  });

  it("ask again where the tools wait for an answer, though the chat holds a result", async () => {
    const amount = callTool("compute", { program: "us-ny-snap", ...answers("us-ny-snap") });
    const post = route("chat/route.ts", modelOf([amount, say("")]));
    const earlier = { role: "assistant", content: "**$571**", toolInvocations: [
      { state: "result", toolCallId: "a", toolName: "compute", args: { program: "us-ny-snap" }, result: { program: "us-ny-snap", outputs: [{ name: "snap_benefit", value: 571 }] } },
    ] };
    const ask = async (send: typeof post, messages: object[]) => (await (await send.raw(messages)).text())
      .split("\n").filter((l) => l.startsWith("0:")).map((l) => JSON.parse(l.slice(2)) as string).join("");
    const before = [
      { role: "user", content: "SNAP in New York City? No savings, nobody 60 or disabled." }, earlier,
      { role: "user", content: "What would we get if we moved to Florida?" }, { role: "assistant", content: pausedReply("us-fl-snap") },
      { role: "user", content: "And here, if I earn $200 more?" },
    ];
    expect(await ask(post, before)).toBe(STATE_QUESTION);
    const next = route("chat/route.ts", modelOf([amount, say("**$498**")]));
    expect(await ask(next, [...before, { role: "assistant", content: STATE_QUESTION }, { role: "user", content: "We live here." }])).toMatch(/^\*\*\$498\*\*\n\nThis takes as given: you live in New York City/);
    // A chat that was open before the question existed.
    const open = route("chat/route.ts", modelOf([amount, say("")]));
    expect(await ask(open, [{ role: "user", content: "SNAP in New York City?" }, earlier, { role: "user", content: "And if I earn $200 more?" }])).toBe(`${SNAP_QUESTION} ${CITY_QUESTION}`);
  });

  it("keep the refusal for the two-person household and consider the single person separately", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun((rule, entity) => (/ssn/.test(rule) && entity === "person:2" ? (passing(rule) === "holds" ? "not_holds" : "holds") : passing(rule))));
    const facts = { ...answers("us-ny-snap").facts, household_size: 2 };
    const full = callTool("compute", { program: "us-ny-snap", facts, members: [{}, {}] });
    const without = callTool("compute", { program: "us-ny-snap", facts: { ...facts, household_size: 1 }, members: [{}] });
    expect(await answer([full, without, say("**$298** for you.")], "SNAP in New York? No savings, nobody is disabled.")).toContain(MEMBER_CANNOT_GET_SNAP);
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  /** The text of an answer, and what the tools returned to the model. */
  async function both(steps: Part[][], question: string) {
    const body = await (await route("chat/route.ts", modelOf(steps))(question)).text();
    const parts = (kind: string) => body.split("\n").filter((line) => line.startsWith(kind)).map((line) => JSON.parse(line.slice(2)));
    return { text: parts("0:").join(""), results: Object.fromEntries(parts("a:").map(({ toolCallId, result }) => [toolCallId, result])) };
  }
  const call = (id: string, toolName: string, args: object): Part[] => [{ type: "tool-call", toolCallType: "function", toolCallId: id, toolName, args: JSON.stringify(args) }];

  it("give the reply for cash assistance beside every question, refusal and result, and never reach the engine for it", async () => {
    for (const [program, output] of [["us-ca-tanf", "calworks_region_1_maximum_aid_payment"], ["us-ny-tanf", "ny_tanf"], ["us-md-tca", "md_tca_maximum_monthly_benefit"]]) {
      const reply = pausedReply(program);
      for (const cash of [call("cash", "compute", { program, facts: {} }), call("cash", "lookup_value", { program, output }), call("cash", "describe_program", { program })]) {
        vi.mocked(runCompiled).mockClear();
        const { text, results } = await both([cash, say("Sorry.")], "How much cash assistance would I get?");
        expect(text).toBe(`${reply}\n\nSorry.`);
        expect(results.cash).toMatchObject({ kind: "program_paused", program, error: reply });
        expect(runCompiled).not.toHaveBeenCalled();
      }
    }
    // SNAP in the same State: its question, then its amount, as without the cash question.
    const cash = call("cash", "compute", { program: "us-ca-tanf", facts: {} });
    const food = call("food", "compute", { program: "us-ca-snap", ...answers("us-ca-snap") });
    expect((await both([[...cash, ...food], say("")], "SNAP and cash assistance in California?")).text).toBe(`${QUESTION}\n\n${pausedReply("us-ca-tanf")}`);
    const told = "SNAP and cash assistance in California? No savings, nobody is disabled.";
    const alone = await both([food, say("**Your SNAP: $298 a month.**")], told);
    const beside = await both([[...cash, ...food], say("**Your SNAP: $298 a month.**")], told);
    expect(beside.text).toBe(`${pausedReply("us-ca-tanf")}\n\n${alone.text}`);
    expect(beside.results.food).toEqual({ ...alone.results.food as object, _ms: expect.any(Number) });
  });

  it("calculate a full month of SNAP with the calls, questions and refusals of any other question when a call names the first month", async () => {
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      expect(request.dataset.inputs.some((i) => /#input\.household_initial_month$/.test(i.name) && i.value.value === true)).toBe(false);
      const response = await mockRun()(slug, request);
      request.queries.forEach((query, i) => {
        for (const key of query.outputs.filter((o) => /(^|#)snap_(benefit|initial_month_issued_allotment)$/.test(o))) {
          response.results[i].outputs[key] = { kind: "scalar", name: key.split("#").pop()!, id: key, dtype: "decimal", value: { kind: "decimal", value: key.endsWith("snap_benefit") ? "298" : "0" } };
        }
      });
      return response;
    });
    const TOLD = "No savings, nobody is disabled.";
    const flag = { household_initial_month: true };
    for (const [program, state] of [["us-ny-snap", "New York City"], ["us-ca-snap", "California"]]) {
      const { facts } = answers(program);
      const question = `I applied for SNAP in ${state} on December 16. ${TOLD}`;
      const calls: number[] = [];
      for (const more of [flag, {}]) {
        vi.mocked(runCompiled).mockClear();
        await both([call("a", "compute", { program, facts: { ...facts, ...more } }), say("Done.")], question);
        calls.push(vi.mocked(runCompiled).mock.calls.length);
      }
      expect(calls[0], program).toBe(calls[1]);
      const { text, results } = await both([call("first", "compute", { program, facts: { ...facts, ...flag } }), say("**$298**.")], question);
      expect(text.startsWith("**$298**.\n\n"), text).toBe(true);
      expect(text.endsWith(`\n\n${fullMonthNotice(program, true)}`), text).toBe(true);
      expect(results.first).toMatchObject({ outputs: expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: 298 })]) });
      expect(results.first).not.toHaveProperty("not_calculated");
      // What is about the first month by its name has no value, and the draft can't make one up.
      const own = await both([call("first", "lookup_value", { program, output: "snap_initial_month_issued_allotment", facts }), say("**$153.**")], question);
      expect(own.text, program).toBe(FIRST_MONTH_SENTENCE);
      expect((await both([call("a", "compute", { program, facts: { ...facts, ...flag } }), say("")], `First-month SNAP in ${state}?`)).results.a).toMatchObject({ kind: "household_facts_missing" });
    }
    // New York: a member who can't get SNAP, and a call that leaves the member out.
    const { facts } = answers("us-ny-snap");
    const everybody = call("everybody", "compute", { program: "us-ny-snap", facts: { ...facts, ...flag, household_size: 2, household_member_ineligible_to_participate_in_snap: true }, members: [{}, {}], extra_outputs: ["snap_maximum_allotment"] });
    const without = call("without", "compute", { program: "us-ny-snap", facts: { ...facts, ...flag }, members: [{}] });
    const question = `First-month SNAP in New York City? ${TOLD}`;
    for (const steps of [[everybody, without], [[...everybody, ...without]]]) {
      const { text, results } = await both([...steps, say("Nothing for you.")], question);
      expect(text).toContain(MEMBER_CANNOT_GET_SNAP);
      expect(text).not.toContain("$298");
      expect(results.everybody).toMatchObject({ kind: "member_cannot_get_snap" });
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("answer about another program, and give the reply beside it", async () => {
    const text = "Your federal tax is a separate matter.";
    const steps = [[...callTool("compute", { program: "us-oasdi-wage-tax" }), ...callTool("lookup_value", { program: "us-ga-snap", output: "snap_benefit" })], say(text)];
    expect(await answer(steps, "My tax, and SNAP in Georgia?")).toBe(GEORGIA);
  });

  it("stream a chat without SNAP piece by piece, and hold one about SNAP until it's clear that nothing was refused", async () => {
    const text = "Your tax is $4,120 this year.";
    expect(await pieces([say(text)], "What's my federal tax on $60,000 in Georgia?")).toEqual(text.split(/(?<= )/));
    expect(await pieces([say(text)], "How much SNAP in New York?")).toEqual([text]);
  });

  it("the compare column gives the paused State's reply only where the last question names it, without asking the model", async () => {
    for (const slug of Object.keys(PAUSED_PROGRAMS).filter(isSnapSlug)) {
      const model = modelOf([say("About $485 a month.")]);
      const doGenerate = vi.spyOn(model, "doGenerate");
      const response = await route("raw/route.ts", model)(`How much SNAP would I get in ${PAUSED_PROGRAMS[slug].state}?`);
      expect(await response.json()).toEqual({ text: pausedReply(slug) });
      expect(doGenerate).not.toHaveBeenCalled();
    }
    for (const texts of [
      ["I moved from Florida to New York. SNAP?"], ["SNAP in Georgia?", GEORGIA, "And my federal tax on $60,000?"], ["What's my federal tax on $60,000 in Georgia?"],
    ]) expect(pausedComparison(chat(...texts)), texts.at(-1)).toBeNull();
    const response = await route("raw/route.ts", modelOf([say("About $4,000.")]))("What's my federal tax on $60,000 in Georgia?");
    expect(await response.json()).toEqual({ text: "About $4,000." });
  });

  it("the compare column leaves a question on cash assistance to the plain model", async () => {
    for (const question of ["How much TANF would I get in Texas?", "How much CalWORKs would I get in California?", "Can I get Medicaid if I get TANF in Texas?", "How do I apply for TANF in Texas?"]) {
      const response = await route("raw/route.ts", modelOf([say("The plain model's words.")]))(question);
      expect(await response.json(), question).toEqual({ text: "The plain model's words." });
    }
    // Where the State's SNAP is paused and asked for, that reply comes, as for SNAP alone.
    expect(pausedComparison(chat("SNAP and TANF in Georgia?"))).toBe(GEORGIA);
  });
});
