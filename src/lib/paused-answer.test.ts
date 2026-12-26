import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import * as copy from "./copy";
import * as grounding from "./grounding";
import * as pausedAnswers from "./paused-answer";
import { checkedAnswer, pausedTopic, withoutPausedAnswers, type ToolOutcome } from "./paused-answer";
import { PAUSED_PROGRAMS, pausedReply } from "./paused-programs";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(async () => ({
    metadata: { requested_mode: "fast", actual_mode: "fast", fallback_reason: null },
    results: [],
  })),
}));

const GEORGIA = pausedReply("us-ga-snap");
const ASKED = "How much SNAP would I get in Georgia? We're 3 and I make $1,800 a month.";
const outcome = (program: string, result: object, toolName = "compute"): ToolOutcome => ({ toolName, args: { program }, result });
const TANF = outcome("us-ga-tanf", { outputs: [{ name: "ga_tanf_annual_benefit", value: 3360 }] });
const NEW_YORK = outcome("us-ny-snap", { outputs: [{ name: "snap_benefit", value: 571 }] });

describe("whether a chat is about SNAP in a paused State", () => {
  it.each([
    [["How much SNAP in Georgia?"], ["us-ga-snap"]],
    [["food stamps in fl, 2 kids"], ["us-fl-snap"]],
    [["I live in Tennessee.", "How much EBT would I get?"], ["us-tn-snap"]],
    [["How much SNAP in Georgia?", "And if I earn $200 more?"], ["us-ga-snap"]],
    [["I moved from New York to Georgia. How much SNAP would I get here?"], ["us-ga-snap"]],
    [["How much SNAP in Georgia?", "What about California?"], []],
    [["How much SNAP in Georgia?", "What does TANF pay there?"], []],
    [["How much SNAP in Georgia?", "What does TANF pay there?", "And food stamps?"], ["us-ga-snap"]],
    [["How much SNAP in New York?"], []],
    [["What's my federal tax? I live in Georgia."], []],
  ])("%j → %j", (texts, slugs) => expect(pausedTopic(texts)).toEqual(slugs));
});

describe("the check on an answer", () => {
  const withheld = (text: string, userTexts: string[], outcomes: ToolOutcome[] = []) =>
    expect(checkedAnswer(text, { userTexts, outcomes }), text).toBe(GEORGIA);
  const passes = (text: string, userTexts: string[], outcomes: ToolOutcome[] = []) =>
    expect(checkedAnswer(text, { userTexts, outcomes }), text).toBe(text);

  it("withholds an amount or a verdict no other program's result supports", () => {
    for (const text of [
      "**Estimated SNAP: $485/month.**",
      "Roughly 485 dollars, assuming standard deductions.",
      "It comes to about 485 a month.",
      "Income limit for three: $2,888.",
      "**Likely eligible.** Your income is below the limit.",
      "You would probably qualify for food stamps.",
      "Yes, you can get SNAP with that income.",
      `${GEORGIA}\n\nThat said, a family of three often gets about $500.`,
    ]) {
      withheld(text, [ASKED]);
      withheld(text, ["Georgia, 3 people.", "How much SNAP?", "Just estimate."]);
    }
    // Not even with another program's figures at hand.
    withheld("TANF pays $280 a month. SNAP would add $785.", [ASKED], [TANF]);
    withheld("You qualify for TANF ($280 a month). You also qualify for SNAP.", [ASKED], [TANF]);
    withheld("**SNAP: $571/month in New York.**\n\nIn Georgia you would get the same $571.", ["SNAP in New York or Georgia?"], [NEW_YORK]);
  });

  it("withholds the lines that name a paused State when the visitor didn't", () => {
    withheld("Atlanta is in Georgia, where SNAP pays up to $785.", ["How much SNAP would I get in Atlanta?"]);
    withheld("In New York: $571 a month. In Georgia: $550 a month.", ["How much SNAP in New York?"], [NEW_YORK]);
  });

  it("lets everything else through unchanged", () => {
    for (const text of [
      GEORGIA,
      `${GEORGIA}\n\nWith $1,800 a month I can estimate cash assistance if you like.`,
      "Under 7 CFR 273.5, students between 18 and 49 enrolled at least half time qualify only if they meet an exemption.",
      "You wouldn't lose eligibility for that reason unless the State's agency finds it was deliberate.",
    ]) passes(text, [ASKED]);
    passes(`**Estimated TANF: $280/month** ($3,360 a year).\n\nYou're likely eligible.\n\n${GEORGIA}`, [ASKED], [TANF]);
    passes("**Estimated SNAP: $571/month in New York.** You likely qualify for SNAP there.", ["I moved from Georgia to New York. SNAP?"], [NEW_YORK]);
    // Chats that aren't about a paused State aren't touched at all.
    passes("**Estimated SNAP: $571/month.** You likely qualify.", ["How much SNAP in New York?"]);
    passes("Your tax is $4,120.", ["I live in Georgia. What's my federal tax on $60,000?"]);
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
    const { messages, outcomes } = withoutPausedAnswers([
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
    const { messages } = withoutPausedAnswers([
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
    const { messages } = withoutPausedAnswers([
      user("Florida, 3 people"),
      turn("$485 a month", "lookup_value", { program: "us-fl-tca", output }, { program: "us-fl-tca", name: output, value: 485 }),
    ]);
    expect(messages[1].content).toBe(pausedReply("us-fl-snap"));
  });

  it("asks again where an amount was calculated without savings, State and age", () => {
    const { household_state, facts } = answers("us-ca-snap");
    const chat = (args: object) => [
      user("How much CalFresh would we get?"),
      turn("**Estimated SNAP: $254/month.**", "compute", { program: "us-ca-snap", ...args }, { program: "us-ca-snap", outputs: [{ name: "snap_benefit", value: 254 }] }),
      user("Per year?"),
      { role: "assistant", content: "$3,048 a year." },
    ];
    const before = withoutPausedAnswers(chat({ facts: { household_size: 3 } }));
    expect(JSON.stringify(before.messages)).not.toMatch(/254|3,048/);
    expect(before.messages[1].content).toMatch(/^Axiom needs an answer before it calculates SNAP for California\. How much money/);
    const after = chat({ household_state, facts });
    expect(withoutPausedAnswers(after)).toEqual({
      messages: after,
      outcomes: expect.arrayContaining([expect.objectContaining({ toolName: "compute", args: { program: "us-ca-snap", household_state, facts } })]),
    });
  });

  it("keeps everything else as it was", () => {
    const chat = [
      user("How much TANF in Georgia?"),
      turn("**Estimated TANF: $280/month.**", "compute", { program: "us-ga-tanf" }, TANF.result as object),
      user("And tax on $40,000?"),
      { role: "assistant", content: "Your tax is $2,650." },
    ];
    expect(withoutPausedAnswers(chat).messages).toEqual(chat);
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
    return async (...userTexts: string[]) => {
      const messages = userTexts.map((content) => ({ role: "user", content }));
      return exports.POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ messages }) }));
    };
  }
  /** The visible text of a chat answer, one entry per piece sent. */
  async function pieces(model: MockLanguageModelV1, ...userTexts: string[]): Promise<string[]> {
    const body = await (await route("chat/route.ts", model)(...userTexts)).text();
    expect(body).not.toMatch(/^3:/m);
    return body.split("\n").filter((line) => line.startsWith("0:")).map((line) => JSON.parse(line.slice(2)) as string);
  }
  const answer = async (...args: Parameters<typeof pieces>) => (await pieces(...args)).join("");
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("send the reply in place of an amount from memory", async () => {
    expect(await answer(modelOf([say("**Estimated SNAP: $485/month.** You likely qualify.")]), ASKED)).toBe(GEORGIA);
  });

  it("write the reply themselves once a tool refused, whatever the model writes or leaves out", async () => {
    const refused = callTool("compute", { program: "us-ga-snap", facts: { household_size: 3 } });
    expect(await answer(modelOf([refused, say("Sorry, I can't help with that one.")]), ASKED)).toBe(`${GEORGIA}\n\nSorry, I can't help with that one.`);
    expect(await answer(modelOf([refused, []]), ASKED)).toBe(GEORGIA);
    expect(await answer(modelOf([refused, say(GEORGIA)]), ASKED)).toBe(GEORGIA);
    expect(await answer(modelOf([refused, say("About $485 a month.")]), ASKED)).toBe(GEORGIA);
    // A city: only the tool call names the State.
    const elsewhere = callTool("compute", { program: "us-ny-snap", household_state: "Georgia" });
    expect(await answer(modelOf([elsewhere, say("About $485 a month.")]), "How much SNAP would I get in Atlanta?")).toBe(GEORGIA);
    // Said once, also when the model writes between the steps.
    expect(await answer(modelOf([refused, [...say("About $485."), ...refused], say("So $485.")]), ASKED)).toBe(GEORGIA);
  });

  it("answer about another program in the same State, and say the reply beside it", async () => {
    const text = `I can't do SNAP there. Cash assistance is a separate program.`;
    const steps = [[...callTool("compute", { program: "us-ga-tanf" }), ...callTool("lookup_value", { program: "us-ga-snap", output: "snap_benefit" })], say(text)];
    expect(await answer(modelOf(steps), "TANF and SNAP in Georgia?")).toBe(`${GEORGIA}\n\n${text}`);
  });

  it("stream a chat without SNAP or a paused State piece by piece, and hold the others", async () => {
    const text = "Your tax is $4,120 this year.";
    expect(await pieces(modelOf([say(text)]), "What's my federal tax on $60,000?")).toEqual(text.split(/(?<= )/));
    expect(await pieces(modelOf([say(text)]), "How much SNAP in New York?")).toEqual([text]);
  });

  it("the compare column gives the same reply, without asking the model", async () => {
    for (const slug of Object.keys(PAUSED_PROGRAMS)) {
      const model = modelOf([say("About $485 a month.")]);
      const doGenerate = vi.spyOn(model, "doGenerate");
      const response = await route("raw/route.ts", model)(`How much SNAP would I get in ${PAUSED_PROGRAMS[slug].state}?`);
      expect(await response.json()).toEqual({ text: pausedReply(slug) });
      expect(doGenerate).not.toHaveBeenCalled();
    }
    const plain = async (text: string, question: string) => (await route("raw/route.ts", modelOf([say(text)]))(question)).json();
    expect(await plain("In Georgia SNAP pays up to $785.", "How much SNAP would I get in Atlanta?")).toEqual({ text: GEORGIA });
    expect(await plain("About $4,000.", "What's my federal tax on $60,000?")).toEqual({ text: "About $4,000." });
  });
});
