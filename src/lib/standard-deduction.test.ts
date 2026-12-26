import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { noAmountsFor } from "./amount-years";
import { getCatalog } from "./catalog";
import { answerStream, type ToolOutcome } from "./paused-answer";
import { pausedReply } from "./paused-programs";
import type { ChatTurn } from "./snap-household";
import { inSpanish } from "./spanish";
import { deductionAnswer, deductionIn } from "./standard-deduction";

const ANSWER = deductionAnswer(getCatalog().amounts);
const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));

/** What the visitor reads, from the results of the tools and the model's text. */
async function shown(turns: ChatTurn[], says: string, outcomes: ToolOutcome[] = []): Promise<string> {
  const parts = [
    ...outcomes.map((o) => ({ type: "tool-result", ...o })), ...(outcomes.length > 0 ? [{ type: "step-finish", finishReason: "tool-calls" }] : []),
    { type: "text-delta", textDelta: says }, { type: "step-finish", finishReason: "stop" }, { type: "finish" },
  ];
  const stream = answerStream(turns)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const reader = convertArrayToReadableStream<object>(parts).pipeThrough(stream).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    if (value.type === "text-delta") text += value.textDelta;
  }
}

describe("the answer on the standard deduction", () => {
  it("gives every amount of the IRS for 2026, and what it's without", () => {
    // Written out here, not read from the catalogue.
    expect(ANSWER).toBe(
      "**The federal standard deduction for 2026:**\n\n" +
      "- Single: $16,100\n- Married filing separately: $16,100\n- Head of household: $24,150\n- Married filing jointly, or a qualifying surviving spouse: $32,200\n\n" +
      "These amounts are without the additions for age and blindness. Somebody who is 65 or older gets $2,050 more, and somebody who is blind gets $2,050 more as well. " +
      "For somebody who is married or a surviving spouse, each addition is $1,650, and on a joint return both spouses can have them.\n\n" +
      "Somebody who can be claimed as a dependent, or who files separately while the spouse itemizes, may get less. " +
      "A State's income tax can have its own amounts. Source: IRS, Rev. Proc. 2025-32."
    );
  });

  it("comes whatever the model writes, and an amount of the model's own doesn't", async () => {
    for (const says of ["It's $16,100.", "For a single person over 65 it's $18,150.", "It's $15,750.", "I can't calculate the standard deduction.", ""]) {
      for (const question of ["What's the standard deduction for 2026?", "I'm 67 and single. What's my standard deduction?"]) expect(await shown(chat(question), says), says).toBe(ANSWER);
    }
    expect(await shown(chat("¿Cuánto es la deducción estándar?"), "Es de $15,750.")).toBe(inSpanish(ANSWER));
  });

  it("comes for an amount in a later turn, or where the question only names it", async () => {
    const first = ["What's the standard deduction?", ANSWER] as const;
    expect(await shown(chat(...first, "And if I'm 70?"), "Then your standard deduction is $18,150.")).toBe(ANSWER);
    expect(await shown(chat(...first, "And what is it for?"), "It lowers the income that is taxed.")).toBe("It lowers the income that is taxed.");
    expect(await shown(chat(...first, "And the top tax rate?"), "It's 37% above $640,600.")).toBe("It's 37% above $640,600.");
    const should = chat("Should I itemize or take the standard deduction?");
    expect(await shown(should, "Itemize if your deductions add up to more than $15,000.")).toBe(ANSWER);
    expect(await shown(should, "Take the larger deduction.")).toBe("Take the larger deduction.");
  });

  it("isn't given for a later year", async () => {
    for (const says of ["It's $16,100.", "I don't know yet."]) expect(await shown(chat("What's the standard deduction for 2027?"), says)).toBe(noAmountsFor(2027));
  });

  it("leaves an answer with a calculation as it is, and stands below a stopped program's reply", async () => {
    const question = chat("I'm single and earned $60,000. What's the standard deduction, and my tax?");
    const tax: ToolOutcome = {
      toolName: "lookup_value", args: { program: "us-fiit", output: "regular_tax_before_credits" }, result: { program: "us-fiit", name: "regular_tax_before_credits", value: 5020 },
    };
    expect(await shown(question, "Your regular tax is $5,020.", [tax])).toBe("Your regular tax is $5,020.");
    const refused: ToolOutcome = { toolName: "compute", args: { program: "us-ks-tanf" }, result: { error: pausedReply("us-ks-tanf"), kind: "program_paused", program: "us-ks-tanf" } };
    expect(await shown(chat("What's the standard deduction? And TANF in Kansas?"), "$303", [refused])).toBe(`${pausedReply("us-ks-tanf")}\n\n${ANSWER}`);
  });
});

describe("the question for it", () => {
  it("is recognised in English and Spanish", () => {
    for (const text of [
      "What's the standard deduction for 2026?", "How much is the standard deduction if I'm single?", "standard deduction 2026", "Standard deduction for a married couple over 65?",
      "What is the 2026 federal standard deduction for a head of household?", "And the standard deduction?", "which standard deduction do I get", "How big is the std deduction?",
      "¿Cuánto es la deducción estándar?", "¿Cuál es la deducción estándar para casados en 2026?", "Deducción estándar 2026",
    ]) expect(deductionIn(chat(text)), text).toBe("asks");
  });

  it("isn't one for the tax or the income after it", () => {
    for (const text of [
      "How does the standard deduction work?", "I'm single, earned $60,000 and take the standard deduction. What's my tax?", "What's my tax after the standard deduction?",
      "My standard deduction is $16,100, what's my tax on $60,000?", "What is my taxable income with the standard deduction?", "¿Cuánto impuesto pago con la deducción estándar?",
    ]) expect(deductionIn(chat(text)), text).toBe("names");
    for (const text of ["What's my EITC?", "How much is the senior deduction?", "$0"]) expect(deductionIn(chat(text)), text).toBeNull();
    expect(deductionIn([])).toBeNull();
  });

  it("isn't SNAP's standard deduction", () => {
    expect(deductionIn(chat("How much is the SNAP standard deduction?"), true)).toBeNull();
    expect(deductionIn(chat("SNAP in Colorado?", "How many people are you?", "3. What's the standard deduction?"), true)).toBeNull();
    expect(deductionIn(chat("SNAP in Colorado?", "How many people are you?", "3. And the standard deduction on my tax return?"), true)).toBe("asks");
  });
});
