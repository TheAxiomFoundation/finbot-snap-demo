import { describe, expect, it } from "vitest";
import { resultLines } from "./beside-refusal";
import { getProgram } from "./catalog";
import { BILL, HELP } from "./copy";
import { yearSentence } from "./last-year";
import { fullMonthNotice } from "./missing-number";
import { answerStream, chatTurns, type ToolOutcome } from "./paused-answer";
import { defaultPeriodFor } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { homeKey, MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { MONTHS_EARNINGS, STANDARD_MEDICAL } from "./snap-needs";
import { NY_SHELTER, readyHistory } from "./snap-questions";
import { creditsLine } from "./withheld-results";

const program = "us-co-snap";
const home = (...ages: number[]) => ({ program, facts: { household_size: ages.length }, members: ages.map((member_age) => ({ facts: { member_age } })) });
const parent = home(70);
const son = home(40);
const compute = (args: object, result: object): ToolOutcome => ({ toolName: "compute", args, result });
const refusal = compute(parent, { program, error: STANDARD_MEDICAL, kind: "member_cannot_get_snap" });
const amount = (args: object, value: number) => compute(args, { outputs: [{ name: "snap_benefit", value }], taken_as_given: { result: `$${value}`, facts: "draft" } });
const lookup = (name: string, value: number, args: object = parent): ToolOutcome => ({ toolName: "lookup_value", args, result: { name, value } });
const show = async (calls: ToolOutcome[], chat: ChatTurn[] = []) => {
  const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const text = { type: "text-delta", textDelta: "You and your son each get $180. EBT: 80 a week. The deduction is $209 a year. Draft." };
  const reader = new ReadableStream<object>({ start(out) {
    out.enqueue(text);
    for (const call of calls) {
      out.enqueue({ type: "tool-result", ...call });
      out.enqueue({ type: "step-finish", finishReason: "tool-calls" });
      out.enqueue(text);
    }
    out.enqueue({ type: "finish" });
    out.close();
  } }).pipeThrough(stream).getReader();
  let words = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) if (part.value.type === "text-delta") words += part.value.textDelta;
  return words;
};

describe("the app writes the entire answer", () => {
  it("keeps a member refusal when a parallel call drops a person, in either order", async () => {
    const family = home(40, 70);
    const barred = compute(family, { program, kind: "member_cannot_get_snap", error: MEMBER_CANNOT_GET_SNAP });
    const alone = amount(son, 180);
    for (const calls of [[barred, alone], [alone, barred]]) {
      expect(await show([...calls, lookup("snap_net_income", 390, son)])).toBe(MEMBER_CANNOT_GET_SNAP);
    }
  });

  it("keeps other households and independent figures, even if prose arrived before a later refusal", async () => {
    const table = lookup("snap_standard_deduction", 209);
    const other = amount(son, 180);
    const expected = [STANDARD_MEDICAL, "Colorado, 1 person, age 40 — SNAP benefit is $180 a month.", "Colorado, 1 person, age 70 — SNAP standard deduction is $209 a month."];
    for (const calls of [[other, table, amount(parent, 60), refusal], [refusal, other, table, table]]) expect(await show(calls)).toBe(expected.join("\n\n"));
    const tax = compute({ ...son, program: "us-oasdi-wage-tax" }, { outputs: [{ name: "oasdi_wage_tax", value: 3360 }] });
    expect(await show([refusal, tax])).toBe(`${STANDARD_MEDICAL}\n\nUnited States, 1 person, age 40 — OASDI wage tax is $3,360 a year.`);
  });

  it("keeps the amount of another month beside a refusal, and none of the same month", async () => {
    const at = (period: string | undefined, one: ToolOutcome) => compute({ ...one.args as object, period }, one.result as object);
    const now = defaultPeriodFor(getProgram(program)!);
    const [held, given] = [{ program, kind: "member_cannot_get_snap", error: NY_SHELTER, withheld_outputs: ["snap_benefit"] }, amount(parent, 298)];
    for (const [one, two] of [["2026-01", "2026-02"], [now, "2026-02"], [undefined, "2026-02"]]) for (const swap of [false, true]) {
      const calls = [at(one, compute(parent, held)), at(two, given)];
      expect(await show(swap ? calls.reverse() : calls), `${one} ${two}`).toBe(`${NY_SHELTER}\n\nColorado, 1 person, age 70 (2026-02) \u2014 SNAP benefit is $298 a month.`);
    }
    // A call without a month is one for the usual month, and a year stands for its month too.
    for (const [one, two] of [["2026-01", "2026-01"], ["2026", "2026-01"], ["2026-01", "2026"], [now, undefined], [undefined, now]]) expect(await show([at(one, compute(parent, held)), at(two, given)]), `${one} ${two}`).toBe(NY_SHELTER);
  });

  it("keeps the tax year, basis and credits line in either call order, without the draft", async () => {
    const tax = compute({ program: "us-fiit" }, {
      calculated_year: 2026, period: "2026", outputs: [{ name: "regular_tax_before_credits", value: 5020 }],
      applied: { facts_applied: { taxable_income: 43900 } },
      extra_outputs_errors: [{ kind: "result_withheld", reason: "credits" }],
    });
    const expected = [
      yearSentence(2026), STANDARD_MEDICAL,
      "United States, size unknown, ages unknown (2026) — Federal income tax before credits is $5,020 a year.",
      "This is for a taxable income of $43,900, filing as single.", creditsLine([tax]),
    ].join("\n\n");
    for (const calls of [[tax, refusal], [refusal, tax]]) {
      expect(await show(calls, [{ role: "user", text: "My federal income tax and SNAP?" }])).toBe(expected);
    }
  });

  it("uses the output's units and preserves distinct household sizes and ages", () => {
    const first = "Colorado, 1 person, age 70 — ";
    const lines = resultLines([
      lookup("snap_non_heating_cooling_utility_expense_count", 2), lookup("snap_initial_month_proration_days", 16), lookup("snap_initial_month_proration_factor", 0.5),
      lookup("snap_asset_limit", 3000), lookup("applicable_suitable_employment_hourly_wage", 5.8), lookup("snap_maximum_allotment_for_household_size", 298),
      lookup("snap_maximum_allotment_for_household_size", 1183, home(40, 40, 6, 10, 12)),
    ], [refusal]);
    expect(lines).toEqual([
      first + "SNAP non heating cooling utility expense count is 2.", first + "SNAP initial month proration days is 16.", first + "SNAP initial month proration factor is 0.5.",
      first + "SNAP asset limit is $3,000.", first + "Applicable suitable employment hourly wage is $5.80 an hour.", first + "SNAP maximum allotment for household size is $298 a month.",
      "Colorado, 5 people, ages 6, 10, 12, 40, 40 — SNAP maximum allotment for household size is $1,183 a month.",
    ]);
  });

  it("asks just one household, even when two calls ask the same question and finish in reverse order", async () => {
    const ask = (args: object, error: string) => compute(args, { kind: "energy_aid_missing", program, error });
    const calls = [ask(parent, HELP.question), ask(home(80), HELP.question), ask(son, BILL.question), compute(home(42), { program, kind: "fact_missing", error: MONTHS_EARNINGS })];
    const text = await show(calls);
    expect(text).toBe(`Colorado, 1 person, age 70 — ${HELP.question}`);
    const chat = chatTurns([{ role: "assistant", content: text, toolInvocations: calls.reverse() }, { role: "user", content: HELP.yes }]);
    expect(readyHistory(chat).answers).toMatchObject([{ home: { members: parent.members }, answer: HELP.yes }]);
    chat[1].text = "Over $20.";
    expect(await show([], chat)).toContain(HELP.question);
  });

  it("says once, after the amounts, that they're for a full month", async () => {
    expect(fullMonthNotice("us-tx-snap")).toBe("This is the amount for a full month. Your first payment can be smaller, or $0. Ask your SNAP office what you get for the month you apply.");
    expect(fullMonthNotice(program, true)).toBe("This is the amount for a full month. Your first payment can be smaller, or $0. Ask your county SNAP office what you get for the month you apply. Axiom can't work out the part for that month yet.");
    const full = (args: object, value: number) => compute(args, { outputs: [{ name: "snap_benefit", value }, { name: "snap_eligible", value: "holds" }], taken_as_given: { result: `$${value}`, facts: "draft", full_month: fullMonthNotice(program) } });
    const line = (age: number, value: number) => `Colorado, 1 person, age ${age} \u2014 SNAP benefit is $${value} a month.\n\nColorado, 1 person, age ${age} \u2014 SNAP eligible is yes.`;
    expect(await show([full(son, 180), full(home(22), 90), refusal])).toBe([STANDARD_MEDICAL, line(40, 180), line(22, 90), fullMonthNotice(program)].join("\n\n"));
    // Not without an amount, and not for the household that was refused.
    const both = compute(parent, { outputs: [{ name: "snap_benefit", value: 60 }, { name: "snap_maximum_allotment", value: 298 }], taken_as_given: { result: "$60", facts: "draft", full_month: fullMonthNotice(program) } });
    expect(await show([both, refusal])).toBe(`${STANDARD_MEDICAL}\n\nColorado, 1 person, age 70 \u2014 SNAP maximum allotment is $298 a month.`);
  });

  it("keeps the warning on the year and the advice on shelter with an amount that stands", async () => {
    const notice = "Colorado SNAP figures use FY2026 standards.";
    const advice = "Ask your county to compare the fixed deduction for homeless households with your actual shelter costs. This calculation counts the fixed one.";
    const result = compute(son, {
      outputs: [{ name: "snap_benefit", value: 270 }],
      applied: { disclosures: [notice] }, taken_as_given: { result: "$270", facts: "draft", full_month: fullMonthNotice(program), sentences: [advice, "And this one?"] },
    });
    expect(await show([result, refusal])).toBe([STANDARD_MEDICAL, "Colorado, 1 person, age 40 — SNAP benefit is $270 a month.", notice, advice, fullMonthNotice(program)].join("\n\n"));
    expect(await show([result, compute(son, refusal.result as object)])).toBe(STANDARD_MEDICAL);
  });

  it("cannot revive an unconfirmed conditional allowance in a parallel lookup", async () => {
    const question = compute(son, { program, kind: "energy_aid_missing", error: BILL.question });
    const earlier = lookup("snap_standard_utility_allowance_state_option", 594, son);
    expect(await show([earlier, question])).toBe(`Colorado, 1 person, age 40 — ${BILL.question}`);
  });

  it("writes a question about an omitted figure beside the unchanged result", async () => {
    const result = { outputs: [{ name: "snap_benefit", value: 298 }], extra_outputs_errors: [{ figure_only: true, error: BILL.question }] };
    expect(await show([compute(son, result)])).toBe(`Colorado, 1 person, age 40 — ${BILL.question}\n\nColorado, 1 person, age 40 — SNAP benefit is $298 a month.`);
  });
});
