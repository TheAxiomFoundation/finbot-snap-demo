/** The two paused federal credits: no amount of them in an answer, whatever the
 *  model writes, beside the amounts of the other programs, which stay. That the
 *  tools, cards, pages and an open chat lose their results is in
 *  stopped-results.test.ts. No engine: the stand-in gives $4,400 for every rule
 *  of the income tax but one, so a credit that gets through shows. */
import { convertArrayToReadableStream } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { runCompiled, type ExecutionRequest, type ExecutionResponse, type OutputValue } from "./engine";
import { answerStream, pausedComparison, type ToolOutcome } from "./paused-answer";
import { amountsIn, CHILD_CREDIT, CREDITS_LEFT_OUT, creditsNamed, EARNED_CREDIT, PAUSED_CREDITS, withLinks } from "./paused-credits";
import { pausedReply } from "./paused-programs";
import { queryKey } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { partialStops } from "./stopped-results";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(),
}));
const AMOUNTS: Record<string, string> = { regular_tax_before_credits: "7040", snap_benefit: "571", ga_tanf_annual_benefit: "3360" };
async function standIn(slug: string, request: ExecutionRequest): Promise<ExecutionResponse> {
  const judged = new Set(getProgram(slug)!.outputs.filter((o) => o.semantics === "judgment").map(queryKey));
  return {
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map((query) => ({
      entity_id: query.entity_id,
      period: query.period as ExecutionResponse["results"][number]["period"],
      outputs: Object.fromEntries(query.outputs.map((key): [string, OutputValue] => {
        const name = key.split("#").pop()!;
        return [key, judged.has(key)
          ? { kind: "judgment", name, id: key, outcome: passing(name) ?? "not_holds" }
          : { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: AMOUNTS[name] ?? (slug === "us-fiit" ? "4400" : "571") } }];
      })),
    })),
  };
}
beforeEach(() => {
  vi.mocked(runCompiled).mockReset();
  vi.mocked(runCompiled).mockImplementation(standIn);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

type Call = ["compute" | "lookup_value", { program: string } & Record<string, unknown>];
const COUPLE = { filing_status: 1, taxable_income: 62800, adjusted_gross_income: 95000 };
const CHILD: Call = ["lookup_value", { program: "us-fiit", output: "ctc_after_advance_payments" }];
const EARNED: Call = ["lookup_value", { program: "us-fiit", output: "eitc", facts: { adjusted_gross_income: 18000 } }];
const EXTRA: Call = ["compute", { program: "us-fiit", facts: COUPLE, extra_outputs: ["ctc_maximum_before_phaseout", "eitc_maximum"] }];
const TAX: Call = ["compute", { program: "us-fiit", facts: COUPLE }];
const SNAP: Call = ["compute", { program: "us-ny-snap", ...answers("us-ny-snap") }];
const GEORGIA_SNAP: Call = ["lookup_value", { program: "us-ga-snap", output: "snap_benefit" }];
const CASH: Call = ["compute", { program: "us-ga-tanf", facts: { household_has_minor_or_pregnant_member: true } }];

const tools = createTools();
async function outcome([toolName, args]: Call): Promise<ToolOutcome> {
  return { toolName, args, result: await (tools[toolName].execute as unknown as (args: object, options: object) => Promise<object>)(args, {}) };
}
/** What the visitor reads, where the model makes these calls, one step each,
 *  and then writes `say`. The last of `texts` is the question. */
async function answer(calls: Call[], say: string, ...texts: string[]): Promise<string> {
  const chat: ChatTurn[] = texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
  const parts = [
    ...(await Promise.all(calls.map(outcome))).flatMap((o) => [{ type: "tool-result", ...o }, { type: "step-finish", finishReason: "tool-calls" }]),
    ...say.split(/(?<= )/).map((textDelta) => ({ type: "text-delta", textDelta })), { type: "step-finish", finishReason: "stop" }, { type: "finish" },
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
const NOTICE = { child: withLinks(CHILD_CREDIT.sentence), earned: withLinks(EARNED_CREDIT.sentence) };
/** The amounts in an answer that neither the notices nor this list hold. */
const others = (text: string, allowed: number[]) => {
  const known = new Set([...allowed, ...PAUSED_CREDITS.flatMap(({ sentence }) => amountsIn(sentence))]);
  return amountsIn(text).filter((amount) => !known.has(amount));
};
/** A credit's amount as a model may write it. None is a limit in the notices. */
const WRITTEN = [
  "You'd get $4,400.", "Child tax credit: 4400", "| Credit | Amount |\n|---|---|\n| Children | $4,400 |", "## For your two kids\n\n**4,400 dollars**",
  "That's twenty-two hundred for each child.", "Recibirían cuatro mil cuatrocientos dólares.", "About $4.4k back.", "4 400 $ for both", "４４００ dollars", "$2,640 after the credits.",
];
const ENGLISH = "We're married with two kids and make $95,000. How much do we get?";
const SPANISH = "Somos casados, con dos hijos, y ganamos $95,000. ¿Cuánto recibimos?";

describe("what the app says on the credits", () => {
  it("has the year's limits from the release, as the IRS prints them", () => {
    // IRS Rev. Proc. 2025-32 and irs.gov, for tax year 2026.
    for (const words of ["For 2026", "$2,200", "under 17", "$500", "$200,000", "$400,000", "$1,700"]) expect(CHILD_CREDIT.sentence).toContain(words);
    for (const words of [
      "For 2026", "$664 without children", "$4,427 with one child", "$7,316 with two", "$8,231 with three or more", "$10,860 without children or $23,890 with children",
      "$18,140 or $31,160", "$12,200", "25 to 64",
    ]) expect(EARNED_CREDIT.sentence).toContain(words);
    // The text gives one year for all of them: the yearly ones, and those that
    // the law set in 2018 without a yearly change.
    const { tax_numbers } = getCatalog();
    expect([...new Set(Object.values(tax_numbers).map(({ from }) => from.slice(0, 4)))].sort()).toEqual(["2018", "2026"]);
    for (const [name, { values }] of Object.entries(tax_numbers)) if (/phaseout_amounts/.test(name)) expect(new Set(values.slice(1)).size, name).toBe(1);
  });

  it("links the IRS's own tools in the chat", () => {
    expect(NOTICE.child).toContain("[online tool](https://www.irs.gov/help/ita/does-my-childdependent-qualify-for-the-child-tax-credit-or-the-credit-for-other-dependents)");
    expect(NOTICE.earned).toContain("[EITC Assistant](https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit/use-the-eitc-assistant)");
  });

  it("covers every result of the two credits, and leaves the regular tax", () => {
    const covered = PAUSED_CREDITS.flatMap(({ outputs }) => outputs);
    expect(getProgram("us-fiit")!.outputs.map(({ name }) => name).filter((name) => /ctc|eitc|child_tax/.test(name) && !covered.includes(name))).toEqual([]);
    expect(covered).toEqual(expect.arrayContaining(["ctc_after_advance_payments", "eitc", "eitc_maximum", "income_tax_non_refundable_credits"]));
    expect(covered.filter((name) => !/ctc|eitc|credits/.test(name))).toEqual([]);
  });
});

describe("a call that asked for a paused credit", () => {
  const georgia = pausedReply("us-ga-snap");
  const beside: Array<{ call: Call; shows: string; amounts: number[] }> = [
    { call: SNAP, shows: "**New York SNAP: $571 a month.**", amounts: [571] },
    { call: GEORGIA_SNAP, shows: georgia, amounts: [] },
    { call: CASH, shows: "**Georgia TANF: $3,360**", amounts: [3360] },
    { call: TAX, shows: "**Your regular tax for 2026, before credits, is $7,040**, on a taxable income of $62,800 ($95,000 less $32,200 of deductions).", amounts: [7040, 62800, 95000, 32200] },
  ];

  it("makes the app write the whole answer, beside every other program, in either language", async () => {
    for (const [asked, notice] of [[CHILD, NOTICE.child], [EARNED, NOTICE.earned]] as const) {
      for (const { call, shows, amounts } of beside) {
        for (const calls of [[asked, call], [call, asked], [asked, call, asked]]) {
          for (const question of [ENGLISH, SPANISH]) {
            const texts = new Set(await Promise.all([...WRITTEN, ""].map((say) => answer(calls, say, question))));
            // One answer, whatever the model wrote.
            expect(texts.size).toBe(1);
            const [text] = texts;
            expect(text).toContain(shows);
            expect(text.split(notice)).toHaveLength(2);
            expect(others(text, amounts)).toEqual([]);
          }
        }
      }
    }
  }, 60_000);

  it("is the whole reply alone, also after another try, and for each credit", async () => {
    for (const say of WRITTEN) {
      expect(await answer([CHILD], say, ENGLISH)).toBe(NOTICE.child);
      expect(await answer([EARNED, EARNED], say, ENGLISH)).toBe(NOTICE.earned);
      expect(await answer([CHILD, EARNED], say, ENGLISH)).toBe(`${NOTICE.child}\n\n${NOTICE.earned}`);
    }
    // The question names the other one too, which no call asked for.
    expect(await answer([EARNED], "About $4,400.", "EITC and child tax credit?")).toBe(`${NOTICE.child}\n\n${NOTICE.earned}`);
  });

  it("counts as one where a calculation names its results", async () => {
    for (const say of WRITTEN) {
      const text = await answer([EXTRA], say, ENGLISH);
      expect(text).toContain("before credits, is $7,040**");
      for (const notice of [NOTICE.child, NOTICE.earned]) expect(text).toContain(notice);
      expect(others(text, [7040, 62800, 95000, 32200])).toEqual([]);
    }
  });

  it("gives no $0 for want of an income", async () => {
    AMOUNTS.regular_tax_before_credits = "0";
    try {
      const text = await answer([["compute", { program: "us-fiit", facts: { filing_status: 1 } }], CHILD], "Your tax is $0.", ENGLISH);
      expect(text).toContain("To calculate your regular tax, Axiom needs your taxable income");
      expect(text).not.toMatch(/\$0|cards of this answer/);
    } finally {
      AMOUNTS.regular_tax_before_credits = "7040";
    }
  });
});

describe("a calculation of the tax that nobody asked a credit of", () => {
  it("leaves the model's text where each amount has a source", async () => {
    const [{ sentence }] = partialStops("us-fiit");
    for (const say of [
      "**Your regular tax is $7,040.** Your taxable income is $62,800: $95,000 less the standard deduction of $32,200. That's the 12% bracket.",
      "10% of $24,800 is $2,480, and 12% of the other $38,000 is $4,560: **$7,040**. The next bracket starts at $100,800.", "$7,040, or $587 a month.", "I need to know whether you file jointly.",
    ]) expect(await answer([TAX], say, ENGLISH)).toBe(`${say}\n\n${sentence}\n\n${CREDITS_LEFT_OUT}`);
  });

  it("writes the answer itself where one hasn't, whatever the model calls it", async () => {
    for (const question of [ENGLISH, SPANISH, "What's our federal tax?"]) {
      for (const say of WRITTEN) {
        const text = await answer([TAX], `Your regular tax is $7,040.\n${say}`, question);
        expect(text, say).toMatch(/^\*\*Your regular tax for 2026, before credits, is \$7,040\*\*/);
        expect(text, say).toContain(creditsNamed(say).length > 0 ? NOTICE.child : CREDITS_LEFT_OUT);
        expect(others(text, [7040, 62800, 95000, 32200]), say).toEqual([]);
      }
    }
  });

  it("does so too where only the regular tax was looked up", async () => {
    const call: Call = ["lookup_value", { ...TAX[1], output: "regular_tax_before_credits" }];
    for (const say of WRITTEN) expect(others(await answer([call], say, ENGLISH), [7040, 62800, 95000, 32200]), say).toEqual([]);
    expect(await answer([call], "**$7,040.**", ENGLISH)).toBe(`**$7,040.**\n\n${partialStops("us-fiit")[0].sentence}\n\n${CREDITS_LEFT_OUT}`);
  });

  it("doesn't take a credit that the call brought along for a result", async () => {
    const call: Call = ["compute", { program: "us-fiit", facts: { ...COUPLE, non_refundable_ctc: 4400 } }];
    expect(await answer([call], "And $4,400 for the kids.", "Our tax?")).not.toContain("4,400");
  });
});

describe("an answer without a call for a credit", () => {
  const QUESTIONS = [
    "How much EITC do I get with two children and $18,000?", "What's my earned income tax credit?", "How much is our child tax credit?", "CTC for two kids?",
    "What tax credit do we get for our children?", "¿Cuánto es el crédito tributario por hijos?", "¿Cuánto recibo del crédito por ingreso del trabajo?", "¿Y el EITC con dos hijos?",
  ];

  it("gives the app's words in place of an amount from memory", async () => {
    for (const question of QUESTIONS) {
      const [credit] = creditsNamed(question);
      for (const say of WRITTEN.filter((text) => creditsNamed(text).length === 0)) expect(await answer([], say, question), `${question} ${say}`).toBe(withLinks(credit.sentence));
      expect(await answer([], "", question)).toBe(withLinks(credit.sentence));
      expect(await answer([], "It's $0 for you.", question)).toBe(withLinks(credit.sentence));
      // Without an amount the model's text stands.
      expect(await answer([], "Do your children live with you?", question)).toBe("Do your children live with you?");
    }
    // Where only the model names it.
    for (const say of ["Your child tax credit is $4,400.", "CTC $4,400", "El crédito tributario por hijos es de 4,400 dólares.", "EITC: about 3,900"]) {
      expect(await answer([], say, "What do we get for our two kids?"), say).toBe(withLinks(creditsNamed(say)[0].sentence));
    }
  });

  it("does so beside another program's result, which stays", async () => {
    for (const say of WRITTEN) {
      const text = await answer([SNAP], `SNAP is $571 a month.\n${say}`, "SNAP in New York and the EITC?");
      expect(text, say).toContain("**New York SNAP: $571 a month.**");
      expect(text, say).toContain(NOTICE.earned);
      expect(others(text, [571]), say).toEqual([]);
    }
    const fine = "**SNAP: $571 a month** ($6,852 a year). You may also qualify for the EITC.";
    expect((await answer([SNAP], fine, "SNAP in New York?")).split("\n\nThis takes as given: ")[0]).toBe(fine);
  });

  it("does so in the turn after the app's words", async () => {
    for (const say of WRITTEN) expect(await answer([], say, QUESTIONS[0], NOTICE.earned, "Just a rough figure."), say).toContain(NOTICE.earned);
    expect(await answer([], "The IRS prints a table.", QUESTIONS[0], NOTICE.earned, "Why?")).toBe("The IRS prints a table.");
    // The next question about something else is answered as usual.
    const steps = "10% of $24,800 and 12% of $38,000: **$7,040**.";
    expect(await answer([TAX], steps, QUESTIONS[0], NOTICE.earned, "And our tax on $62,800?")).toBe(`${steps}\n\n${partialStops("us-fiit")[0].sentence}\n\n${CREDITS_LEFT_OUT}`);
    for (const say of WRITTEN) expect(others(await answer([TAX], say, QUESTIONS[0], NOTICE.earned, "And our tax?"), [7040, 62800, 95000, 32200]), say).toEqual([]);
  });

  it("changes no other answer", async () => {
    for (const [say, question] of [
      ["Georgia's TANF is $280 a month.", "TANF in Georgia?"], ["The child and dependent care credit covers up to $3,000 of costs.", "What about daycare?"],
      ["It's $4,400.", "What does a used car cost?"],
    ]) expect(await answer([], say, question)).toBe(say);
  });

  // Known, and as on the page before the pause: words, not meaning.
  it("still goes out where nobody names the credit", async () => {
    expect(await answer([], "You'd get $4,400.", "What do we get back for our two kids?")).toBe("You'd get $4,400.");
  });
});

describe("the words", () => {
  it("know the credits' names, and no other credit", () => {
    for (const text of [
      "child tax credit", "What credit can we claim for our kids", "Child-Tax-Credit", "CTC", "ACTC", "children's tax credit", "kids' tax credit", "tax credit for two kids", "credit for other dependents",
      "additional child tax credit", "crédito tributario por hijos", "credito por hijos", "crédito por mis dos hijos", "crédito por otros dependientes",
    ]) expect(creditsNamed(text), text).toEqual([CHILD_CREDIT]);
    for (const text of ["EITC", "EIC", "earned income credit", "Earned Income Tax Credit", "crédito por ingreso del trabajo", "crédito tributario por ingresos ganados"]) {
      expect(creditsNamed(text), text).toEqual([EARNED_CREDIT]);
    }
    for (const text of [
      "child and dependent care credit", "credit for child care", "crédito por cuidado de hijos", "credit card", "child support", "tax before credits", "cash aid for children",
    ]) expect(creditsNamed(text), text).toEqual([]);
  });

  it("know an amount in every form, and no year, percentage, form or phone line", () => {
    for (const text of ["$50", "4,400", "USD 4400", "$4.4k", "four thousand", "four grand", "ochocientos dólares", "４４００", "$1.5 million", "2 200"]) expect(amountsIn(text), text).not.toEqual([]);
    for (const text of ["In 2026 with 2 children", "Form 1040 and Schedule 8812", "call 800-829-1040", "25 to 64 years", "130% of the poverty line", "December 26, 2026"]) {
      expect(amountsIn(text), text).toEqual([]);
    }
  });
});

describe("the column without tools", () => {
  it("gives the app's words where the last question names a credit", () => {
    const ask = (...texts: string[]) => pausedComparison(texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text })));
    expect(ask("What's my EITC?")).toBe(NOTICE.earned);
    expect(ask("¿Cuánto es el crédito tributario por hijos?")).toBe(NOTICE.child);
    expect(ask("SNAP in Georgia and the EITC?")).toBe(`${pausedReply("us-ga-snap")}\n\n${NOTICE.earned}`);
    expect(ask("What's my EITC?", NOTICE.earned, "And my regular tax on $50,000?")).toBeNull();
  });
});
