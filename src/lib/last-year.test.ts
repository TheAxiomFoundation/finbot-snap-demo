/** What the income taxes give after the last year of their rules: that year's
 *  amounts, and one sentence of the app above them. The words of the visitor don't
 *  matter, and no other program changes. */
import { convertArrayToReadableStream } from "ai/test";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { holdsOn, lastDay, periodFor, yearSentence } from "./last-year";
import { answerStream, type ToolOutcome } from "./paused-answer";
import { buildSystemPrompt } from "./prompts";
import { defaultPeriodFor, type Facts } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { createTools } from "./tools";
import { CREDITS_ANSWER, CREDITS_REPLY, REASONS } from "./withheld-results";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");

const TODAY = new Date("2026-12-26T12:00:00Z");
/** The last moment of 2026 and the first of 2027, in UTC. */
const [BEFORE, AFTER] = [new Date("2026-12-31T23:59:59.999Z"), new Date("2027-01-01T00:00:00Z")];
afterEach(() => {
  vi.setSystemTime(TODAY);
});

const SENTENCE = "The income tax amounts here are for 2026. Axiom doesn't have the amounts for later years yet.";
const YEAR = { calculated_year: 2026, year_hint: "Call every income tax amount here 2026. Don't call it the amount of a later year." };
const says = (...texts: string[]): ChatTurn[] => texts.map((text) => ({ role: "user", text }));

type Result = Record<string, unknown> & { error?: string; kind?: string; period?: string; value?: unknown; outputs?: Array<{ name: string; value: unknown }>; applied?: { period: string } };
type Tax = [string, string, Facts];
/** Each income tax: its headline, and the facts of somebody with $60,000. */
const TAXES: Tax[] = [
  ["us-fiit", "regular_tax_before_credits", { filing_status: 0, taxable_income: 60000 }],
  ["us-ny-income-tax", "ny_pit_pilot_main_income_tax", { ny_pit_pilot_state_taxable_income: 60000 }],
];
async function run(toolName: "compute" | "lookup_value", args: object, chat?: ChatTurn[], tools = createTools(undefined, chat)): Promise<Result> {
  const { _ms, ...result } = await (tools[toolName].execute as unknown as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
  return result;
}
/** The tax from a calculation and from a look-up. */
async function both([program, output, facts]: Tax, period?: string, chat?: ChatTurn[]) {
  const computed = await run("compute", { program, period, facts }, chat);
  const looked = await run("lookup_value", { program, period, output, facts }, chat);
  return { computed, looked, amounts: [computed.outputs?.find(({ name }) => name === output)?.value, looked.value] };
}

describe("the release's own data", () => {
  // Another release can move a day or add a program. One that isn't an income tax needs another sentence.
  it("names the programs whose rules end, and the day", () => {
    const ends = getCatalog().programs.flatMap((program) => (lastDay(program) ? [[program.slug, lastDay(program)]] : []));
    expect(Object.fromEntries(ends)).toEqual({ "us-fiit": "2026-12-31", "us-ny-income-tax": "2026-12-31" });
  });

  it("says which single results hold later all the same", () => {
    const holding = (slug: string, day: string) => getProgram(slug)!.outputs.filter((output) => holdsOn(getProgram(slug)!, output, day)).map(({ name }) => name).sort();
    for (const day of ["2027-01-01", "2029-01-01"]) {
      expect(holding("us-fiit", day)).toEqual(["senior_deduction", "senior_deduction_eligible"]);
      expect(holding("us-ny-income-tax", day)).toEqual([]);
    }
    const fiit = getProgram("us-fiit")!, output = fiit.outputs.find(({ name }) => name === "income_tax_bracket_1_threshold")!;
    const versions = [{ effective_from: "2026-01-01", effective_to: "2026-12-31" }, { effective_from: "2027-01-01", effective_to: "2027-12-31" }];
    expect(["2026-12-31", "2027-01-01", "2027-12-31", "2028-01-01"].map((day) => holdsOn(fiit, { ...output, versions }, day))).toEqual([true, true, true, false]);
  });
});

describe("the period for a call", () => {
  const fiit = getProgram("us-fiit")!;
  const at = (period: string | undefined, now: Date) => periodFor(fiit, period, undefined, now);

  it("turns with midnight in UTC, whatever the server's own clock shows", () => {
    for (const program of getCatalog().programs) {
      const annual = /^\d{4}$/.test(program.period);
      expect(defaultPeriodFor(program, BEFORE), program.slug).toBe(annual ? "2026" : "2026-12");
      expect(defaultPeriodFor(program, AFTER), program.slug).toBe(lastDay(program) ? "2026-12" : annual ? "2027" : "2027-01");
    }
    expect(at(undefined, BEFORE)).toEqual({});
    expect(at(undefined, AFTER)).toEqual({ year: YEAR });
    const local = () => { throw new Error("the server's own clock"); };
    const utc = Object.assign(new Date(AFTER), { getFullYear: local, getMonth: local, getDate: local });
    expect(defaultPeriodFor(fiit, utc)).toBe("2026-12");
    expect(at("2026", utc)).toEqual({ period: "2026", year: YEAR });
  });

  it("is in the last year for every later one, and says so from January 1 on", () => {
    for (const [period, last] of [["2027", "2026"], ["2027-01", "2026-12"], ["2027-06", "2026-12"], ["2029", "2026"]]) {
      for (const now of [BEFORE, AFTER]) expect(at(period, now), period).toEqual({ period: last, year: YEAR });
    }
    for (const period of ["2026", "2026-03", "2026-12"]) {
      expect(at(period, BEFORE)).toEqual({ period });
      expect(at(period, AFTER)).toEqual({ period, year: YEAR });
    }
    // An earlier year stays what it was.
    for (const period of ["2025", "2025-12"]) for (const now of [BEFORE, AFTER]) expect(at(period, now)).toEqual({ period });
  });

  it("stays as it is for every other program", () => {
    for (const program of getCatalog().programs.filter((one) => !lastDay(one))) {
      for (const period of [undefined, "2025", "2026-12", "2027", "2027-01"]) {
        for (const output of [undefined, program.outputs[0]]) expect(periodFor(program, period, output, AFTER), program.slug).toEqual({ period });
      }
    }
  });

  it("is in the instruction and the program's description", () => {
    vi.setSystemTime(AFTER);
    expect(describeProgramPayload(fiit).default_period).toBe("2026-12");
    const prompt = buildSystemPrompt();
    for (const [slug] of TAXES) expect(prompt).toMatch(new RegExp(`- ${slug} — .*defaults to 2026-12; its rules end on 2026-12-31`));
    expect(prompt).toContain("Leave `period` out unless the user named a year or month");
    expect(prompt).toContain("When a result has a `calculated_year`, do what its `year_hint` says");
  });
});

const MESSAGES: Array<[string, ChatTurn[]]> = [
  "I'm single and earned $60,000. What's my federal income tax?",
  "I'm filing in April 2027. I earned $60,000 in 2026.",
  "What will I owe for 2027 if I earn $60,000?",
  "My baby was born on January 1, 2027. I earned $40,000 last year.",
  "We make $2,027 a month. What's our income tax?",
  "My rent is 2026 dollars and I earn 48,000 a year in New York.",
  "¿Cuánto pagaré de impuestos el próximo año si gano $50,000?",
].map((text): [string, ChatTurn[]] => [text, says(text)]);
MESSAGES.push(
  ["And for next year?", [...says("What's my tax for 2026?"), { role: "assistant", text: `${SENTENCE}\n\nYou owe $7,912.` }, ...says("And for next year?")]],
  ["2026", [...says("What will I owe for 2027?"), { role: "assistant", text: SENTENCE }, ...says("2026")]],
);

describe.skipIf(!hasEngine)("the tools, on the engine", () => {
  const amounts = new Map<string, unknown[]>();
  beforeEach(async () => {
    vi.setSystemTime(BEFORE);
    for (const tax of TAXES) if (!amounts.has(tax[0])) amounts.set(tax[0], (await both(tax)).amounts);
    vi.setSystemTime(AFTER);
  });

  it("give the amount of 2026, by law", () => {
    // 26 USC 1(j)(2)(C) with Rev. Proc. 2025-32, section 4.01: 10% of 12,400 + 12% of 38,000 + 22% of 9,600.
    expect(amounts.get("us-fiit")!.map((value) => Math.round(Number(value)))).toEqual([7912, 7912]);
    const [computed, looked] = amounts.get("us-ny-income-tax")!;
    expect(computed).toBe(looked);
    expect(Number(computed)).toBeGreaterThan(0);
  });

  it.each(MESSAGES)("calculate 2026 and say so, whatever the year in the call: %s", async (_, chat) => {
    for (const tax of TAXES) {
      for (const period of [undefined, "2026", "2027", "2027-01"]) {
        const { computed, looked, amounts: got } = await both(tax, period, chat);
        expect(got, period).toEqual(amounts.get(tax[0]));
        for (const result of [computed, looked]) {
          expect(result).toMatchObject(YEAR);
          expect(result.error).toBeUndefined();
          expect(result.applied!.period).toMatch(/^2026/);
        }
      }
    }
  });

  it("leave everything as it was in December but for the year's two fields", async () => {
    for (const tax of TAXES) {
      const january = await both(tax);
      vi.setSystemTime(BEFORE);
      const december = await both(tax);
      vi.setSystemTime(AFTER);
      expect(january.computed).toEqual({ ...december.computed, ...YEAR });
      expect(january.looked).toEqual({ ...december.looked, ...YEAR });
      for (const result of [december.computed, december.looked]) expect(result).not.toHaveProperty("calculated_year");
    }
  });

  it("look up a single amount of 2026 for a later period, and no senior deduction for any", async () => {
    const look = (output: string, period?: string) => run("lookup_value", { program: "us-fiit", output, period, facts: { filing_status: 0 } });
    // It holds later by the catalog, but the tools don't give it yet.
    for (const period of [undefined, "2026", "2027", "2029"]) {
      const result = await look("senior_deduction", period);
      expect(result, period).toMatchObject({ kind: "result_withheld", reason: "senior", error: REASONS.senior.reply });
      expect(result).not.toHaveProperty("calculated_year");
    }
    // The brackets change every year: the one of 2026, and it says so.
    const threshold = await look("income_tax_bracket_1_threshold", "2026");
    expect(threshold).toMatchObject({ ...YEAR, value: 12400 });
    for (const period of [undefined, "2027", "2029"]) expect(await look("income_tax_bracket_1_threshold", period), period).toMatchObject({ ...YEAR, value: 12400 });
  });

  it("keep an earlier year, the credits' reply and the question on the taxable income", async () => {
    expect((await both(TAXES[0], "2025")).computed.error).toMatch(/no (rule|value) in force for 2025/);
    expect(await run("lookup_value", { program: "us-fiit", output: "eitc", period: "2027" })).toMatchObject({ kind: "result_withheld", error: CREDITS_REPLY });
    for (const period of [undefined, "2027"]) {
      const open = await run("compute", { program: "us-fiit", period, facts: { filing_status: 0 } });
      expect(open).toMatchObject({ kind: "taxable_income_missing", error: "What's your taxable income for 2026? That's your income after deductions." });
      expect(open).not.toHaveProperty("calculated_year");
    }
  });

  it("give SNAP in January as without a tax beside it", async () => {
    const snap = { program: "us-co-snap", ...answers("us-co-snap") };
    for (const period of [undefined, "2027-01"]) {
      const alone = await run("compute", { ...snap, period });
      expect(alone.period).toBe("2027-01");
      expect(typeof alone.outputs!.find(({ name }) => name === "snap_benefit")!.value).toBe("number");
      for (const [message] of MESSAGES) {
        const chat = says(`${message} And how much SNAP? No savings, nobody is 60 or disabled.`);
        const expected = await run("compute", { ...snap, period }, chat);
        const tools = createTools(undefined, chat);
        await run("compute", { program: "us-fiit", period, facts: TAXES[0][2] }, chat, tools);
        const beside = await run("compute", { ...snap, period }, chat, tools);
        expect(beside, message).toEqual(expected);
        expect(beside).not.toHaveProperty("calculated_year");
      }
    }
  }, 60_000);
});

describe("the answer", () => {
  const text = (textDelta: string) => ({ type: "text-delta", textDelta });
  const call = (program: string, result: object, toolName = "compute") => ({ type: "tool-result", toolName, args: { program }, result } satisfies ToolOutcome & { type: string });
  const [NEXT, LAST] = [{ type: "step-finish", finishReason: "tool-calls" }, [{ type: "step-finish", finishReason: "stop" }, { type: "finish" }]];
  const NY = { outputs: [{ name: TAXES[1][1], value: 3104 }], applied: { notes: [], facts_applied: {} } };
  const tax = call("us-ny-income-tax", { ...YEAR, ...NY });
  const failed = call("us-ny-income-tax", { error: 'unknown input "wages"', suggestions: [] });
  const WORDS = "You owe **$3,104** to New York.";
  const ERROR = { type: "error", error: new Error("cut off") };
  const credits = { name: "eitc", kind: "result_withheld", reason: "credits", error: CREDITS_REPLY };

  async function pieces(parts: object[], chat = says("What's my income tax?")): Promise<string[]> {
    const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    const texts: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return texts;
      if (value.type === "text-delta") texts.push(value.textDelta!);
    }
  }
  const shown = async (...args: Parameters<typeof pieces>) => (await pieces(...args)).join("");

  it("has the sentence on top, and streams on as before", async () => {
    expect(yearSentence(2026)).toBe(SENTENCE);
    expect(await pieces([tax, NEXT, text("You owe "), text("**$3,104** "), text("to New York."), ...LAST])).toEqual([`${SENTENCE}\n\nYou owe `, "**$3,104** ", "to New York."]);
    // Without such a result nothing is added.
    expect(await pieces([call("us-ny-income-tax", NY), NEXT, text("You owe "), text("**$3,104**."), ...LAST])).toEqual(["You owe ", "**$3,104**."]);
  });

  it("has it once: with two taxes, over several steps, and where the assistant writes it too", async () => {
    const newYork = (year: object) => call("us-ny-income-tax", { ...year, ...NY });
    const federal = (year: object) => call("us-fiit", { ...year, outputs: [{ name: TAXES[0][1], value: 7912 }], applied: { notes: [], facts_applied: TAXES[0][2] } });
    for (const answer of [
      (year: object) => [newYork(year), federal(year), NEXT, text(WORDS), ...LAST],
      (year: object) => [newYork(year), NEXT, text("New York first."), federal(year), NEXT, text(WORDS), ...LAST],
    ]) {
      const without = await shown(answer({}));
      expect(without).toContain(WORDS);
      expect(await shown(answer(YEAR))).toBe(`${SENTENCE}\n\n${without}`);
    }
    for (const own of [SENTENCE, SENTENCE.replace("'", "\u2019")]) {
      const split = [own.slice(0, 7), own.slice(7, 60), own.slice(60)].map(text);
      expect(await shown([tax, NEXT, text(own), text(`\n\n${WORDS}`), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}`);
      expect(await shown([tax, NEXT, ...split, text("\n\n"), text(WORDS), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}`);
      expect(await shown([tax, NEXT, text(`${WORDS}\n\n${own}`), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}\n\n`);
      expect(await shown([tax, NEXT, text("New York first.\n\n"), tax, NEXT, ...split, text(` ${WORDS}`), ...LAST])).toBe(`${SENTENCE}\n\nNew York first.\n\n${WORDS}`);
      expect(await shown([tax, NEXT, ...split, ...LAST])).toBe(SENTENCE);
    }
    // Words that only begin like it stay.
    for (const words of ["The income tax amounts here are for two people.", "The", "The income tax amounts here are for 2026. Axiom"]) {
      expect(await shown([tax, NEXT, ...[...words].map(text), ...LAST])).toBe(`${SENTENCE}\n\n${words}`);
    }
  });

  it("has it after what was written before the first result, and after a call that failed", async () => {
    expect(await shown([text("I'll calculate that."), tax, NEXT, text(WORDS), ...LAST])).toBe(`I'll calculate that.\n\n${SENTENCE}\n\n${WORDS}`);
    expect(await shown([failed, NEXT, text("Once more.\n"), tax, NEXT, text(`\n\n${WORDS}`), ...LAST])).toBe(`Once more.\n\n${SENTENCE}\n\n${WORDS}`);
    expect(await shown([failed, NEXT, tax, NEXT, text(WORDS), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}`);
    // No word after the result.
    expect(await shown([tax, NEXT, ...LAST])).toBe(SENTENCE);
    expect(await shown([text("I'll calculate that."), tax, NEXT, text("\n"), ...LAST])).toBe(`I'll calculate that.\n\n${SENTENCE}`);
  });

  it("has it once where the stream breaks off or just closes after a result", async () => {
    for (const before of [[tax], [tax, NEXT], [failed, NEXT, tax, NEXT]]) {
      for (const ending of [[], [ERROR], [ERROR, ...LAST], [ERROR, ERROR], LAST]) {
        expect(await shown([...before, ...ending])).toBe(SENTENCE);
        // The assistant's own copy, whole or in pieces, and one that broke off.
        expect(await shown([...before, text(SENTENCE), ...ending])).toBe(SENTENCE);
        expect(await shown([...before, text(SENTENCE.slice(0, 30)), text(SENTENCE.slice(30)), ...ending])).toBe(SENTENCE);
        expect(await shown([...before, text("The income tax"), ...ending])).toBe(`${SENTENCE}\n\nThe income tax`);
        expect(await shown([...before, text("You owe "), ...ending])).toBe(`${SENTENCE}\n\nYou owe `);
      }
    }
    // What still comes after the error starts a paragraph.
    expect(await shown([tax, NEXT, ERROR, text(WORDS), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}`);
    expect(await shown([call("us-ny-income-tax", { ...YEAR, ...NY, extra_outputs_errors: [credits] }), NEXT, ERROR, ...LAST])).toBe(`${SENTENCE}\n\n${CREDITS_ANSWER}`);
    // Before any result there's nothing to say.
    for (const ending of [[], LAST]) {
      expect(await shown([ERROR, ...ending])).toBe("");
      expect(await shown([text("I'll calculate that."), failed, NEXT, ERROR, ...ending])).toBe("I'll calculate that.");
    }
    expect(await shown([ERROR, tax, NEXT, text(WORDS), ...LAST])).toBe(`${SENTENCE}\n\n${WORDS}`);
  });

  it("has it once where the assistant wrote it before the result", async () => {
    for (const own of [SENTENCE, SENTENCE.replace("'", "\u2019")]) {
      const [start, end] = [text(own.slice(0, 40)), text(own.slice(40))];
      for (const before of [[text(own)], [start, end], [start, failed, NEXT, end], [text(own), failed, NEXT]]) {
        for (const ending of [[], [ERROR], [ERROR, ...LAST], LAST]) {
          for (const result of [[tax], [tax, NEXT], [tax, NEXT, tax, NEXT]]) {
            expect(await shown([...before, ...result, ...ending])).toBe(own);
            expect(await shown([...before, ...result, text(`\n\n${WORDS}`), ...ending])).toBe(`${own}\n\n${WORDS}`);
            expect(await shown([...before, ...result, text(`\n\n${SENTENCE}\n\n${WORDS}`), ...ending])).toBe(`${own}\n\n${WORDS}`);
          }
        }
      }
    }
  });

  it("has it above the reply on the senior deduction and the question on the taxable income", async () => {
    const senior = { name: "senior_deduction", kind: "result_withheld", reason: "senior", error: REASONS.senior.reply };
    const not_calculated = { outputs: [TAXES[0][1]], missing_inputs: ["taxable_income"], question: "What's your taxable income for 2026? That's your income after deductions.", hint: "h" };
    const outputs = [{ name: TAXES[0][1], value: null }, { name: "senior_deduction_phaseout_threshold", value: 75000 }];
    const answer = (year: object) => [
      call("us-fiit", { ...year, outputs, not_calculated, extra_outputs_errors: [senior], applied: { notes: [], facts_applied: {} } }), NEXT, text("It gets smaller above $75,000 of income."), ...LAST,
    ];
    const without = await shown(answer({}));
    expect(without.startsWith(`${REASONS.senior.answer}\n\nBefore I calculate your federal income tax: what's your taxable income for 2026?`)).toBe(true);
    expect(await shown(answer(YEAR))).toBe(`${SENTENCE}\n\n${without}`);
  });

  it("has it above the credits' reply, and above a tax beside SNAP", async () => {
    expect(await shown([call("us-ny-income-tax", { ...YEAR, ...NY, extra_outputs_errors: [credits] }), NEXT, text("You owe "), text("**$3,104**."), ...LAST])).toBe(`${SENTENCE}\n\nYou owe **$3,104**.\n\n${CREDITS_ANSWER}`);
    const snap = call("us-co-snap", { outputs: [{ name: "snap_benefit", value: 298 }], taken_as_given: { result: "$298", facts: "1 person" } });
    const answer = [text("**SNAP: $298.**"), text(`\n\n${WORDS}`), ...LAST];
    const chat = says("SNAP in Colorado, and my tax in New York?");
    const without = await shown([snap, call("us-ny-income-tax", NY), NEXT, ...answer], chat);
    expect(without).toContain("SNAP: $298");
    expect(await shown([snap, tax, NEXT, ...answer], chat)).toBe(`${SENTENCE}\n\n${without}`);
  });

  it("is otherwise word for word the answer without it, in any order of steps and wherever it breaks off", async () => {
    const words = fc.constantFrom("You owe $3,104.", "The", " income tax amounts here", "The income tax amounts here are for 2026.", "\n\n", " ", "SNAP: $298.", "Axiom", "- a line\n", "T", "");
    const fails = fc.constant(failed), works = fc.constant(tax);
    const snap = fc.constant(call("us-co-snap", { outputs: [{ name: "snap_benefit", value: 298 }], taken_as_given: { result: "$298", facts: "1 person" } }));
    const refused = fc.constant(call("us-fiit", { kind: "result_withheld", reason: "credits", program: "us-fiit", error: CREDITS_REPLY }, "lookup_value"));
    const step = fc.record({ before: fc.array(words, { maxLength: 4 }), calls: fc.array(fc.oneof(fails, works, snap, refused), { minLength: 1, maxLength: 3 }), after: fc.array(words, { maxLength: 2 }) });
    const same = (value: string) => value.replace(/\s+/g, "");
    const ending = fc.constantFrom("as it should", "after an error", "with an error", "without one");
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 4 }), fc.array(words, { maxLength: 6 }), fc.boolean(), ending, fc.nat(), async (steps, last, aboutSnap, ends, place) => {
      const whole = (year: object) => [
        ...steps.flatMap(({ before, calls, after }) => [
          ...before.map(text), ...calls.map((one) => (one === tax ? call("us-ny-income-tax", { ...year, ...NY }) : one)), ...after.map(text), NEXT,
        ]),
        ...last.map(text), ...LAST,
      ];
      // The same order with an error or an end at any place.
      const parts = (year: object): object[] => {
        const all = whole(year), at = place % (all.length + 1);
        if (ends === "as it should") return all;
        return [...all.slice(0, at), ...(ends === "without one" ? [] : [ERROR]), ...(ends === "after an error" ? all.slice(at) : [])];
      };
      const chat = says(aboutSnap ? "How much SNAP in Colorado, and my tax?" : "What's my tax?");
      const [without, withIt] = [await shown(parts({}), chat), await shown(parts(YEAR), chat)];
      const found = withIt.split(SENTENCE);
      expect(found.length - 1).toBe(parts(YEAR).some((part) => "result" in part && "calculated_year" in (part.result as object)) ? 1 : 0);
      expect(same(found.join(""))).toBe(same(without));
    }), { numRuns: 300, seed: 2027 });
  }, 30_000);
});
