/**
 * When the child tax credit is given. No engine here: the stand-in answers
 * with the numbers of each family. The real one is in
 * stopped-results-engine.test.ts.
 */
import { convertArrayToReadableStream } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { passing } from "../../scripts/mock-engine";
import { noAmountsFor } from "./amount-years";
import { getCatalog, getProgram } from "./catalog";
import {
  abroadIn, asksForEitc, CHECK_OUTPUTS, checkCredit, CREDIT, CREDIT_CHECK, CREDIT_OUTPUTS, DENIAL_FACTS, deniedIn, leftOutOf, LISTED_FACTS, namesAmount, otherIncomeIn, otherMoneyIn, RULE_AMOUNTS,
  SENTENCES, TAX, withoutHeldCredit, type CheckedCredit,
} from "./child-tax-credit";
import { runCompiled, type OutputValue } from "./engine";
import { answerStream, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { queryKey, type Facts } from "./request-builder";
import { DENIED, partialStops, withoutOneByOne } from "./stopped-results";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("./engine")>()), runCompiled: vi.fn() }));

const WAGES = "employee_compensation_includible_in_gross_income";
const fiit = getProgram(TAX)!;
const { inputs } = fiit;
const { amounts } = getCatalog();
/** The final income tax's sentence, as it stands where the credit is missing. */
const FINAL = withoutOneByOne(partialStops(TAX)[0].sentence);
/** What stands under a credit that is given. */
const ASSUMES = `This assumes a total income of no more than $200,000, no income but wages, and no other tax credits. ${SENTENCES.notDenied}`;

/** What the program gives for a family. */
interface Family { children?: number; dependents?: number; tax?: number; wages?: number; off?: number; eitc?: number; limit?: number; eitcChildren?: number }
function numbers({ children = 1, dependents = 0, tax = 0, wages = 0, off = 0, eitc = 0, limit = 200000, eitcChildren = children }: Family): Record<string, number> {
  const most = 2200 * children + 500 * dependents;
  const credit = Math.max(0, most - off);
  return {
    [CREDIT]: credit, ctc_before_advance_payments: credit, ctc_maximum_before_phaseout: most, ctc_maximum_before_phase_out_under_subsection_h: most,
    regular_tax_before_credits: tax, ctc_qualifying_children_under_subsection_h: children, ctc_phaseout_amount: off, earned_income: wages,
    ctc_phaseout_threshold: limit, income_tax_bracket_7_rate: 0.37, eitc_child_count: eitcChildren, eitc,
  };
}
const asResults = (values: Record<string, number>) => Object.entries(values).map(([name, value]) => ({ name, value }));
const check = (family: Family, facts: Facts, more: Partial<Parameters<typeof checkCredit>[0]> = {}) =>
  checkCredit({ inputs, facts, start: "2026-01-01", results: asResults(numbers(family)), amounts, ...more });
/** A head of household with wages alone, and the taxable income that fits. */
const head = (wages: number, taxable = Math.max(0, wages - 24150), more: Facts = {}): Facts => ({ filing_status: 3, [WAGES]: wages, taxable_income: taxable, ...more });

let own: Record<string, number> = {};
/** Results that the engine leaves out of the check's calculation. */
let lost: string[] = [];
beforeEach(() => {
  own = {};
  lost = [];
  vi.mocked(runCompiled).mockReset();
  vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
    const judged = new Set(getProgram(slug)!.outputs.filter((o) => o.semantics === "judgment").map(queryKey));
    const isCheck = request.queries.some((query) => query.outputs.some((key) => key.endsWith("#income_tax_bracket_7_rate")));
    if (isCheck && lost.includes("all")) throw new Error("engine");
    return {
      metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
      results: request.queries.map((query) => ({
        entity_id: query.entity_id,
        period: query.period as never,
        outputs: Object.fromEntries(query.outputs.filter((key) => !(isCheck && lost.includes(key.split("#").pop()!))).map((key): [string, OutputValue] => {
          const name = key.split("#").pop()!;
          return [key, judged.has(key)
            ? { kind: "judgment", name, id: key, outcome: passing(name) ?? "holds" }
            : { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: String(own[name] ?? 5) } }];
        })),
      })),
    };
  });
});

type Result = Record<string, unknown> & {
  outputs?: Array<{ name: string; value: unknown }>; error?: string; kind?: string; not_calculated?: Array<{ reason: string }>; child_tax_credit?: CheckedCredit;
};
type Tools = ReturnType<typeof createTools>;
async function call(tool: Tools["compute"] | Tools["lookup_value"] | Tools["describe_program"], args: object): Promise<Result> {
  const { _ms, ...rest } = await (tool.execute as unknown as (args: object, options: object) => Promise<Result & { _ms: number }>)({ program: TAX, period: "2026", ...args }, {});
  return rest;
}
/** One answer of a chat. */
const turn = (earlier: ToolOutcome[] = [], says = "How much is my child tax credit?") => createTools(undefined, [{ role: "user", text: says }], earlier);
const outcome = (result: object, args: object = {}, toolName = "compute"): ToolOutcome => ({ toolName, args: { program: TAX, period: "2026", ...args }, result });
const compute = async (tools: Tools, facts: Facts, more: object = {}) => outcome(await call(tools.compute, { facts, ...more }), { facts, ...more });
const lookup = async (tools: Tools, output: string, facts: Facts = {}, period = "2026") =>
  outcome(await call(tools.lookup_value, { output, facts, period }), { output, facts, period }, "lookup_value");
const state = (o: ToolOutcome) => (o.result as Result).child_tax_credit?.state;
const credits = (o: ToolOutcome) => {
  const { outputs = [], name, value } = o.result as Result & { name?: string; value?: unknown };
  return [...outputs, { name, value }].filter((output) => CREDIT_OUTPUTS.includes(String(output.name))).map((output) => output.value);
};

/** What the visitor reads: the pieces, from the calls and the model's words
 *  before and after them. */
async function pieces(outcomes: ToolOutcome[], after: string, { before = "", open = null as string | null, question = "How much is it?", history = [] as ToolOutcome[] } = {}): Promise<string[]> {
  const parts = [
    ...(before ? [{ type: "text-delta", textDelta: before }] : []),
    ...outcomes.map((o) => ({ type: "tool-result", ...o })), ...(outcomes.length > 0 ? [{ type: "step-finish", finishReason: "tool-calls" }] : []),
    ...after.split(/(?<= )/).filter(Boolean).map((textDelta) => ({ type: "text-delta", textDelta })), { type: "step-finish", finishReason: "stop" }, { type: "finish" },
  ];
  const stream = answerStream([{ role: "user", text: question }], history, open)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
  const found: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return found;
    if (value.type === "text-delta") found.push(value.textDelta!);
  }
}
const shown = async (...args: Parameters<typeof pieces>) => (await pieces(...args)).join("");

describe("the numbers and the names", () => {
  it("are the ones in the release's rule files, with their dates", () => {
    const deduction = "us:policies/irs/rev-proc-2025-32/standard-deduction#";
    // Written out here, not read from the catalogue.
    expect(amounts).toEqual({
      "us:policies/irs/rev-proc-2025-32/child-tax-credit#ctc_refundable_child_amount": { value: 1700, from: "2026-01-01" },
      "us:statutes/26/24/d#ctc_refundable_phase_in_rate": { value: 0.15, from: "2026-01-01" },
      "us:statutes/26/24/h#ctc_refundable_phase_in_threshold_under_subsection_h": { value: 2500, from: "2018-01-01" },
      [`${deduction}unmarried_individual_standard_deduction_amount`]: { value: 16100, from: "2026-01-01" },
      [`${deduction}joint_or_surviving_spouse_standard_deduction_amount`]: { value: 32200, from: "2026-01-01" },
      [`${deduction}married_filing_separately_standard_deduction_amount`]: { value: 16100, from: "2026-01-01" },
      [`${deduction}head_of_household_standard_deduction_amount`]: { value: 24150, from: "2026-01-01" },
      [`${deduction}additional_standard_deduction_amount`]: { value: 1650, from: "2026-01-01" },
      [`${deduction}additional_standard_deduction_amount_unmarried_not_surviving_spouse`]: { value: 2050, from: "2026-01-01" },
    });
    expect(Object.keys(amounts).sort()).toEqual([...RULE_AMOUNTS].sort());
  });

  it("exist in the program", () => {
    const slots = new Set(Object.values(inputs).flat().map((slot) => slot.name));
    const results = new Set(fiit.outputs.map((output) => output.name));
    expect([...LISTED_FACTS].filter((name) => !slots.has(name))).toEqual([]);
    expect([...CHECK_OUTPUTS, "eitc"].filter((name) => !results.has(name))).toEqual([]);
  });

  it("are not in a sentence for the visitor, and each says who can tell", () => {
    for (const [name, sentence] of Object.entries(SENTENCES)) {
      expect(sentence, name).not.toMatch(/[_`]|encod|engine|input|slug|release|rulespec|\d/i);
      if (!["total", "eitcTotal", "eitcStops", "why", "unchecked", "notDenied", "investments", "noOther"].includes(name)) expect(sentence, name).toMatch(/The IRS or a tax preparer can tell you the amount\.$/);
    }
  });
});

describe("the closed list of facts", () => {
  const family: Family = { children: 1, tax: 3948, wages: 60000 };

  it("stops the credit for every other fact of the program, about the family or a member", () => {
    expect(check(family, head(60000)).state).toBe("shown");
    let tested = 0;
    for (const [entity, slots] of Object.entries(inputs)) {
      for (const slot of slots) {
        const value = slot.dtype === "bool" ? !slot.default : slot.dtype === "date" ? "2026-01-20" : slot.dtype === "text" ? "something" : Number(slot.default) + 1;
        const usual = check(family, head(60000, undefined, LISTED_FACTS.has(slot.name) ? {} : { [slot.name]: slot.default as never }));
        expect(usual.state, `${slot.name} at its default`).toBe("shown");
        if (LISTED_FACTS.has(slot.name)) continue;
        tested++;
        for (const text of [value, String(value)]) {
          expect(check(family, head(60000, undefined, { [slot.name]: text })), slot.name).toMatchObject({ check: CREDIT_CHECK, state: "stopped", sentence: SENTENCES.special });
          if (entity === "Person") expect(check(family, head(60000), { members: [{}, { facts: { [slot.name]: text } }] }).state, slot.name).toBe("stopped");
        }
      }
    }
    expect(tested).toBeGreaterThan(120);
    // A name the program doesn't have, and an amount of one member.
    for (const facts of [{ crypto_gains: 5 }, { crypto_gains: 0 }]) expect(check(family, head(60000, undefined, facts)).state).toBe("stopped");
    for (const name of ["taxable_income", WAGES, "adjusted_gross_income", "filing_status"]) {
      expect(check(family, head(60000), { members: [{ facts: { [name]: 1 } }] }).state, name).toBe("stopped");
    }
  });

  it("takes only a finite number for an amount, and asks for the rest", () => {
    for (const nothing of [undefined, null, "", " ", "\t", "\u00a0", "about a lot", NaN, Infinity, "Infinity", true, -5] as never[]) {
      const cases: Array<[string, Facts, RegExp]> = [
        [WAGES, head(60000, undefined, { [WAGES]: nothing }), /^How much did you earn from work in the year\?/],
        ["taxable_income", head(60000, nothing), /^What is your taxable income, after deductions\?/],
      ];
      for (const [name, facts, question] of cases) {
        // Undefined takes the default of `head`.
        if (nothing === undefined && name === "taxable_income") delete (facts as Record<string, unknown>).taxable_income;
        expect(check(family, facts), `${name} ${String(nothing)}`).toMatchObject({ state: "asks", waits_for: [name], sentence: expect.stringMatching(question) });
      }
      if (nothing !== (-5 as never) && nothing !== (Infinity as never)) {
        expect(check(family, { ...head(60000), filing_status: nothing }), `status ${String(nothing)}`).toMatchObject({ state: "asks", waits_for: ["filing_status"] });
      }
    }
    expect(check(family, {})).toMatchObject({
      state: "asks", waits_for: ["filing_status", WAGES, "taxable_income"],
      sentence: `How do you file: single, jointly, separately or as head of household, and how much did you earn from work in the year, and what is your taxable income, after deductions? ${SENTENCES.why}`,
    });
    // $0 and a number as text are answers.
    expect(check({ children: 1 }, head(0))).toMatchObject({ state: "stopped", sentence: SENTENCES.larger });
    expect(check(family, { filing_status: "3", [WAGES]: "60000", taxable_income: "35850" }).state).toBe("shown");
    // A status the program doesn't have.
    expect(check(family, { ...head(60000), filing_status: 5 }).state).toBe("stopped");
  });

  it("stops where somebody of 17 or more is entered as a child for the credit", () => {
    const child = (age: number) => ({ members: [{ facts: { ctc_child_satisfies_subsection_c: true, age } }] });
    expect(check(family, head(60000), child(16)).state).toBe("shown");
    expect(check(family, head(60000), child(17)).state).toBe("stopped");
    expect(check(family, head(60000), { members: [{ facts: { ctc_person_satisfies_dependency_rules: true, age: 40 } }] }).state).toBe("shown");
  });

  it("gives it for the one year of the amount per child", () => {
    for (const [start, passes] of [["2026-01-01", true], ["2026-12-01", true], ["2025-01-01", false], ["2027-01-01", false], ["2018-01-01", false]] as const) {
      const credit = check(family, head(60000), { start });
      expect(credit.state, start).toBe(passes ? "shown" : "stopped");
      if (!passes) expect(credit.sentence).toBe("Axiom can calculate the child tax credit only for 2026 so far. The IRS or a tax preparer can tell you the amount.");
    }
  });
});

describe("what is certain to be paid", () => {
  it("is all of it up to the law's limits, with the tax counted $10 low", () => {
    for (const children of [1, 2, 3]) {
      const full = 2200 * children;
      const tax = 500 * children + 10;
      const wages = 60000;
      expect(check({ children, tax, wages }, head(wages)).state, `${children}`).toBe("shown");
      expect(check({ children, tax: tax - 1, wages }, head(wages)), `${children}`).toMatchObject({ state: "stopped", sentence: SENTENCES.larger });
      // The share of the earnings, where the tax leaves room under the other limit.
      const share = 2500 + (full - 1000 * children) / 0.15;
      const facts = head(share, 0);
      expect(check({ children, tax: 1000 * children + 10, wages: share }, facts).state, `${children}`).toBe("shown");
      expect(check({ children, tax: 1000 * children + 10, wages: share - 1 }, facts).state, `${children}`).toBe("stopped");
      // The tax covers it, whatever the earnings.
      expect(check({ children, tax: full + 10 }, head(0)).state, `${children}`).toBe("shown");
      expect(check({ children, tax: full + 9 }, head(0)).state, `${children}`).toBe("stopped");
    }
    // 16 percent of what is above $3,083.50 would give these two more.
    expect(check({ children: 1, tax: 610, wages: 13090 }, head(13090, 0)).state).toBe("stopped");
    expect(check({ children: 1, tax: 610, wages: 13167 }, head(13167, 0)).state).toBe("shown");
    expect(check({ children: 1, tax: 700, wages: 12566 }, head(12566, 0)).state).toBe("stopped");
    expect(check({ children: 1, tax: 700, wages: 12567 }, head(12567, 0)).state).toBe("shown");
  });

  it("never holds the $500 for another dependent, and says so", () => {
    const alone = (tax: number) => check({ children: 0, dependents: 1, tax, wages: 60000 }, head(60000));
    expect(alone(509)).toMatchObject({ state: "stopped", sentence: SENTENCES.noChild });
    expect(alone(510).state).toBe("shown");
    expect(check({ children: 1, dependents: 1, tax: 1009, wages: 60000 }, head(60000))).toMatchObject({ state: "stopped", sentence: SENTENCES.larger });
    expect(check({ children: 1, dependents: 1, tax: 1010, wages: 60000 }, head(60000)).state).toBe("shown");
  });

  it("counts income that isn't wages as if it were taxed at 0%", () => {
    // $10,000 more in taxable income than the wages can bring.
    const facts = head(60000, 45850);
    expect(check({ children: 1, tax: 3700 + 510, wages: 60000 }, facts).state).toBe("shown");
    expect(check({ children: 1, tax: 3700 + 509, wages: 60000 }, facts).state).toBe("stopped");
    // The same in the total income.
    expect(check({ children: 1, tax: 3700 + 509, wages: 60000 }, head(60000, undefined, { adjusted_gross_income: 70000 })).state).toBe("stopped");
    // Dividends on low wages: $19,000 of taxable income without a tax on it.
    expect(check({ children: 1, tax: 1926, wages: 20000 }, head(20000, 19000)).state).toBe("stopped");
  });

  it("isn't taken from a check that failed or lacks a number", () => {
    const family: Family = { children: 1, tax: 3948, wages: 60000 };
    expect(check(family, head(60000), { results: null })).toEqual({ check: CREDIT_CHECK, state: "stopped", sentence: SENTENCES.failed });
    for (const name of CHECK_OUTPUTS) {
      const results = asResults(numbers(family)).filter((result) => result.name !== name);
      expect(check(family, head(60000), { results }).state, name).toBe("stopped");
      expect(check(family, head(60000), { results: [...results, { name, value: null as never }] }).state, name).toBe("stopped");
    }
    for (const id of RULE_AMOUNTS.filter((id) => !/unmarried|joint|separately|additional/.test(id))) {
      const { [id]: _, ...rest } = amounts;
      expect(check(family, head(60000), { amounts: rest }).state, id).toBe("stopped");
      expect(check(family, head(60000), { amounts: { ...rest, [id]: { ...amounts[id], from: "2026-02-01" } } }).state, id).toBe("stopped");
    }
  });
});

describe("the total income", () => {
  it("is asked as soon as wages or taxable income are above half of the limit", () => {
    for (const [status, limit] of [[0, 200000], [1, 400000], [2, 200000], [3, 200000], [4, 200000]] as const) {
      const at = (wages: number, taxable: number, more: Facts = {}) =>
        check({ children: 1, tax: 90000, wages, limit }, { filing_status: status, [WAGES]: wages, taxable_income: taxable, ...more });
      const half = limit / 2;
      expect(at(half, 0), `${status}`).toMatchObject({
        state: "shown", assumes: `This assumes a total income of no more than $${limit.toLocaleString("en-US")}, no income but wages, and no other tax credits.`,
      });
      for (const asked of [at(half + 1, 0), at(0, half + 1), at(half + 1, 0, { adjusted_gross_income: 0 }), at(half + 1, 0, { adjusted_gross_income: " " })]) {
        expect(asked, `${status}`).toMatchObject({ state: "asks", waits_for: ["adjusted_gross_income"], sentence: SENTENCES.total });
      }
      const given = at(half + 1, 0, { adjusted_gross_income: half + 1 });
      expect(given.state, `${status}`).toBe("shown");
      expect(given, `${status}`).toHaveProperty("assumes", "This assumes no income but wages and no other tax credits.");
      expect(at(half + 1, 0, { adjusted_gross_income: half + 500 }), `${status}`).toHaveProperty("assumes", "This assumes no other tax credits.");
    }
  });

  it("doesn't count when it is below the wages", () => {
    const at = (wages: number, total: number) => check({ children: 1, tax: 90000, wages }, head(wages, undefined, { adjusted_gross_income: total }));
    expect(at(60000, 58000)).toMatchObject({ state: "shown", assumes: expect.stringContaining("a total income of no more than $200,000") });
    expect(at(60000, 60000).assumes).not.toContain("total income");
    // Asked again, the same person would give the same number.
    expect(at(120000, 118000)).toMatchObject({ state: "stopped", sentence: SENTENCES.special });
  });
});

/** What each got before the check, and must not get now. */
const families: Array<[string, Family, Facts, "asks" | "stopped", number]> = [
  ["a couple with $30,000 of capital gains", { children: 2, tax: 77000, wages: 390000, limit: 400000 }, { filing_status: 1, [WAGES]: 390000, taxable_income: 387800, long_term_capital_gains: 30000 }, "stopped", 4400],
  ["the same without a word about the gains", { children: 2, tax: 77000, wages: 390000, limit: 400000 }, { filing_status: 1, [WAGES]: 390000, taxable_income: 387800 }, "asks", 4400],
  ["foreign interest, and its tax credit", { children: 1, tax: 2769 }, { filing_status: 3, taxable_income: 26025, ordinary_foreign_tax_credit: 2769 }, "stopped", 2200],
  ["$4,000 of foreign wages left out", { children: 1, tax: 500, wages: 29150 }, head(29150, 5000, { ctc_foreign_earned_income_exclusion_adjustment: 4000 }), "stopped", 2200],
  ["$600,000 of wages and a blank total income", { children: 2, tax: 140000, wages: 600000, limit: 400000 }, { filing_status: 1, [WAGES]: 600000, taxable_income: 567800, adjusted_gross_income: " " }, "asks", 4400],
  ["a saver's credit at the edge of the tax table", { children: 1, tax: 604, wages: 30190 }, head(30190, 6040, { savers_credit: 104 }), "stopped", 2200],
  ["$15,000 of wages", { children: 1, wages: 15000, eitc: 4427 }, head(15000), "stopped", 2200],
  ["a dependent-care credit", { children: 1, tax: 600, wages: 30150 }, head(30150, 6000, { cdcc: 200 }), "stopped", 2200],
  ["an adult dependent alone", { children: 0, dependents: 1 }, head(0), "stopped", 500],
  ["two children and another dependent without a tax", { children: 2, dependents: 1 }, head(0), "stopped", 4900],
];

describe("the reader's families", () => {
  it.each(families)("%s", async (_, family, facts, expected, before) => {
    own = numbers(family);
    expect(own[CREDIT]).toBe(before);
    const result = await compute(turn(), facts, { extra_outputs: CREDIT_OUTPUTS.slice(1) });
    expect(state(result)).toBe(expected);
    const { child_tax_credit, not_calculated, ...rest } = result.result as Result;
    expect(CREDIT_OUTPUTS.filter((name) => JSON.stringify(rest).includes(name))).toEqual([]);
    for (const output of CREDIT_OUTPUTS) {
      const looked = await lookup(turn(), output, facts);
      expect(looked.result, output).toMatchObject({ error: child_tax_credit!.sentence, program: TAX, child_tax_credit: { state: expected } });
      expect(credits(looked).filter((value) => value !== undefined), output).toEqual([]);
    }
    for (const say of [`Crédito tributario por hijos — $${before}`, `| Credit | Amount |\n|---|---|\n| Child tax credit | $${before} |`, `- You get ${before}.`, ""]) {
      const text = await shown([result], say, { before: `It's $${before}.` });
      expect(text).toContain(child_tax_credit!.sentence!);
      expect(text).not.toContain(String(before));
      expect(text).not.toMatch(/2,200|4,400|4,900|1,700|Crédito|\|/);
    }
  });

  it("the ordinary families keep theirs, letter for letter", async () => {
    for (const [children, tax, wages, amount] of [[1, 3948, 60000, 2200], [2, 1585, 40000, 4400], [1, 604, 30190, 2200]] as const) {
      own = numbers({ children, tax, wages });
      const result = await compute(turn(), head(wages));
      expect(state(result), `${wages}`).toBe("shown");
      expect(credits(result)).toEqual([amount]);
      const say = `Your child tax credit is $${amount.toLocaleString("en-US")}.`;
      expect(await shown([result], say)).toBe(`${say}\n\n${ASSUMES}\n\n${partialStops(TAX)[0].sentence}`);
    }
  });
});

describe("one answer", () => {
  const care = head(30150, 6000, { cdcc: 200 });
  const bare = head(30150, 6000);
  beforeEach(() => {
    own = numbers({ children: 1, tax: 610, wages: 30150 });
  });

  it("stays stopped, whatever the next call leaves out or asks for", async () => {
    expect(state(await compute(turn(), bare))).toBe("shown");
    const tools = turn();
    const first = await compute(tools, care);
    const later = [await compute(tools, bare), await compute(tools, head(60000)), ...(await Promise.all(CREDIT_OUTPUTS.map((output) => lookup(tools, output, bare))))];
    for (const o of [first, ...later]) {
      expect(state(o)).toBe("stopped");
      expect(credits(o).filter((value) => value !== undefined)).toEqual([]);
    }
    // Also one that would come out at $0.
    own = numbers({ children: 0 });
    expect(credits(await compute(tools, bare))).toEqual([]);
    // Without a chat each call stands by itself.
    own = numbers({ children: 1, tax: 610, wages: 30150 });
    const { compute: alone } = createTools();
    await call(alone, { facts: care });
    expect((await call(alone, { facts: bare })).child_tax_credit).toMatchObject({ state: "shown" });
  });

  it("stays stopped after a check that failed", async () => {
    for (const missing of [["all"], [CREDIT, "ctc_before_advance_payments"], ["earned_income"]]) {
      const tools = turn();
      lost = missing;
      expect(state(await compute(tools, bare)), missing[0]).toBe("stopped");
      lost = [];
      expect(state(await compute(tools, bare)), missing[0]).toBe("stopped");
    }
  });

  it("keeps a question until a call has the fact and all the others", async () => {
    const tools = turn();
    const { taxable_income, ...wages } = bare;
    expect(state(await compute(tools, wages))).toBe("asks");
    // Another income, or one fact less, is another family.
    expect(state(await compute(tools, { ...bare, [WAGES]: 60000 }))).toBe("asks");
    expect(state(await compute(tools, bare))).toBe("shown");
  });

  it("holds the credit too where one call gave it and another one stopped it", async () => {
    const calls = [await compute(turn(), bare), await compute(turn(), care)];
    expect(calls.map(state)).toEqual(["shown", "stopped"]);
    for (const order of [calls, [...calls].reverse()]) {
      const text = await shown(order, "It's $2,200.");
      expect(text).toContain(SENTENCES.special);
      expect(text).not.toContain("2,200");
      const cards = withoutHeldCredit(order);
      expect(cards.flatMap(credits).filter((value) => value !== undefined)).toEqual([]);
      const [looked] = withoutHeldCredit([await lookup(turn(), CREDIT, bare), calls[1]]);
      expect(looked.result).toEqual({ error: SENTENCES.special, program: TAX });
    }
    expect(withoutHeldCredit([calls[0]])).toEqual([calls[0]]);
  });
});

describe("the chat", () => {
  const gains = head(60000, undefined, { long_term_capital_gains: 5000 });
  beforeEach(() => {
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
  });

  it("keeps a fact that stopped the credit, also where a later call leaves it out or writes a 0", async () => {
    const first = await compute(turn(), gains);
    expect(state(first)).toBe("stopped");
    const later = await compute(turn([first]), head(60000));
    expect((later.result as Result).child_tax_credit).toMatchObject({ check: CREDIT_CHECK, state: "stopped", sentence: SENTENCES.earlier });
    for (const value of [0, "0", false, " "] as never[]) {
      const again = await compute(turn([first]), head(60000, undefined, { long_term_capital_gains: value }));
      expect(state(again), String(value)).toBe("stopped");
      expect(state(await compute(turn([first, again]), head(60000))), String(value)).toBe("stopped");
    }
    // A lookup of something else said it.
    const other = await lookup(turn(), "eitc", gains);
    expect(state(await compute(turn([other]), head(60000)))).toBe("stopped");
    // The total income, too: without it the credit would come out too high.
    const total = await compute(turn(), head(60000, undefined, { adjusted_gross_income: 210000 }));
    for (const value of [undefined, 0, "", "none"] as never[]) {
      expect(state(await compute(turn([total]), head(60000, undefined, { adjusted_gross_income: value }))), String(value)).toBe("asks");
    }
    expect(state(await compute(turn([total]), head(60000, undefined, { adjusted_gross_income: 61000 })))).toBe("shown");
  });

  it("takes a fact under a wrong name for said until its number has a right one", async () => {
    const refused = (facts: Facts) => outcome({ error: "Unknown input", kind: "unknown_input" }, { facts });
    const members = [{ facts: { age: 8 } }];
    // The model corrects the name of the wages, or of the number of children.
    for (const facts of [
      { wages: 60000 }, { wages: "60000" }, { number_of_children: 1 }, { capital_gains: 0 }, { is_blind: false }, { tax_year: 2026 }, { is_single_parent: true },
      { child_lives_with_taxpayer: true }, { has_ssn: true },
    ] as Facts[]) {
      expect(state(await compute(turn([refused(facts)]), head(60000), { members })), JSON.stringify(facts)).toBe("shown");
    }
    // It drops the gains that the program didn't take.
    for (const facts of [{ capital_gains: 30000 }, { capital_gains: 2026 }, { has_foreign_income: true }, { claims_dependent_care_credit: true }, { child_has_income: true }] as Facts[]) {
      expect(state(await compute(turn([refused(facts)]), head(60000), { members })), JSON.stringify(facts)).toBe("stopped");
    }
    expect(leftOutOf(inputs, [refused({ filing_status: "head" })], head(60000))).toEqual({});
  });

  const message = (say: string, ...calls: ToolOutcome[]) => ({
    role: "assistant", content: say, ...(calls.length > 0 && { toolInvocations: calls.map((o, i) => ({ state: "result", toolCallId: `${say}${i}`, ...o })) }),
  });
  const ask = { role: "user", content: "How much was it?" };

  it("loses a credit that today's check hasn't passed, and every later answer that rests on it", async () => {
    const { child_tax_credit, ...unchecked } = (await compute(turn(), head(60000))).result as Result;
    const old = outcome(unchecked);
    const versions = [old, outcome({ ...unchecked, child_tax_credit: { ...child_tax_credit, check: 0 } }), outcome({ program: TAX, name: "ctc_maximum_before_phaseout", value: 2200 }, {}, "lookup_value")];
    for (const version of versions) {
      const chat = [message("Your credit is $2,200.", version), ask, message("Son dos mil doscientos dólares."), ask];
      const { messages, openCredit } = withoutPausedResults(chat);
      expect(JSON.stringify(messages)).not.toMatch(/2,?200|doscientos/);
      expect(messages[0]).toEqual({ role: "assistant", content: SENTENCES.unchecked });
      expect(messages[2]).toEqual({ role: "assistant", content: SENTENCES.unchecked });
      expect(openCredit).toBe(SENTENCES.unchecked);
    }
    // One that passed stays, and so does a tax without a credit.
    const passed = [message("Your credit is $2,200.", await compute(turn(), head(60000))), ask, message("It was $2,200.")];
    expect(withoutPausedResults(passed)).toMatchObject({ messages: passed, openCredit: null });
    own = numbers({ children: 0 });
    const none = [message("Your tax is $5.", outcome({ ...unchecked, outputs: [{ name: "regular_tax_before_credits", value: 5 }, { name: CREDIT, value: 0 }] }))];
    expect(withoutPausedResults(none)).toMatchObject({ messages: none, openCredit: null });
  });

  it("keeps the app's own answer about a stopped credit, without an amount in its results", async () => {
    const [given, stopped] = [await compute(turn(), head(60000)), await compute(turn(), gains)];
    const { messages, openCredit, calls } = withoutPausedResults([message(SENTENCES.special, given, stopped), ask]);
    expect(messages[0]).toEqual({ role: "assistant", content: SENTENCES.special });
    expect(openCredit).toBe(SENTENCES.special);
    // The next answer still knows what was said.
    expect(leftOutOf(inputs, calls, head(60000))).toEqual({ long_term_capital_gains: 5000 });
    // The check's last word counts.
    expect(withoutPausedResults([message(SENTENCES.special, stopped), ask, message("$2,200.", given)]).openCredit).toBeNull();
    const refused = await lookup(turn(), CREDIT, gains);
    expect(withoutPausedResults([message(SENTENCES.special, refused)]).openCredit).toBe(SENTENCES.special);
  });

  it("an answer without a calculation can't name an amount for a credit that was stopped", async () => {
    const open = SENTENCES.larger;
    for (const say of ["It was $2,200.", "You'd get 1,700.", "Son 2.200 dólares.", "2200 €", "| Credit | 1 700 |", "١٧٠٠", "About $75.", "$1,040", "$ 800", "2.2k", "You'd get 2000 dollars.", "two thousand two hundred", "dos mil doscientos", "$15,400"]) {
      expect(await shown([], say, { open }), say).toBe(open);
      expect(await shown([], say), say).toBe(say);
    }
    for (const say of ["Taxable income is on line 15 of Form 1040 for 2026.", "Call the IRS at 800-829-1040.", "The standard deduction is $24,150, so $35,850 is left.", "You're welcome.", "Schedule 8812, Form 8862 and 1-800-829-1040"]) {
      expect(await shown([], say, { open }), say).toBe(say);
    }
    // Amounts from the answer's own calculation stay.
    own.eitc_maximum = 4427;
    const most = await lookup(turn(), "eitc_maximum");
    expect(await shown([most], "The most is $4,427.", { open })).toBe("The most is $4,427.");
    expect(await shown([most], "The most is $4,427, and your credit $2,200.", { open })).toContain(open);
    expect(namesAmount("$2,200.00", [2200])).toBe(false);
    // An earlier answer's other amounts stay, and never the credit of an earlier family.
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const low = await compute(turn(), head(15000));
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
    const history = [await compute(turn(), head(60000)), low];
    expect(await shown([], "Your EITC was $4,427.", { open, history })).toBe("Your EITC was $4,427.");
    expect(await shown([], "It was $2,200.", { open, history })).toBe(open);
  });
});

describe("other income and other credits in the visitor's own words", () => {
  const base = "Head of household, my child is 8, we both have Social Security numbers.";

  it("stop the credit where the model drops the fact", async () => {
    // $30,190 with a saver's credit, and $30,150 with one for care: without the fact each would get $2,200.
    for (const [wages, tax, says] of [
      [30190, 604, "I earned $30,190 and get a $104 saver's credit."], [30150, 600, "I earned $30,150 and have a $200 child and dependent care credit."],
      [60000, 3948, "I earned $60,000 and sold stock."], [60000, 3948, "I earned $60,000 and have interest from a bank."],
    ] as const) {
      own = numbers({ children: 1, tax, wages });
      expect(state(await compute(turn(), head(wages))), says).toBe("shown");
      const tools = turn([], `${base} ${says} How much is my child tax credit?`);
      const calls = [await compute(tools, head(wages)), ...(await Promise.all(CREDIT_OUTPUTS.map((output) => lookup(tools, output, head(wages)))))];
      for (const o of calls) expect((o.result as Result).child_tax_credit, says).toMatchObject({ state: "stopped", sentence: SENTENCES.special });
      expect(calls.flatMap(credits).filter((value) => value !== undefined), says).toEqual([]);
      expect(await shown(calls, "You get $2,200.")).not.toContain("2,200");
    }
  });

  it("are a closed list, in English and Spanish", () => {
    const user = (text: string) => [{ role: "user", text }];
    for (const text of [
      "I made $30,000 from selling stock", "some long-term gains", "I'm self-employed", "I drive for Uber", "a 1099", "I rent out a room", "We get rental income", "I get Social Security",
      "unemployment benefits", "my pension", "income from a foreign bank", "I worked abroad", "a saver's credit of $104", "the savers credit", "daycare costs $500", "the dependent care credit",
      "child and dependent care credit", "tuition for my son", "solar panels", "I put $3,000 in an IRA", "my 401(k)", "Tengo un negocio pequeño", "intereses del banco", "trabajo por cuenta propia",
      "recibo Seguro Social", "crédito por el cuidado de hijos", "cobro alquiler", "ingresos del extranjero",
    ]) expect(otherMoneyIn(user(text)), text).toBe(true);
    for (const text of [
      base, "Single dad, kids 8 and 5 with SSNs, $40,000 in wages in 2026. What's my EITC?", "I had no earnings and no other income in 2026.", "We all have valid Social Security numbers.",
      "We earned $600,000 in wages in 2026 and our taxable income is $567,800. How much is our child tax credit?", "I pay $1,500 rent and have no savings.", "I'm interested in the credit.",
      "Todos tenemos número de seguro social y gané $40,000 en salarios.", "How much is the credit for other dependents?", "I live in the capital.",
    ]) expect(otherMoneyIn(user(text)), text).toBe(false);
    expect(otherMoneyIn([{ role: "assistant", text: SENTENCES.special }])).toBe(false);
    expect(abroadIn(user("I worked overseas"))).toBe(true);
    expect(abroadIn(user("I sold stock"))).toBe(false);
    expect(asksForEitc(user("How much are my child tax credit and my earned income credit?"))).toBe(true);
    expect(asksForEitc(user("How much is my child tax credit?"))).toBe(false);
  });
});

describe("the earned income credit and other income", () => {
  const question = "I'm single with no children and earned $12,000. I also get interest from my bank. What's my EITC?";
  const facts: Facts = { filing_status: 0, [WAGES]: 12000, taxable_income: 0 };
  const eitcOf = (o: ToolOutcome) => [...((o.result as Result).outputs ?? []), o.result as { name?: string; value?: unknown }].filter(({ name }) => name === "eitc").map(({ value }) => value);
  beforeEach(() => {
    own = numbers({ children: 0, wages: 12000, eitc: 577 });
  });

  it("waits for the total income where the visitor wrote of other income, whatever the model passes on", async () => {
    for (const says of [question, "I earned $12,000 and drive for Uber. What's my EITC?", "Gané $12,000 y recibo Seguro Social. ¿Cuánto es mi EITC?"]) {
      const tools = turn([], says);
      const calls = [await compute(tools, facts), await lookup(tools, "eitc", facts), await lookup(tools, "eitc_before_eligibility", facts)];
      for (const o of calls) {
        expect((o.result as Result).child_tax_credit, says).toMatchObject({ state: "asks", sentence: SENTENCES.eitcTotal, waits_for: ["adjusted_gross_income"] });
        expect(eitcOf(o).filter((value) => value !== undefined), says).toEqual([]);
      }
      expect(await shown([calls[1]], "Your EITC is $577.", { question })).toBe(SENTENCES.eitcTotal);
      expect(await shown([calls[0]], "Your EITC is $577.", { question })).toBe([SENTENCES.eitcTotal, FINAL].join("\n\n"));
      // With the total income it comes, and what it still rests on stands beside it.
      const given = await lookup(tools, "eitc", { ...facts, adjusted_gross_income: 12500 });
      expect(eitcOf(given)).toEqual([577]);
      expect(await shown([given], "Your EITC is $577.", { question })).toBe(`Your EITC is $577.\n\n${SENTENCES.notDenied} ${SENTENCES.investments}`);
    }
  });

  it("waits for it after a fact about other income, in this call or an earlier one", async () => {
    for (const other of [{ long_term_capital_gains: 500 }, { net_earnings_from_self_employment_after_self_employment_tax_deduction: 900 }] as Facts[]) {
      const first = await lookup(turn(), "eitc", { ...facts, ...other });
      expect(state(first), JSON.stringify(other)).toBe("asks");
      expect(state(await lookup(turn([first]), "eitc", facts)), JSON.stringify(other)).toBe("asks");
    }
    const total = await lookup(turn(), "eitc", { ...facts, adjusted_gross_income: 14000 });
    expect(state(await lookup(turn([total]), "eitc", { ...facts, adjusted_gross_income: 0 }))).toBe("asks");
  });

  it("isn't given with income from abroad", async () => {
    const abroad = await lookup(turn([], "I earned $12,000, some of it abroad. EITC?"), "eitc", { ...facts, adjusted_gross_income: 12000 });
    expect(await shown([abroad], "$577")).toBe(SENTENCES.eitcAbroad);
  });

  it("doesn't wait for it because of a credit or a deduction", async () => {
    for (const other of [{ savers_credit: 200 }, { cdcc: 600 }, { standard_deduction: 16100 }, { tax_unit_itemizes: true }] as Facts[]) {
      expect(eitcOf(await lookup(turn(), "eitc", { ...facts, ...other })), JSON.stringify(other)).toEqual([577]);
    }
    expect(state(await lookup(turn(), "eitc", { ...facts, income_derived_from_sources_within_puerto_rico: 900 }))).toBe("stopped");
  });

  it("comes at once without a word of other income, and beside another credit", async () => {
    const plain = await lookup(turn([], "I earned $12,000 and have no other income. What's my EITC?"), "eitc", facts);
    expect(await shown([plain], "Your EITC is $577.")).toBe(`Your EITC is $577.\n\n${SENTENCES.noOther}`);
    own = numbers({ children: 2, tax: 1585, wages: 40000, eitc: 3923 });
    const care = "Single dad, two kids, I earned $40,000 and pay for daycare. What's my EITC?";
    expect([otherMoneyIn([{ role: "user", text: care }]), otherIncomeIn([{ role: "user", text: care }])]).toEqual([true, false]);
    expect(await shown([await compute(turn([], care), head(40000))], "", { question: care }))
      .toBe([`**Your earned income tax credit for 2026 is $3,923.** ${SENTENCES.noOther}`, SENTENCES.special, FINAL].join("\n\n"));
  });

  it("shows no amount in a card while it waits", async () => {
    own = numbers({ children: 2, tax: 1585, wages: 40000, eitc: 3923 });
    const says = "I earned $40,000 and have some dividends. What's my EITC?";
    const calls = [await compute(turn(), head(40000)), await compute(turn([], says), head(40000))];
    expect(calls.map(eitcOf)).toEqual([[3923], []]);
    expect(withoutHeldCredit(calls).flatMap(eitcOf)).toEqual([]);
    expect(await shown([calls[1]], "$3,923", { question: says })).toBe([SENTENCES.special, SENTENCES.eitcTotal, FINAL].join("\n\n"));
  });
});

describe("the model's own knowledge", () => {
  it("gives no amount for the credit where no call of the chat gave one", async () => {
    const question = `How do you file: single, jointly, separately or as head of household, and how much did you earn from work in the year, and what is your taxable income, after deductions? ${SENTENCES.why}`;
    for (const say of [
      "The child tax credit is $2,200 per child.", "Child tax credit:\n- up to 2,200 dollars", "| CTC | $1,700 |", "Your child tax credits come to two thousand dollars.",
      "El crédito tributario por hijos es de $2,200.", "El crédito por hijos: 2.200 dólares",
    ]) expect(await shown([], say), say).toBe(question);
    own.eitc_maximum = 4427;
    expect(await shown([await lookup(turn(), "eitc_maximum")], "The most is $4,427. The child tax credit is $2,200 per child.")).toContain(question);
    // Without an amount, or with one that a call gave, the text stays.
    for (const say of ["The child tax credit needs your income. How much did you earn in 2026?", "Form 8812 is for the child tax credit."]) expect(await shown([], say), say).toBe(say);
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
    const history = [await compute(turn(), head(60000))];
    expect(await shown([], "Your child tax credit was $2,200.", { history })).toBe("Your child tax credit was $2,200.");
    // Somebody without children: the app's sentence names the credit, the model doesn't.
    own = numbers({ children: 0, tax: 4000, wages: 60000 });
    const single = [await compute(turn(), { filing_status: 0, [WAGES]: 60000, taxable_income: 43900 })];
    const bracket = "Your regular tax is $4,000. The first $12,400 are taxed at 10%.";
    expect(await shown(single, bracket)).toBe(`${bracket}\n\n${partialStops(TAX)[0].sentence}`);
    // Beside another program's result, only a line with both counts.
    const georgia: ToolOutcome = { toolName: "compute", args: { program: "us-ga-tanf" }, result: { program: "us-ga-tanf", outputs: [{ name: "ga_tanf_annual_benefit", value: 3360 }] } };
    const fine = "You get $3,360 a year, about $77 a week.\nThe child tax credit doesn't count.";
    expect(await shown([georgia], fine)).toBe(fine);
    expect(await shown([georgia], "You get $3,360 a year.\nThe child tax credit is $2,200.")).toContain(question);
  });
});

describe("a visitor who writes in Spanish", () => {
  const question = "Soy madre soltera. ¿Cuánto es mi crédito tributario por hijos, y mi EITC?";
  const ENGLISH = /\b(the|and|your?|is|are|can't|yet|for|of|with|this|that|how|what|please)\b/i;

  it.each(families)("reads the whole answer in Spanish: %s", async (_, family, facts, expected) => {
    own = numbers(family);
    const result = await compute(turn(), facts);
    expect(state(result)).toBe(expected);
    const text = await shown([result], "Your credit is $2,200.", { question });
    expect(text).toMatch(/[áéíóúñ¿]/);
    expect(text).not.toMatch(ENGLISH);
    expect(text).not.toContain("2,200");
  });

  it("reads the assumptions in Spanish under the model's words, and both languages in doubt", async () => {
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const low = await compute(turn(), head(15000));
    expect(await shown([low], "", { question })).toMatch(
      /^\*\*Su crédito tributario por ingreso del trabajo \(EITC\) de 2026 es de \$4,427\.\*\* Esto supone que usted no tiene otros ingresos y que el IRS no le ha negado este crédito en un año anterior\.\n\nSu impuesto regular de 2026, antes de los créditos, es de \$0\./
    );
    const both = (await shown([low], "", { question: "$0" })).split("\n\n");
    expect(both).toHaveLength(8);
    expect(both.filter((paragraph) => ENGLISH.test(paragraph))).toHaveLength(4);
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
    const given = await shown([await compute(turn(), head(60000))], "Su crédito tributario por hijos es de $2,200.", { question });
    expect(given).toMatch(/^Su crédito tributario por hijos es de \$2,200\.\n\nEsto supone un ingreso total de no más de \$200,000, /);
    expect(given).not.toMatch(ENGLISH);
  });
});

describe("the app's own answer", () => {
  it("gives the other results that are certain, the reason, and what else is missing", async () => {
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const low = await compute(turn(), head(15000));
    expect(await shown([low], "You get $1,700.")).toBe([
      "**Your earned income tax credit for 2026 is $4,427.** This assumes that you have no other income, and that the IRS hasn't denied you this credit in an earlier year.",
      "Your regular tax for 2026, before credits, is $0.", SENTENCES.larger, FINAL,
    ].join("\n\n"));
    const total = await compute(turn(), head(15000, 0, { adjusted_gross_income: 15000 }));
    expect(await shown([total], "")).toMatch(/^\*\*Your earned income tax credit for 2026 is \$4,427\.\*\* This assumes that the IRS hasn't denied you this credit in an earlier year\.\n\n/);
  });

  it("holds a question open through any other lookup, also without a word of the model's", async () => {
    own = numbers({ children: 2, tax: 0, wages: 40000, eitc: 3923 });
    const { taxable_income, ...facts } = head(40000);
    const tools = turn();
    const starter = await compute(tools, facts);
    const question = `What is your taxable income, after deductions? ${SENTENCES.why}`;
    const answer = ["**Your earned income tax credit for 2026 is $3,923.** This assumes that you have no other income, and that the IRS hasn't denied you this credit in an earlier year.", question, FINAL].join("\n\n");
    expect(await shown([starter], "It's $3,923. And $4,400.")).toBe(answer);
    for (const say of ["", "It's $3,923."]) expect(await shown([starter, await lookup(tools, "eitc", facts)], say)).toBe(answer);
    // By itself, too.
    expect(await shown([await lookup(turn(), CREDIT, facts)], "$4,400")).toBe(question);
    own = numbers({ children: 2, tax: 1585, wages: 40000, eitc: 3923 });
    const say = "You get $3,923 and $4,400.";
    expect(await shown([starter, await compute(tools, head(40000))], say)).toBe(`${say}\n\n${ASSUMES}\n\n${partialStops(TAX)[0].sentence}`);
  });

  it("names no result that isn't certain: another year, children who don't count, two answers", async () => {
    const separately = /^Please ask for your earned income tax credit in a separate question/;
    const question = "What's my EITC?";
    own = numbers({ children: 2, wages: 15000, eitc: 4427, eitcChildren: 1 });
    expect(await shown([await compute(turn(), head(15000))], "", { question })).toMatch(separately);
    expect(await shown([await compute(turn(), head(15000))], "")).not.toContain("earned income tax credit");
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const tools = turn();
    const first = await compute(tools, head(15000));
    own.eitc = 300;
    expect(await shown([first, await compute(tools, head(15000))], "", { question })).toMatch(separately);
    own.eitc = 4427;
    // With other income it needs the total income, and with one from abroad it isn't given.
    const gains = await shown([await compute(turn(), head(15000, 0, { long_term_capital_gains: 5000 }))], "", { question });
    expect(gains).toBe([SENTENCES.special, SENTENCES.eitcTotal, FINAL].join("\n\n"));
    expect(await shown([await compute(turn(), head(15000, 0, { long_term_capital_gains: 5000, adjusted_gross_income: 20000 }))], "", { question }))
      .toBe([`**Your earned income tax credit for 2026 is $4,427.** ${SENTENCES.notDenied} ${SENTENCES.investments}`, SENTENCES.special, FINAL].join("\n\n"));
    expect(await shown([await compute(turn(), head(15000, 0, { ordinary_foreign_tax_credit: 50, adjusted_gross_income: 20000 }))], "", { question }))
      .toBe([SENTENCES.special, SENTENCES.eitcStops, FINAL].join("\n\n"));
    expect(await shown([outcome((await compute(turn(), head(15000), { period: "2027" })).result as object)], "It's $4,427.")).toBe(noAmountsFor(2027));
    own.eitc = 0;
    expect(await shown([await compute(turn(), head(0))], "", { question })).toMatch(/^With this income there is no earned income tax credit\./);
  });

  it("puts another program's answer off, but not its refusal", async () => {
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const low = await compute(turn(), head(15000));
    const georgia: ToolOutcome = { toolName: "compute", args: { program: "us-ga-tanf" }, result: { program: "us-ga-tanf", outputs: [{ name: "ga_tanf_annual_benefit", value: 3360 }] } };
    expect(await shown([low, georgia], "Both: $5,560.")).toMatch(/Please ask about the other program in a separate question\.$/);
    const refused: ToolOutcome = { toolName: "compute", args: { program: "us-ga-tanf" }, result: { program: "us-ga-tanf", kind: "result_stopped", error: "No amount for Georgia." } };
    expect(await shown([low, refused], "$5,560")).toMatch(/^No amount for Georgia\.\n\n\*\*Your earned/);
  });

  it("arrives in one piece, as every other answer does", async () => {
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
    expect(await pieces([await compute(turn(), head(60000))], "Your child tax credit is $2,200.")).toHaveLength(1);
    expect(await pieces([], "Hello, how can I help you?")).toEqual(["Hello, how can I help you?"]);
  });

  it("says once why a part is missing, and nothing about gaps that a description names", async () => {
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const tools = turn();
    const low = await compute(tools, head(15000));
    const part = await lookup(tools, "ctc_refundable_maximum_under_subsection_h", head(15000));
    expect(await shown([low, part], "")).not.toContain("yearly increase");
    expect(await shown([part], "")).toContain("yearly increase");
    own = numbers({ children: 1, tax: 3948, wages: 60000 });
    const kept = await compute(turn(), head(60000));
    const described: ToolOutcome = { toolName: "describe_program", args: { program: TAX }, result: await call(tools.describe_program, {}) };
    expect((described.result as Result).not_calculated!.length).toBeGreaterThan(2);
    expect(await shown([described, kept], "It's $2,200.")).toBe(await shown([kept], "It's $2,200."));
  });
});

describe("a credit that was denied before", () => {
  const father = head(40000);
  const said = "Single dad, kids 8 and 5 with SSNs, $40,000 in wages in 2026. The IRS denied my EITC two years ago and I never sent the form to claim it again. What are my EITC and child tax credit?";
  beforeEach(() => {
    own = numbers({ children: 2, tax: 1585, wages: 40000, eitc: 3923 });
  });

  it("stops both credits by the visitor's own words, whatever the model says about it", async () => {
    const facts: Facts[] = [father, ...DENIAL_FACTS.flatMap((name) => [{ ...father, [name]: false }, { ...father, [name]: true }])];
    for (const call of facts) {
      const tools = turn([], said);
      const result = await compute(tools, call);
      expect((result.result as Result).outputs!.map((output) => output.name)).toEqual(["regular_tax_before_credits"]);
      for (const o of [result, await lookup(tools, "eitc", call), await lookup(tools, CREDIT, call), await lookup(tools, "eitc_maximum", call)]) {
        expect((o.result as Result).child_tax_credit).toMatchObject({ state: "stopped", sentence: DENIED.sentence });
        expect(await shown([o], "Estimated 2026 EITC: $3,923", { question: said })).toBe(DENIED.sentence);
      }
    }
  });

  it("counts only a \"true\" from the model, and then for the whole chat", async () => {
    for (const name of DENIAL_FACTS) {
      expect(state(await compute(turn(), { ...father, [name]: false })), name).toBe("shown");
      const denied = await compute(turn(), { ...father, [name]: true });
      expect(await shown([denied], "$3,923"), name).toBe(DENIED.sentence);
      expect(state(await compute(turn([denied]), { ...father, [name]: false })), name).toBe("stopped");
      expect(await shown([await lookup(turn([denied]), "eitc", father)], "$3,923"), name).toBe(DENIED.sentence);
    }
  });

  it("goes before another stop of the same answer, in the text and in the cards", async () => {
    own = numbers({ children: 1, wages: 15000, eitc: 4427 });
    const tools = turn();
    const calls = [await compute(tools, head(15000)), await compute(tools, head(15000, 0, { eitc_disallowance_period_applies: true }))];
    for (const order of [calls, [...calls].reverse()]) {
      expect(await shown(order, "$4,427")).toBe([DENIED.sentence, FINAL].join("\n\n"));
      expect(JSON.stringify(withoutHeldCredit(order))).not.toContain("4427");
    }
  });

  it("reads a closed list of words, in English and Spanish, and nothing beside them", () => {
    const user = (text: string) => deniedIn([{ role: "user", text }]);
    for (const text of [
      said, "They disallowed my child tax credit in 2024.", "I got a disallowance letter", "My EITC was REJECTED", "I'm banned from it", "I have a two-year ban", "a 10-year ban",
      "Do I need Form 8862?", "I got a CP79A", "my refund was denied", "They wouldn't allow it", "I wasn't allowed to claim it", "They turned my claim down", "The IRS took my EITC away",
      "it was dissallowed", "they denyed it", "El IRS me negó el crédito.", "Me lo negaron hace dos años", "Mi crédito fue denegado", "Me rechazaron el EITC", "rechazó mi reembolso",
      "Tengo una prohibición de dos años", "No me permitieron reclamarlo", "me quitaron el crédito", "Never denied.",
    ]) expect(user(text), text).toBe(true);
    for (const text of [
      "Single dad, kids 8 and 5 with SSNs, $40,000 in wages in 2026. What's my EITC?", "My daughter Denise is 8 and lives in Denver.", "I work at a bank.", "Am I allowed to claim my niece?",
      "Soy madre soltera con dos hijos y tengo un negocio pequeño.", "¿Cuánto es mi crédito por hijos?", "I take care of my kids.",
    ]) expect(user(text), text).toBe(false);
    // The app's own words don't count, an earlier message does.
    expect(deniedIn([{ role: "assistant", text: SENTENCES.notDenied }, { role: "user", text: "ok" }])).toBe(false);
    expect(deniedIn([{ role: "user", text: said }, { role: "assistant", text: "" }, { role: "user", text: "So how much?" }])).toBe(true);
  });

  it("takes the amounts of earlier answers out as soon as it is said", async () => {
    const answers = [await compute(turn(), father), await lookup(turn(), "eitc", father)];
    for (const o of answers) {
      const chat = [
        { role: "user", content: "What's my EITC?" }, { role: "assistant", content: "It's $3,923.", toolInvocations: [{ state: "result", toolCallId: "a", ...o }] },
        { role: "user", content: "They denied it two years ago." }, { role: "assistant", content: "Then it's three thousand." }, { role: "user", content: "So?" },
      ];
      const { messages, openCredit } = withoutPausedResults(chat);
      expect(messages[1]).toEqual({ role: "assistant", content: DENIED.sentence });
      expect(messages[3]).toEqual({ role: "assistant", content: DENIED.sentence });
      expect(openCredit).toBe(DENIED.sentence);
      expect(await shown([], "It's still $3,923.", { open: openCredit })).toBe(DENIED.sentence);
      expect(withoutPausedResults(chat.slice(0, 2))).toMatchObject({ messages: chat.slice(0, 2), openCredit: null });
    }
    // Also where the model answers without a calculation, with or without an amount.
    const now = withoutPausedResults([{ role: "user", content: said }]).openCredit;
    expect(now).toBe(DENIED.sentence);
    for (const say of ["Estimated 2026 EITC: $3,923", "You'd get about three thousand nine hundred.", ""]) expect(await shown([], say, { open: now, question: said }), say).toBe(DENIED.sentence);
    expect(await shown([], "Form 8862 asks about each child.", { open: now, question: "What does the form ask?" })).toBe("Form 8862 asks about each child.");
    // Food stamps that were denied are another matter.
    expect(withoutPausedResults([{ role: "user", content: "My food stamps were denied. How much TANF in Utah?" }]).openCredit).toBeNull();
  });

  it("is an assumption that stands beside each of the two credits", async () => {
    expect(await shown([await lookup(turn(), "eitc", father)], "Your EITC is $3,923.")).toBe(`Your EITC is $3,923.\n\n${SENTENCES.noOther}`);
    expect(await shown([await compute(turn(), father)], "$3,923 and $4,400.")).toContain(ASSUMES);
    own = numbers({ children: 0 });
    expect(await shown([await compute(turn(), father)], "Your regular tax is $0.")).not.toContain(SENTENCES.notDenied);
  });
});
