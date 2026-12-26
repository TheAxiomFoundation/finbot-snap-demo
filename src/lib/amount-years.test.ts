/** Amounts of one year aren't given for a later one. The stand-in for the
 *  engine answers for every year, as the real one does. */
import { convertArrayToReadableStream } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { passing } from "../../scripts/mock-engine";
import { amountYear, LAST_YEAR, laterYear, noAmountsFor, yearAsked, YEARLY } from "./amount-years";
import { getCatalog, getProgram } from "./catalog";
import { runCompiled, type OutputValue } from "./engine";
import { answerStream, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { queryKey } from "./request-builder";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("./engine")>()), runCompiled: vi.fn() }));

const DECEMBER = new Date("2026-12-26T12:00:00Z");
const JANUARY = new Date("2027-01-15T12:00:00Z");
const says = (...texts: string[]) => texts.map((text) => ({ role: "user" as const, text }));

beforeEach(() => {
  vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
    const judged = new Set(getProgram(slug)!.outputs.filter((o) => o.semantics === "judgment").map(queryKey));
    return {
      metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
      results: request.queries.map((query) => ({
        entity_id: query.entity_id, period: query.period as never,
        outputs: Object.fromEntries(query.outputs.map((key): [string, OutputValue] => {
          const name = key.split("#").pop()!;
          return [key, judged.has(key)
            ? { kind: "judgment", name, id: key, outcome: passing(name) ?? "holds" }
            : { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: "7" } }];
        })),
      })),
    };
  });
});
afterEach(() => {
  vi.setSystemTime(DECEMBER);
});

type Result = Record<string, unknown> & { outputs?: unknown[]; error?: string; kind?: string; value?: unknown; applied?: { period: string } };
/** A result that every one of the programs publishes and gives for 2026. */
const SHOWN: Record<string, string> = {
  "us-fiit": "regular_tax_before_credits", "us-ny-income-tax": "ny_pit_pilot_main_income_tax", "us-ak-tanf": "ak_atap_maximum_payment", "us-md-tca": "md_tca_maximum_monthly_benefit",
};
async function both(program: string, period: string | undefined, chat?: ReturnType<typeof says>): Promise<ToolOutcome[]> {
  const tools = createTools(undefined, chat);
  const run = async (toolName: "compute" | "lookup_value", args: object) =>
    ({ toolName, args, result: await (tools[toolName].execute as unknown as (args: object, options: object) => Promise<Result>)(args, {}) });
  return [await run("compute", { program, period }), await run("lookup_value", { program, period, output: SHOWN[program] ?? getProgram(program)!.primary_output })];
}
const results = async (...args: Parameters<typeof both>) => (await both(...args)).map((o) => o.result as Result);

describe("the programs with yearly amounts", () => {
  it("are those whose rules name the year or end with it", () => {
    const ends = getCatalog().programs.filter((program) => program.program_id !== "snap" && program.outputs.some((output) =>
      /rev-proc-2025|(^|[/_-])2026([/_-]|$)/.test((output.id ?? "").split("#")[0]) ||
      (program.certified_outputs.includes(output.name) && (output.versions ?? []).length > 0 && output.versions!.every((version) => version.effective_to))
    )).map((program) => program.slug);
    // New York's cash assistance is stopped as a whole: its plan runs from 2024 to 2026.
    expect(ends.filter((slug) => slug !== "us-ny-tanf").sort()).toEqual([...YEARLY.keys()].sort());
    // Fails with a release that holds the next year's amounts: then `LAST_YEAR` moves on.
    expect(new Set(Object.values(getCatalog().amounts).map((amount) => amount.from.slice(0, 4)).filter((year) => year > "2018"))).toEqual(new Set([String(LAST_YEAR)]));
  });

  it.each([...YEARLY.keys()])("give nothing for a later year: %s", async (slug) => {
    for (const period of ["2027", "2027-01", "2028-06"]) {
      for (const result of await results(slug, period)) {
        expect(result, period).toMatchObject({ kind: "result_stopped", error: noAmountsFor(Number(period.slice(0, 4))), program: slug });
        expect(result).not.toHaveProperty("outputs");
        expect(result).not.toHaveProperty("value");
      }
    }
    // The visitor's words count, whatever period the model sends.
    for (const period of [undefined, "2026", "2026-12", "2027"]) {
      for (const text of ["What will it be in 2027?", "And next year?", "¿Y el próximo año?", "for 2026 and 2027"]) {
        for (const result of await results(slug, period, says("I earn $900.", text))) expect(result, `${period} ${text}`).toMatchObject({ kind: "result_stopped", error: noAmountsFor(2027) });
      }
    }
    for (const period of [undefined, "2026"]) for (const result of await results(slug, period, says("How much is it?"))) expect(result.kind, String(period)).toBeUndefined();
  });

  it.each([...YEARLY.keys()])("from January 1 on they give 2026 only to somebody who writes it: %s", async (slug) => {
    vi.setSystemTime(JANUARY);
    for (const period of [undefined, "2026", "2027"]) {
      for (const result of await results(slug, period, says("How much is it?"))) expect(result, String(period)).toMatchObject({ error: noAmountsFor(2027) });
    }
    for (const chat of [says("How much is it for 2026?"), says("How much is it?", "2026"), says("How much in 2027?", "Then 2026, please.")]) {
      for (const period of [undefined, "2026"]) {
        for (const result of await results(slug, period, chat)) {
          expect(result.kind, String(period)).toBeUndefined();
          expect(result.applied!.period).toMatch(/^2026/);
        }
      }
    }
  });

  it("are the only ones that stop", async () => {
    for (const slug of ["us-al-tanf", "us-ut-tanf", "us-co-snap"]) {
      const chat = says("I have no savings, nobody is 60 or disabled. I live in Colorado. How much will it be in 2027?");
      for (const result of await results(slug, "2027-01", chat)) expect(result.error, slug).not.toBe(noAmountsFor(2027));
    }
    expect(amountYear(getProgram("us-al-tanf")!, "2027-01", says("2027"))).toEqual({ period: "2027-01", past: null });
  });
});

describe("the year a visitor asks about", () => {
  it("is the latest one of the last message that names any, or else the current one", () => {
    const year = (now: Date, ...texts: string[]) => yearAsked(says(...texts), now);
    for (const [text, expected] of [
      ["What will my EITC be in 2027?", 2027], ["in 2026 I earned $40,000, and in 2027?", 2027], ["tax year 2028", 2028], ["next year", 2027], ["the coming tax year", 2027], ["after 2026", 2027],
      ["twenty twenty-seven", 2027], ["el año que viene", 2027], ["¿Y el próximo año?", 2027], ["dos mil veintisiete", 2027], ["for 2026", 2026], ["for 2025", 2025],
    ] as const) expect(year(DECEMBER, text), text).toEqual({ year: expected, named: true });
    expect(year(JANUARY, "next year").year).toBe(2028);
    // Money, a year of birth and a longer number are none.
    for (const text of ["I have $2,027", "$2027 in wages", "My kids were born in 2018 and 2021", "zip 20271", "2027.50"]) {
      expect(year(DECEMBER, text), text).toEqual({ year: 2026, named: false });
      expect(year(JANUARY, text), text).toEqual({ year: 2027, named: false });
    }
    expect(year(DECEMBER, "And in 2027?", "I have two kids").year).toBe(2027);
    expect(year(DECEMBER, "And in 2027?", "then 2026").year).toBe(2026);
    expect(yearAsked([{ role: "assistant", text: "In 2027 …" }], DECEMBER)).toEqual({ year: 2026, named: false });
  });
});

describe("the answer", () => {
  async function shown(outcomes: ToolOutcome[], say: string, chat = says("What will my EITC be in 2027?")): Promise<string> {
    const parts = [
      ...outcomes.map((o) => ({ type: "tool-result", ...o })), ...(outcomes.length > 0 ? [{ type: "step-finish", finishReason: "tool-calls" }] : []),
      { type: "text-delta", textDelta: say }, { type: "finish" },
    ];
    const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text;
      if (value.type === "text-delta") text += value.textDelta;
    }
  }
  const sentence = noAmountsFor(2027);

  it("is the app's sentence alone, also where the model names an amount", async () => {
    const outcomes = await both("us-fiit", "2027", says("in 2027?"));
    for (const say of ["Your EITC will be about $4,000.", "It stays $3,923.", ""]) expect(await shown(outcomes, say)).toBe(sentence);
    expect(await shown(outcomes, "$4,000", says("¿Cuánto será mi EITC en 2027?"))).toBe('Todavía no tenemos las cantidades de 2027. Puedo calcular 2026: escriba solo "2026".');
  });

  it("gives no amount for a later year from the model's memory", async () => {
    const chat = says("I earn $40,000. What's the standard deduction in 2027?");
    for (const say of ["It's $16,500.", "About 16500 dollars", "The 12% bracket starts at $12,700.", "Unos dos mil dólares"]) expect(await shown([], say, chat), say).toBe(sentence);
    for (const say of ["With $40,000 I need to know how you file.", "The IRS hasn't published the 2027 amounts."]) {
      expect(await shown([], say, says("I earn $40,000. Which tax bracket is that in 2027?")), say).toBe(say);
    }
    // Another program's year isn't this file's.
    expect(await shown([], "It's $344.", says("How much TANF in Alabama in 2027?"))).toBe("It's $344.");
    expect(laterYear(says("How much is my tax?"), DECEMBER)).toBeNull();
    expect(laterYear(says("How much is my tax?"), JANUARY)).toBe(sentence);
  });

  it("loses an amount that an open chat still holds for a later year", () => {
    const earlier = (period: string) => withoutPausedResults([{
      role: "assistant", content: "It's $7.",
      toolInvocations: [{ state: "result", toolCallId: "a", toolName: "lookup_value", args: { program: "us-ak-tanf", period }, result: { program: "us-ak-tanf", name: SHOWN["us-ak-tanf"], value: 7, applied: { period } } }],
    }]).messages[0].content;
    expect(earlier("2027-01")).toBe(sentence);
    expect(earlier("2026-12")).toBe("It's $7.");
  });
});
