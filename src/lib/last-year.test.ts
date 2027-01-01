/** What a program gives after the last year of its rules: that year, and the app
 *  says so, or for a later one no amount. Most tests stand on two days, the last
 *  of 2026 and the first of 2027. */
import { convertArrayToReadableStream } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { engineAvailable } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { lastDay, LATER_YEAR, laterYearReply, periodFor, yearNamed, yearNote } from "./last-year";
import { answerStream, type ToolOutcome } from "./paused-answer";
import { buildSystemPrompt } from "./prompts";
import { defaultPeriodFor, type Facts } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { createTools } from "./tools";
import { CREDITS_ANSWER, CREDITS_REPLY } from "./withheld-results";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");

const [TODAY, LAST, FIRST] = ["2026-12-26T12:00:00Z", "2026-12-31T12:00:00Z", "2027-01-01T12:00:00Z"].map((day) => new Date(day));
afterEach(() => {
  vi.setSystemTime(TODAY);
});

const NOTE = "This is for 2026. Axiom doesn't have the 2027 amounts yet.";
const REPLY = 'Axiom doesn\'t have the 2027 amounts yet. I can calculate 2026: just write "2026".';
const says = (...texts: string[]): ChatTurn[] => texts.map((text) => ({ role: "user", text }));
const NO_YEAR = says("I'm single with $60,000 of taxable income. How much income tax do I owe?");

type Result = Record<string, unknown> & { error?: string; kind?: string; year_note?: string; period?: string; value?: unknown; outputs?: Array<{ name: string; value: unknown }>; applied?: { period: string } };
/** Each program whose rules end: its headline, and the facts of somebody with $60,000. */
const TAXES: Array<[string, string, Facts]> = [
  ["us-fiit", "regular_tax_before_credits", { filing_status: 0, taxable_income: 60000 }],
  ["us-ny-income-tax", "ny_pit_pilot_main_income_tax", { ny_pit_pilot_state_taxable_income: 60000 }],
];
/** A calculation and a look-up of the same result, as the answer gets them. */
async function both([program, output, facts]: (typeof TAXES)[number], period?: string, chat?: ChatTurn[], extra_outputs?: string[]): Promise<ToolOutcome[]> {
  const tools = createTools(undefined, chat);
  const run = async (toolName: "compute" | "lookup_value", args: object) => {
    const { _ms, ...result } = await (tools[toolName].execute as unknown as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
    return { toolName, args, result };
  };
  return [await run("compute", { program, period, facts, extra_outputs }), await run("lookup_value", { program, period, output, facts })];
}
const results = async (...args: Parameters<typeof both>) => (await both(...args)).map(({ result }) => result as Result);

describe("the release's own data", () => {
  // Another release can move a day or add a program; the texts follow it.
  it("names the programs whose rules end, and the day", () => {
    const ends = getCatalog().programs.flatMap((program) => (lastDay(program) ? [[program.slug, lastDay(program)]] : []));
    expect(Object.fromEntries(ends)).toEqual({ "us-fiit": "2026-12-31", "us-ny-income-tax": "2026-12-31" });
  });

  it("stops the default period of these programs there, and no other program's", () => {
    for (const program of getCatalog().programs) {
      const annual = /^\d{4}$/.test(program.period);
      expect(defaultPeriodFor(program, LAST), program.slug).toBe(annual ? "2026" : "2026-12");
      expect(defaultPeriodFor(program, FIRST), program.slug).toBe(lastDay(program) ? "2026-12" : annual ? "2027" : "2027-01");
    }
    vi.setSystemTime(FIRST);
    expect(describeProgramPayload(getProgram("us-fiit")!).default_period).toBe("2026-12");
    const prompt = buildSystemPrompt();
    for (const [slug] of TAXES) expect(prompt).toMatch(new RegExp(`- ${slug} — .*defaults to 2026-12; its rules end on 2026-12-31`));
    expect(prompt).toContain("Leave `period` out unless the user named a year or month");
  });
});

describe("the period for a call", () => {
  const fiit = getProgram("us-fiit")!;
  const at = (period: string | undefined, chat: ChatTurn[] | undefined, now: Date) => {
    const { refused, ...rest } = periodFor(fiit, period, chat, now);
    return refused ? refused.error : rest;
  };

  it("is the last year's where the visitor named none, whatever later one the call has", () => {
    for (const period of [undefined, "2027", "2027-01", "2027-06"]) {
      expect(at(period, NO_YEAR, FIRST), period).toEqual({ period: undefined, year_note: NOTE });
    }
    // The assistant may name the last year itself: the visitor still learns it.
    for (const period of ["2026", "2026-12"]) expect(at(period, NO_YEAR, FIRST)).toEqual({ period, year_note: NOTE });
    // While the year lasts there's nothing to say, unless the call named a later one.
    for (const period of [undefined, "2026", "2026-12"]) expect(at(period, NO_YEAR, LAST)).toEqual({ period });
    expect(at("2027", NO_YEAR, LAST)).toEqual({ period: undefined, year_note: NOTE });
  });

  it("is refused for a later year that the visitor named", () => {
    for (const now of [LAST, FIRST]) {
      for (const text of ["What will I owe for 2027?", "¿Cuánto debo para el año 2027?", "twenty twenty-seven"]) {
        for (const period of ["2027", "2027-01", "2027-12"]) expect(at(period, says(text), now), text).toBe(REPLY);
      }
      expect(at("2028", says("And in 2028?"), now)).toBe(laterYearReply(2028, 2026));
      // Without a chat, the call's own year counts.
      for (const period of ["2027", "2027-03"]) expect(at(period, undefined, now)).toBe(REPLY);
    }
    // The call left out the year that the visitor named: the last one, and the app says so.
    for (const now of [LAST, FIRST]) expect(at(undefined, says("What will I owe for 2027?"), now)).toEqual({ period: undefined, year_note: NOTE });
  });

  it("stays as it is for a year that is named and covered", () => {
    for (const now of [LAST, FIRST]) {
      for (const period of ["2026", "2026-12", "2026-03"]) {
        expect(at(period, says("How much do I owe for 2026?"), now)).toEqual({ period });
        expect(at(period, undefined, now)).toEqual({ period });
      }
      expect(at("2025", says("How much did I owe for 2025?"), now)).toEqual({ period: "2025" });
    }
    // What the reply offers works, also if the call still has the later year.
    for (const period of [undefined, "2026", "2027"]) {
      expect(at(period, says("What will I owe for 2027?", "2026"), FIRST)).toEqual({ period: period === "2027" ? undefined : period });
    }
  });

  it("stays as it is for every program whose rules go on", () => {
    for (const program of getCatalog().programs.filter((one) => !lastDay(one))) {
      for (const period of [undefined, "2026-12", "2027", "2027-01"]) {
        for (const chat of [undefined, NO_YEAR, says("And in 2027?")]) expect(periodFor(program, period, chat, FIRST), program.slug).toEqual({ period });
      }
    }
  });
});

describe("the year that a visitor names", () => {
  const year = (now: Date, ...texts: string[]) => yearNamed(says(...texts), 2026, now);
  it.each<[string, number]>([
    ["What will my tax be in 2027?", 2027], ["In 2026 I earned $40,000. And in 2027?", 2027], ["tax year 2028", 2028], ["from 01/2027 on", 2027], ["after 2026", 2027],
    ["next year", 2027], ["the coming tax year", 2027], ["el año que viene", 2027], ["¿Y el próximo año?", 2027], ["después de 2026", 2027],
    ["twenty twenty-seven", 2027], ["dos mil veintisiete", 2027], ["dos mil veintiséis", 2026], ["2026", 2026], ["for 2026, please", 2026], ["for 2025", 2025],
  ])("is read in: %s", (text, expected) => {
    expect(year(LAST, text)).toBe(expected);
  });

  it("isn't an amount, a year of birth or a longer number", () => {
    for (const text of ["I have $2,027", "$2027 in wages", "2027 dollars", "My kids were born in 2018 and 2021", "zip 20271", "2027.50", "How much do I owe?"]) {
      for (const now of [LAST, FIRST]) expect(year(now, text), text).toBeUndefined();
    }
  });

  it("is the one of the last message that names any, and never the assistant's", () => {
    expect(year(LAST, "And in 2027?", "I have two kids")).toBe(2027);
    expect(year(LAST, "And in 2027?", "Then 2026")).toBe(2026);
    expect(year(FIRST, "next year")).toBe(2028);
    expect(yearNamed([{ role: "assistant", text: "In 2027 …" }], 2026, FIRST)).toBeUndefined();
  });
});

describe.each(TAXES)("the tools: %s", (...tax) => {
  const [slug, headline] = tax;

  it("give nothing for a later year, in words that anybody understands", async () => {
    for (const now of [LAST, FIRST]) {
      vi.setSystemTime(now);
      for (const period of ["2027", "2027-01", "2027-06"]) {
        for (const chat of [undefined, says("How much will I owe for 2027?")]) {
          for (const result of await results(tax, period, chat)) {
            expect(result).toMatchObject({ kind: LATER_YEAR, program: slug, error: REPLY });
            for (const key of ["outputs", "value", "year_note"]) expect(result).not.toHaveProperty(key);
            expect(result.error).not.toMatch(/rule|formula|version|_/);
          }
        }
      }
    }
  });

  it.skipIf(!hasEngine)("calculate the last year where nobody named one, and say so", async () => {
    vi.setSystemTime(LAST);
    const [before, looked] = await results(tax, undefined, NO_YEAR);
    for (const result of [before, looked]) expect(result).not.toHaveProperty("year_note");
    const amount = before.outputs!.find(({ name }) => name === headline)!.value;
    // By hand for the federal one, 26 USC 1(j)(2)(C) with Rev. Proc. 2025-32, section 4.01: 10% of 12,400 + 12% of 38,000 + 22% of 9,600.
    if (slug === "us-fiit") expect(Math.round(Number(amount))).toBe(7912);
    expect(Number(amount)).toBeGreaterThan(0);
    expect(looked.value).toBe(amount);
    expect(before.period).toBe("2026-12");

    vi.setSystemTime(FIRST);
    for (const period of [undefined, "2027", "2027-01"]) {
      const [after, lookedAfter] = await results(tax, period, NO_YEAR);
      expect(after, period).toEqual({ ...before, year_note: NOTE });
      expect(lookedAfter, period).toEqual({ ...looked, year_note: NOTE });
    }
    // A named year that the rules have: the same as before, and nothing beside it.
    const named = says("I'm single with $60,000 of taxable income. How much income tax do I owe for 2026?");
    const january = await results(tax, "2026", named);
    vi.setSystemTime(LAST);
    expect(january).toEqual(await results(tax, "2026", named));
    for (const result of january) expect(result).not.toHaveProperty("year_note");
  });
});

it("keeps the reply on a credit, for which another year wouldn't help", async () => {
  vi.setSystemTime(FIRST);
  const chat = says("How much is my EITC for 2027?");
  const [computed, looked] = await results(["us-fiit", "eitc", {}], "2027", chat, ["eitc"]);
  expect(looked).toMatchObject({ kind: "result_withheld", error: CREDITS_REPLY });
  expect(computed).toMatchObject({ kind: LATER_YEAR, error: REPLY, extra_outputs_errors: [{ name: "eitc", kind: "result_withheld" }] });
});

it.skipIf(!hasEngine)("asks for the taxable income of the last year", async () => {
  vi.setSystemTime(FIRST);
  for (const result of await results(["us-fiit", "regular_tax_before_credits", { filing_status: 0 }], undefined, NO_YEAR)) {
    expect(result).toMatchObject({ kind: "taxable_income_missing", error: "What's your taxable income for 2026? That's your income after deductions." });
  }
});

describe("the answer", () => {
  async function shown(outcomes: ToolOutcome[], say: string[], chat = NO_YEAR, before = ""): Promise<string> {
    const parts = [
      ...(before ? [{ type: "text-delta", textDelta: before }] : []),
      ...outcomes.map((outcome) => ({ type: "tool-result", ...outcome })), { type: "step-finish", finishReason: "tool-calls" },
      ...say.map((textDelta) => ({ type: "text-delta", textDelta })), { type: "step-finish", finishReason: "stop" }, { type: "finish" },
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
  const [slug, headline] = TAXES[1];
  const outcome = (result: object, program = slug, toolName = "compute"): ToolOutcome => ({ toolName, args: { program }, result });
  const amount = { outputs: [{ name: headline, value: 3104 }], applied: { notes: [], facts_applied: {} } };
  const noted = { year_note: yearNote(2026, 2027), ...amount };
  const refused = { error: REPLY, kind: LATER_YEAR, program: slug };

  it("says first which year an amount is for, once", async () => {
    const words = "You owe **$3,104** to New York.";
    expect(await shown([outcome(noted)], ["You owe **$3,1", "04** to New York."])).toBe(`${NOTE}\n\n${words}`);
    // Two taxes of the same year, and an assistant that writes the sentence too.
    expect(await shown([outcome(noted), outcome(noted, "us-nh-income-tax")], [words])).toBe(`${NOTE}\n\n${words}`);
    for (const own of [NOTE, NOTE.replace("'", "\u2019")]) expect(await shown([outcome(noted)], [`${own}\n\n${words}`])).toBe(`${NOTE}\n\n${words}`);
    // What the assistant wrote before its call is out already; the sentence still comes before the amount.
    expect(await shown([outcome(noted)], [words], NO_YEAR, "I'll calculate that.")).toBe(`I'll calculate that.\n\n${NOTE}\n\n${words}`);
    // A year that was named: the text goes out as it is.
    expect(await shown([outcome(amount)], [words])).toBe(words);
  });

  it("is the reply alone for a later year, whatever the assistant knows", async () => {
    const chat = says("How much will I owe for 2027?");
    for (const say of ["About $3,200.", "It stays $3,104 in 2027.", REPLY, ""]) expect(await shown([outcome(refused)], [say], chat), say).toBe(REPLY);
    // With a credit asked for too, both replies stand.
    const credit = { name: "eitc", kind: "result_withheld", reason: "credits", error: CREDITS_REPLY };
    expect(await shown([outcome({ ...refused, program: "us-fiit", extra_outputs_errors: [credit] }, "us-fiit")], ["$4,000"], chat)).toBe(`${REPLY}\n\n${CREDITS_ANSWER}`);
  });

  it("names the missing year once where both were asked for", async () => {
    const words = "For 2026 it's **$3,104**.";
    for (const outcomes of [[outcome(noted), outcome(refused)], [outcome(refused), outcome(noted)]]) {
      expect(await shown(outcomes, [words], says("How much for 2026 and 2027?"))).toBe(`${NOTE}\n\n${words}`);
    }
  });
});
