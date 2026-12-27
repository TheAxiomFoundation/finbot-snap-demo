/** The two paused federal credits: what the model and the visitor read about
 *  them. The app adds its notice under the answer where a call asked for one,
 *  and never touches the model's text. That the tools, cards, pages and an open
 *  chat's calculations lose their results is in stopped-results.test.ts. */
import { convertArrayToReadableStream } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { PAUSED_LINE } from "./copy";
import { answerStream, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { CHILD_CREDIT, CREDITS_LEFT_OUT, EARNED_CREDIT, forModel, forVisitor, PAUSED_CREDITS } from "./paused-credits";
import { pausedReply } from "./paused-programs";
import { buildSystemPrompt } from "./prompts";
import type { ChatTurn } from "./snap-household";
import { partialStops } from "./stopped-results";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

type Call = ["compute" | "lookup_value", { program: string } & Record<string, unknown>];
const CHILD: Call = ["lookup_value", { program: "us-fiit", output: "ctc_after_advance_payments" }];
const EARNED: Call = ["lookup_value", { program: "us-fiit", output: "eitc", facts: { adjusted_gross_income: 18000 } }];
const TAX: Call = ["compute", { program: "us-fiit", facts: { filing_status: 1, taxable_income: 62800 } }];
const SNAP: Call = ["compute", { program: "us-ny-snap", ...answers("us-ny-snap") }];
const GEORGIA_SNAP: Call = ["lookup_value", { program: "us-ga-snap", output: "snap_benefit" }];

const tools = createTools();
async function outcome([toolName, args]: Call): Promise<ToolOutcome> {
  return { toolName, args, result: await (tools[toolName].execute as unknown as (args: object, options: object) => Promise<object>)(args, {}) };
}
/** What the visitor reads, piece by piece, where the model makes these calls,
 *  one step each, and then writes `say`. */
async function pieces(calls: Call[], say: string, question = "How much do we get?"): Promise<string[]> {
  const chat: ChatTurn[] = [{ role: "user", text: question }];
  const parts = [
    ...(await Promise.all(calls.map(outcome))).flatMap((o) => [{ type: "tool-result", ...o }, { type: "step-finish", finishReason: "tool-calls" }]),
    ...say.split(/(?<= )/).filter(Boolean).map((textDelta) => ({ type: "text-delta", textDelta })), { type: "step-finish", finishReason: "stop" }, { type: "finish" },
  ];
  const stream = answerStream(chat)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
  const texts: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return texts;
    if (value.type === "text-delta") texts.push(value.textDelta!);
  }
}
const answer = async (...args: Parameters<typeof pieces>) => (await pieces(...args)).join("");

const [CHILD_NOTICE, EARNED_NOTICE] = PAUSED_CREDITS.map(({ sentence }) => forVisitor([sentence])[0]);
const [SHORT_NOTICE] = forVisitor([CREDITS_LEFT_OUT]);
const ABOVE = "If the answer above names an amount for one of them, it doesn't come from Axiom's rules and may be wrong.";
/** What a model may write. It all stays. */
const WRITTEN = [
  "You'd get $4,400 for your two kids.", "| Credit | Amount |\n|---|---|\n| Children | $4,400 |", "Recibirían cuatro mil cuatrocientos dólares.",
  "I can't give you an amount for that.", "Does your child's credit file show the $300 loan?", "The federal minimum wage is $7.25 an hour.",
];

describe("the notice", () => {
  it("has the year's limits from the release, as the IRS prints them", () => {
    // IRS Rev. Proc. 2025-32 and irs.gov, for tax year 2026.
    for (const words of ["For 2026", "$2,200", "under 17", "$500", "$200,000", "$400,000", "$1,700"]) expect(CHILD_NOTICE).toContain(words);
    for (const words of [
      "For 2026", "$664 without children", "$4,427 with one child", "$7,316 with two", "$8,231 with three or more", "$10,860 without children or $23,890 with children",
      "$18,140 or $31,160", "$12,200", "25 to 64 years old at the end of the year; on a joint return it's enough if one of you is",
    ]) expect(EARNED_NOTICE).toContain(words);
    // The text gives one year for all of them: the yearly ones, and those that
    // the law set in 2018 without a yearly change.
    const { tax_numbers } = getCatalog();
    expect([...new Set(Object.values(tax_numbers).map(({ from }) => from.slice(0, 4)))].sort()).toEqual(["2018", "2026"]);
    for (const [name, { values }] of Object.entries(tax_numbers)) if (/phaseout_amounts/.test(name)) expect(new Set(values.slice(1)).size, name).toBe(1);
    // Either spouse's age is enough: the release reads it so too.
    const who = getProgram("us-fiit")!.outputs.find(({ name }) => name === "eitc_demographic_eligible");
    expect(JSON.stringify(who)).toContain('"slot":"childless_taxpayer_or_spouse_age_eligible_for_eitc","value":true');
  });

  it("says that there is no amount, why, and that one in the answer isn't Axiom's", () => {
    for (const notice of [CHILD_NOTICE, EARNED_NOTICE, SHORT_NOTICE]) {
      expect(notice).toMatch(/^\*\*Paused for now: amounts of the child tax credit and the earned income tax credit\.\*\* /);
      expect(notice).toContain(ABOVE);
      for (const fact of ["Social Security number", "other credits", "income from investments", "denied you a credit before"]) expect(notice).toContain(fact);
    }
    expect(PAUSED_LINE).toMatch(/^Paused for now: amounts of the child tax credit and the earned income tax credit\. .* doesn't come from Axiom's rules\.$/);
  });

  it("links the IRS's own tools", () => {
    expect(CHILD_NOTICE).toContain("[online tool](https://www.irs.gov/help/ita/does-my-childdependent-qualify-for-the-child-tax-credit-or-the-credit-for-other-dependents)");
    expect(EARNED_NOTICE).toContain("[EITC Assistant](https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit/use-the-eitc-assistant)");
  });

  it("covers every result of the two credits, and leaves the regular tax", () => {
    const covered = PAUSED_CREDITS.flatMap(({ outputs }) => outputs);
    expect(getProgram("us-fiit")!.outputs.map(({ name }) => name).filter((name) => /ctc|eitc|child_tax/.test(name) && !covered.includes(name))).toEqual([]);
    expect(covered.filter((name) => !/ctc|eitc|credits/.test(name))).toEqual([]);
  });
});

describe("under an answer", () => {
  it("stands once, below the model's own text, where a call asked for a credit", async () => {
    for (const say of WRITTEN) {
      expect(await answer([CHILD], say)).toBe(`${say}\n\n${CHILD_NOTICE}`);
      expect(await answer([EARNED, EARNED], say)).toBe(`${say}\n\n${EARNED_NOTICE}`);
      expect(await answer([CHILD, ["compute", { program: "us-fiit", extra_outputs: ["ctc_maximum_before_phaseout"] }]], say))
        .toBe([say, partialStops("us-fiit")[0].sentence, CHILD_NOTICE].join("\n\n"));
    }
    expect(await answer([CHILD], "")).toBe(CHILD_NOTICE);
    // One notice for both credits, with the limits of each.
    const both = await answer([CHILD, EARNED], "Both are paused.");
    expect(both).toBe(`Both are paused.\n\n${CHILD_NOTICE}\n\n${EARNED_CREDIT.limits}`);
    expect(both.split(ABOVE)).toHaveLength(2);
  });

  it("comes after a text that has gone out piece by piece, as before", async () => {
    const say = "Your two kids may bring you a credit.";
    expect(await pieces([EARNED], say)).toEqual([...say.split(/(?<= )/), `\n\n${EARNED_NOTICE}`]);
  });

  it("is short where a calculation of the tax left the credits out and no call asked for one", async () => {
    for (const say of ["**Your regular tax is $7,040.** That's 10% of $24,800 and 12% of $38,000.", ...WRITTEN]) {
      expect(await answer([TAX], say)).toBe([say, partialStops("us-fiit")[0].sentence, SHORT_NOTICE].join("\n\n"));
    }
    expect(SHORT_NOTICE).not.toMatch(/\$|\d/);
  });

  it("stands beside every other program's answer, which stays as it was", async () => {
    const say = "**Estimated SNAP: $571/month.** Your EITC could be about $4,400.";
    const [before] = (await answer([SNAP], say, "SNAP in New York?")).split("\n\nThis takes as given: ");
    expect(before).toBe(say);
    const text = await answer([SNAP, EARNED], say, "SNAP in New York, and the EITC?");
    expect(text.startsWith(`${say}\n\nThis takes as given: `)).toBe(true);
    expect(text.endsWith(`\n\n${EARNED_NOTICE}`)).toBe(true);
    // A paused State's reply stands above the text, as without the credit.
    expect(await answer([GEORGIA_SNAP, EARNED], "SNAP is about $485.\nThe EITC is separate.", "SNAP in Georgia, and the EITC?"))
      .toBe(`${pausedReply("us-ga-snap")}\n\nThe EITC is separate.\n\n${EARNED_NOTICE}`);
  });

  // Known: then only the line beside the input field says so (Chat.tsx).
  it("is missing where no call was made: words bring nothing", async () => {
    for (const question of ["What's my EITC?", "¿Cuánto es el crédito tributario por hijos?", "Hello"]) for (const say of WRITTEN) expect(await answer([], say, question)).toBe(say);
  });
});

describe("what the model reads", () => {
  const limits = Object.values(getCatalog().tax_numbers).flatMap(({ values }) => values).filter((value) => value >= 100)
    .flatMap((value) => [`${value}`, value.toLocaleString("en-US")]);
  const held = (text: string) => limits.filter((limit) => new RegExp(`(?<![\\d,.])${limit}(?![\\d,]*\\d)`).test(text));

  it("has none of the limits, so that it can't multiply one", async () => {
    expect(held(CHILD_NOTICE)).toContain("2,200");
    for (const { sentence } of PAUSED_CREDITS) expect(sentence).not.toMatch(/\d|\$/);
    const run = (tool: { execute?: unknown }, args: object) => (tool.execute as (args: object, options: object) => Promise<object>)(args, {});
    for (const [name, text] of Object.entries({
      child: JSON.stringify((await outcome(CHILD)).result), earned: JSON.stringify((await outcome(EARNED)).result), tax: JSON.stringify(((await outcome(TAX)).result as { not_calculated: unknown }).not_calculated),
      described: JSON.stringify((await run(tools.describe_program, { program: "us-fiit" }) as { not_calculated: unknown }).not_calculated),
      prompt: buildSystemPrompt().split("NOT CALCULATED")[1].split("\n\nTool sequence")[0],
    })) expect(held(text), name).toEqual([]);
  });

  it("the notice under an earlier answer comes back without them", () => {
    const say = "You'd get $4,400.";
    for (const [notice, short] of [
      [CHILD_NOTICE, CREDITS_LEFT_OUT], [EARNED_NOTICE, CREDITS_LEFT_OUT], [`${CHILD_NOTICE}\n\n${EARNED_CREDIT.limits}`, CREDITS_LEFT_OUT], [SHORT_NOTICE, CREDITS_LEFT_OUT],
    ]) {
      const text = `${say}\n\n${notice}`;
      const message = { role: "assistant", content: text, parts: [{ type: "text", text }] };
      const read = `${say}\n\n${short}`;
      expect(forModel(text)).toBe(read);
      expect(withoutPausedResults([message]).messages).toEqual([{ role: "assistant", content: read, parts: [{ type: "text", text: read }] }]);
    }
    for (const text of ["Your regular tax is $5,752.", CHILD_CREDIT.sentence]) expect(forModel(text)).toBe(text);
  });

  it("is told to make the call in every case, and to name no amount", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("call lookup_value once for us-fiit, output `ctc_after_advance_payments` or `eitc`, without facts");
    expect(prompt).toContain("Name no amount, maximum, income limit or refund for these credits yourself");
  });
});
