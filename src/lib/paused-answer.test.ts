import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import * as copy from "./copy";
import { runCompiled } from "./engine";
import * as grounding from "./grounding";
import * as pausedAnswers from "./paused-answer";
import { chatTurns, pausedComparison, pausedInForce, withoutPausedLines, withoutStaleAnswers, type ToolOutcome } from "./paused-answer";
import { PAUSED_PROGRAMS, pausedReply } from "./paused-programs";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
import { AGE_QUESTION, SAVINGS_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const GEORGIA = pausedReply("us-ga-snap");
const ASKED = "How much SNAP would I get in Georgia? We're 3 and I make $1,800 a month.";
const TWO_QUESTIONS = `Axiom needs an answer before it calculates SNAP. ${SAVINGS_QUESTION} ${AGE_QUESTION}`;
const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
const outcome = (program: string, result: object, toolName = "compute"): ToolOutcome => ({ toolName, args: { program }, result });
const TANF = outcome("us-ga-tanf", { outputs: [{ name: "ga_tanf_annual_benefit", value: 3360 }] });
const CREDITS = outcome("us-fiit", { outputs: [{ name: "ctc", value: 4400 }, { name: "eitc", value: 6164 }] });

describe("the paused State in force", () => {
  it.each([
    [["How much SNAP in Georgia?"], ["us-ga-snap"]],
    [["SNAP in N.C.?"], ["us-nc-snap"]],
    [["I live in Tennessee.", "ok", "How much EBT would I get?"], ["us-tn-snap"]],
    // Another program's word, or a code that is also something else, doesn't end it.
    [["How much SNAP in Georgia?", "ok", "I make $1,800 a month before taxes."], ["us-ga-snap"]],
    [["How much SNAP in Georgia?", "ok", "I'm also on Medicaid. I get VA disability and have no ID."], ["us-ga-snap"]],
    [["I moved from New York to Georgia. How much SNAP would I get here?"], ["us-ga-snap"]],
    // Another State does.
    [["How much SNAP in Georgia?", "ok", "What about California?"], []],
    [["I live in New York, my sister in Georgia. SNAP?"], []],
    [["How much SNAP in New York?"], []],
    // The app knew the city.
    [["How much SNAP in Atlanta?", GEORGIA, "And if I earn less?"], ["us-ga-snap"]],
  ])("%j → %j", (texts, slugs) => expect(pausedInForce(chat(...texts))).toEqual(slugs));
});

describe("an answer while a paused State is in force", () => {
  const checked = (text: string, last = ASKED, outcomes: ToolOutcome[] = []) => withoutPausedLines(text, ["us-ga-snap"], last, outcomes);

  it("loses each line on SNAP with an amount or a verdict, and gives the reply once", () => {
    for (const line of [
      "**Estimated SNAP: $485/month.**",
      "SNAP would be about 485 dollars.",
      "- Food stamps: 485 a month",
      "You likely qualify for food stamps.",
      "You likely qualify for SNAP if your savings are under the limit.",
      "**Likely eligible for SNAP.**",
      "Yes, you can get SNAP with that income.",
      // No program named, right after a message about SNAP.
      "You'd get $485/month.",
    ]) {
      expect(checked(line), line).toBe(GEORGIA);
      expect(checked(`${line}\n\n${line}\n\nAnything else?`), line).toBe(`${GEORGIA}\n\nAnything else?`);
      expect(checked(`${GEORGIA}\n\n${line}`), line).toBe(GEORGIA);
    }
  });

  it("keeps every other line as it was", () => {
    for (const text of [
      GEORGIA,
      `${GEORGIA}\n\nI can estimate cash assistance if you like.`,
      "Under 7 CFR 273.5, a student enrolled at least half time is eligible for SNAP only under an exemption.",
      "Do you want to know who is eligible for SNAP?",
    ]) expect(checked(text), text).toBe(text);
    const tax = "I'm a single mom in Georgia on SNAP, two kids. What's my child tax credit on $40,000 wages?";
    for (const text of [
      "**You'd get $4,400** ($2,200 for each child).",
      "EITC $6,164 plus child tax credit $4,400: $10,564.",
      "Your SNAP doesn't change the $4,400.",
    ]) expect(checked(text, tax, [CREDITS]), text).toBe(text);
    const cash = "**Estimated TANF: $280/month** ($3,360 a year).";
    expect(checked(cash, "TANF and SNAP in Georgia?", [TANF])).toBe(cash);
    expect(checked(`${cash}\n\nSNAP would add $785.`, "TANF and SNAP in Georgia?", [TANF])).toBe(`${GEORGIA}\n\n${cash}`);
    // Not right after a message about SNAP.
    expect(checked("Your tax is $4,120.", "What's my federal tax on $60,000?")).toBe("Your tax is $4,120.");
  });

  it("isn't touched when none is in force", () => {
    const text = "**Estimated SNAP: $571/month.** You likely qualify.";
    expect(withoutPausedLines(text, [], "How much SNAP in New York?")).toBe(text);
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
    const { messages, outcomes } = withoutStaleAnswers([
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
    const kept = { type: "tool-call", toolCallId: "b", toolName: "compute", args: { program: "us-ga-tanf" } };
    const { messages } = withoutStaleAnswers([
      { role: "user", content: ASKED },
      { role: "assistant", content: [call] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "compute", result: georgia }] },
      { role: "assistant", content: [{ type: "text", text: "**Estimated SNAP: $485/month.**" }] },
      { role: "user", content: "And TANF?" },
      { role: "assistant", content: [kept] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "b", toolName: "compute", result: TANF.result }] },
    ]);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant", "user", "assistant", "tool"]);
    expect(JSON.stringify(messages)).not.toContain("485");
    expect(messages[1]).toEqual({ role: "assistant", content: GEORGIA });
  });

  it("loses Florida's food stamp amount from the cash program", () => {
    const output = "recurring_monthly_benefit_for_eligible_assistance_group";
    const { messages } = withoutStaleAnswers([
      user("Florida, 3 people"),
      turn("$485 a month", "lookup_value", { program: "us-fl-tca", output }, { program: "us-fl-tca", name: output, value: 485 }),
    ]);
    expect(messages[1].content).toBe(pausedReply("us-fl-snap"));
  });

  it("asks where an amount was calculated without the three facts, but keeps table values", () => {
    const { household_state, facts } = answers("us-ca-snap");
    const open = (args: object) => [
      user("How much CalFresh would we get in California?"),
      turn("**Estimated SNAP: $254/month.**", "compute", { program: "us-ca-snap", ...args }, { program: "us-ca-snap", outputs: [{ name: "snap_benefit", value: 254 }] }),
      user("Per year?"),
      { role: "assistant", content: "$3,048 a year." },
    ];
    const before = withoutStaleAnswers(open({ facts: { household_size: 3 } }));
    expect(JSON.stringify(before.messages)).not.toMatch(/254|3,048/);
    expect(before.messages[1].content).toContain(SAVINGS_QUESTION);
    const after = open({ household_state, facts });
    expect(withoutStaleAnswers(after).messages).toEqual(after);
    // By name or by its legal id.
    for (const output of ["snap_maximum_allotment", "us:policies/usda/snap/fy-2026-cola/maximum-allotments#snap_maximum_allotment"]) {
      const table = [user("What's the maximum SNAP for 3 in California?"), turn("$785 a month.", "lookup_value", { program: "us-ca-snap", output }, { value: 785 })];
      expect(withoutStaleAnswers(table).messages, output).toEqual(table);
    }
  });

  it("keeps everything else as it was", () => {
    const open = [
      user("How much TANF in Georgia?"),
      turn("**Estimated TANF: $280/month.**", "compute", { program: "us-ga-tanf" }, TANF.result as object),
      user("And tax on $40,000?"),
      { role: "assistant", content: "Your tax is $2,650." },
    ];
    expect(withoutStaleAnswers(open).messages).toEqual(open);
    expect(chatTurns(open)).toEqual(chat("How much TANF in Georgia?", "**Estimated TANF: $280/month.**", "And tax on $40,000?", "Your tax is $2,650."));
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
      "@/lib/rate-limit": { enforceRateLimit: () => null },
      "@/lib/model": { FINBOT_MODEL_NAME: "offline-test", REASONING_EFFORT: "low", finbotModel: () => model },
    };
    const exports = {} as { POST: (request: Request) => Promise<Response> };
    runInNewContext(ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, {
      exports, console: quiet, Error, Response, AbortSignal, process: { env: { OPENAI_API_KEY: "offline-test" } },
      require: (name: string) => modules[name],
    }, { filename });
    return async (...texts: string[]) => {
      const messages = chat(...texts).map(({ role, text }) => ({ role, content: text }));
      return exports.POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ messages }) }));
    };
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

  it("send the reply in place of an amount from memory, also in a later turn", async () => {
    expect(await answer([say("**Estimated SNAP: $485/month.** You likely qualify.")], ASKED)).toBe(GEORGIA);
    expect(await answer([say("**Estimated SNAP: $485/month.**")], "SNAP in Georgia for 3?", GEORGIA, "I make $1,800 a month before taxes.")).toBe(GEORGIA);
  });

  it("write the reply themselves once a tool refused, whatever the model writes or leaves out", async () => {
    const refused = callTool("compute", { program: "us-ga-snap", facts: { household_size: 3 } });
    expect(await answer([refused, say("Sorry, I can't help with that one.")], ASKED)).toBe(`${GEORGIA}\n\nSorry, I can't help with that one.`);
    expect(await answer([refused, []], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, say(GEORGIA)], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, say("About $485 a month.")], ASKED)).toBe(GEORGIA);
    // Said once, also when the model writes between the steps.
    expect(await answer([refused, [...say("About $485."), ...refused], say("So $485.")], ASKED)).toBe(GEORGIA);
    // A city: only the tool call names the State.
    expect(await answer([refused, say("About $485 a month.")], "How much SNAP would I get in Atlanta?")).toBe(GEORGIA);
  });

  it("calculate no other State's SNAP for a visitor from a paused one", async () => {
    const { facts } = answers("us-ny-snap");
    const elsewhere = callTool("compute", { program: "us-ny-snap", household_state: "New York", facts });
    expect(await answer([elsewhere, say("**Estimated SNAP: $571/month.**")], `${ASKED} No savings, all healthy.`)).toBe(GEORGIA);
    const table = callTool("lookup_value", { program: "us-co-snap", output: "snap_maximum_allotment", household_state: "Colorado" });
    expect(await answer([table, say("The maximum is $785 a month.")], ASKED)).toBe(GEORGIA);
    expect(runCompiled).not.toHaveBeenCalled();
  });

  it("put the tools' questions as the whole reply, and calculate once they are answered", async () => {
    const question = "How much SNAP would I get in Colorado?";
    const { household_state, facts } = answers("us-co-snap");
    const madeUp = callTool("compute", { program: "us-co-snap", household_state, facts });
    for (const text of ["Roughly $485/month, if you have no savings.", "How old are you?", ""]) {
      expect(await answer([madeUp, say(text)], question)).toBe(TWO_QUESTIONS);
    }
    expect(await answer([madeUp, say("About $485.")], question, TWO_QUESTIONS, "Just estimate")).toBe(TWO_QUESTIONS);
    expect(runCompiled).not.toHaveBeenCalled();
    const result = "**Estimated SNAP: $298/month.**";
    expect(await answer([madeUp, say(result)], question, TWO_QUESTIONS, "None, no.")).toBe(result);
    expect(runCompiled).toHaveBeenCalled();
    // Colorado's "not eligible" isn't shown, whatever the model makes of it.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule))));
    expect(await answer([madeUp, say("You don't qualify: $0.")], question, TWO_QUESTIONS, "None, no.")).toBe(UNDETERMINED["us-co-snap"]);
    vi.mocked(runCompiled).mockImplementation(mockRun());
    // Beside another program's result, before the answer about that.
    const both = [...callTool("lookup_value", { program: "us-co-tanf", output: "co_tanf" }), ...madeUp];
    expect(await answer([both, say("**TANF: $559/month.**")], "SNAP and TANF in Colorado?")).toBe(`${TWO_QUESTIONS}\n\n**TANF: $559/month.**`);
    // No State named, or two.
    expect(await answer([madeUp, []], "How much SNAP would I get?")).toContain(STATE_QUESTION);
    expect(await answer([madeUp, []], "SNAP in Colorado or Utah?")).toContain(STATE_QUESTION);
  });

  it("answer about another program in the same State, and give the reply beside it", async () => {
    const text = "Cash assistance is a separate program.";
    const steps = [[...callTool("compute", { program: "us-ga-tanf" }), ...callTool("lookup_value", { program: "us-ga-snap", output: "snap_benefit" })], say(text)];
    expect(await answer(steps, "TANF and SNAP in Georgia?")).toBe(`${GEORGIA}\n\n${text}`);
  });

  it("stream a chat without SNAP or a paused State piece by piece, and hold the others", async () => {
    const text = "Your tax is $4,120 this year.";
    expect(await pieces([say(text)], "What's my federal tax on $60,000?")).toEqual(text.split(/(?<= )/));
    expect(await pieces([say(text)], "How much SNAP in New York?")).toEqual([text]);
  });

  it("the compare column gives the same reply, without asking the model", async () => {
    for (const slug of Object.keys(PAUSED_PROGRAMS)) {
      const model = modelOf([say("About $485 a month.")]);
      const doGenerate = vi.spyOn(model, "doGenerate");
      const response = await route("raw/route.ts", model)(`How much SNAP would I get in ${PAUSED_PROGRAMS[slug].state}?`);
      expect(await response.json()).toEqual({ text: pausedReply(slug) });
      expect(doGenerate).not.toHaveBeenCalled();
    }
    expect(pausedComparison(chat("I moved from Florida to New York. SNAP?"))).toBeNull();
    expect(pausedComparison(chat("SNAP in Georgia?", GEORGIA, "And my federal tax on $60,000?"))).toBeNull();
    const plain = async (text: string, question: string) => (await route("raw/route.ts", modelOf([say(text)]))(question)).json();
    expect(await plain("About $4,000.", "What's my federal tax on $60,000 in Georgia?")).toEqual({ text: "About $4,000." });
  });
});
