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
import { EngineError, runCompiled, type ExecutionRequest } from "./engine";
import { FIRST_PAYMENT } from "./first-month";
import * as grounding from "./grounding";
import * as pausedAnswers from "./paused-answer";
import { answerStream, chatTurns, pausedComparison, withoutPausedResults, type ToolOutcome } from "./paused-answer";
import { PAUSED_PROGRAMS, pausedReply } from "./paused-programs";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
import { MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { CITY_QUESTION, SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { UNDETERMINED } from "./snap-undetermined";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const GEORGIA = pausedReply("us-ga-snap");
const ASKED = "How much SNAP would I get in Georgia? We're 3 and I make $1,800 a month.";
const QUESTION = `${SNAP_QUESTION} ${STATE_QUESTION}`;
const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
const outcome = (program: string, result: object, toolName = "compute"): ToolOutcome => ({ toolName, args: { program }, result });
const TANF = outcome("us-ga-tanf", { outputs: [{ name: "ga_tanf_annual_benefit", value: 3360 }] });

/** The text an answer shows, from the parts of its steps. */
async function shown(parts: object[], texts: string[], history: ToolOutcome[] = []): Promise<string> {
  const stream = answerStream(chat(...texts), history)({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
  const reader = convertArrayToReadableStream(parts).pipeThrough(stream).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    if (value.type === "text-delta") text += value.textDelta;
  }
}
const text = (textDelta: string) => ({ type: "text-delta", textDelta });
const result = (program: string, value: object, toolName = "compute", args: object = {}) =>
  [{ type: "tool-result", toolName, args: { program, ...args }, result: value }, { type: "step-finish", finishReason: "tool-calls" }];
const END = [{ type: "step-finish", finishReason: "stop" }, { type: "finish" }];
const NY = "How much SNAP would I get in New York?";

describe("an answer in which a paused State's SNAP was refused", () => {
  const refused = result("us-ga-snap", { error: GEORGIA, kind: "program_paused", program: "us-ga-snap" });

  it("loses the lines with a SNAP word and a dollar amount, and holds the reply once", async () => {
    for (const line of ["**Estimated SNAP: $485/month.**", "Food stamps would be about 485 dollars.", "- EBT: $ 485"]) {
      expect(await shown([...refused, text(`${line}\nAnything else?`), ...END], [ASKED]), line).toBe(`${GEORGIA}\n\nAnything else?`);
      // Also when it was written before the tool was called.
      expect(await shown([text(line), ...refused, ...END], [ASKED]), line).toBe(GEORGIA);
      expect(await shown([...refused, text(`${GEORGIA}\n\n${line}`), ...END], [ASKED]), line).toContain(GEORGIA);
    }
    expect(await shown([...refused, ...END], [ASKED])).toBe(GEORGIA);
    expect(await shown([...refused, text(GEORGIA), ...END], [ASKED])).toBe(GEORGIA);
    expect(await shown([...refused, ...refused, text("Sorry."), ...END], [ASKED])).toBe(`${GEORGIA}\n\nSorry.`);
  });

  it("keeps another program's lines, and another State's SNAP result", async () => {
    const tanf = result("us-ga-tanf", TANF.result as object);
    const cash = "**Estimated TANF: $280/month** ($3,360 a year).\n\nYes, you likely qualify: your SNAP doesn't count.";
    expect(await shown([...tanf, ...refused, text(cash), ...END], ["TANF and SNAP in Georgia?"])).toBe(`${GEORGIA}\n\n${cash}`);
    const both = [...refused, ...result("us-ny-snap", { taken_as_given: { result: "$571", facts: "A" } }), text("**SNAP in New York: $571/month.**"), ...END];
    expect(await shown(both, [NY])).toBe(`${GEORGIA}\n\n**SNAP in New York: $571/month.**\n\nThis takes as given: A. If one of these is wrong, tell me.`);
  });

  it("no other answer is changed", async () => {
    for (const answer of [
      "**You'd get $4,400** ($2,200 for each child). Your SNAP stays at $300.",
      "**Yes, you likely qualify: your SNAP benefits don't count as income for TANF.**",
      "**Estimated SNAP: $485/month.**",
    ]) {
      for (const question of ["I'm in Georgia on SNAP. What's my child tax credit?", ASKED, "Hello"]) expect(await shown([text(answer), ...END], [question])).toBe(answer);
    }
  });
});

describe("the line under a SNAP amount", () => {
  const given = (amount: number, facts: string) => ({ taken_as_given: { result: `$${amount}`, facts } });
  const LINE = "This takes as given: A. If one of these is wrong, tell me.";

  it("stands under every answer with a SNAP result, once for each set of facts", async () => {
    const base = result("us-ny-snap", given(571, "A"));
    expect(await shown([...base, text("**Estimated"), text(" SNAP: $571/month.**"), ...END], [NY])).toBe(`**Estimated SNAP: $571/month.**\n\n${LINE}`);
    expect(await shown([...result("us-ny-snap", given(571, "A"), "lookup_value"), text("$571."), ...END], [NY])).toBe(`$571.\n\n${LINE}`);
    // Whatever the model writes in its place.
    expect(await shown([...base, text("$571. This takes as given: B."), ...END], [NY])).toBe(`$571. This takes as given: B.\n\n${LINE}`);
    expect(await shown([...base, ...result("us-ny-snap", given(646, "B")), text("$571, or $646."), ...END], [NY])).toBe(
      "$571, or $646.\n\n$571 takes as given: A.\n\n$646 takes as given: B. If one of these is wrong, tell me."
    );
    // Cut off after the last tool call.
    expect(await shown([text("I'll look."), ...base, { type: "finish" }], [NY])).toBe(`I'll look.\n\n${LINE}`);
    // No result, no line.
    expect(await shown([...result("us-ny-tanf", { outputs: [] }), text("**TANF: $789.**"), ...END], ["TANF in New York?"])).toBe("**TANF: $789.**");
  });

  it("stands under the sentence on the first payment, which is printed once, also without any text", async () => {
    const first = result("us-ny-snap", { taken_as_given: { ...given(298, "A").taken_as_given, full_month: true } });
    const amount = "**$298**";
    expect(await shown([...first, text(amount), ...END], [NY])).toBe(`${amount}\n\n${FIRST_PAYMENT}\n\n${LINE}`);
    expect(await shown([...first, ...first, text(amount), ...END], [NY])).toBe(`${amount}\n\n${FIRST_PAYMENT}\n\n${LINE}`);
    expect(await shown([...first, ...END], [NY])).toBe(FIRST_PAYMENT);
    // The model wrote it itself, after the calculation or before.
    expect(await shown([...first, text(`${amount} ${FIRST_PAYMENT}`), ...END], [NY])).toBe(`${amount} ${FIRST_PAYMENT}\n\n${LINE}`);
    expect(await shown([text(FIRST_PAYMENT), ...first, text(`\n\n${amount}`), ...END], [NY])).toBe(`${FIRST_PAYMENT}\n\n${amount}\n\n${LINE}`);
  });

  it("a refusal beside a result: only a paused State's, a member's and the question are shown", async () => {
    const amount = result("us-ny-snap", given(571, "A"));
    for (const kind of ["household_facts_missing", "members_missing", "student_facts_missing", "snap_not_determined", "age_contradicts_answer"]) {
      const refusal = result("us-ny-snap", { error: "Refused.", kind, program: "us-ny-snap" });
      const answer = `**$571**\n\n${LINE}`;
      const question = kind === "household_facts_missing";
      expect(await shown([...amount, ...refusal, text("**$571**"), ...END], [NY]), kind).toBe(question ? `Refused.\n\n${answer}` : answer);
      expect(await shown([...refusal, ...amount, text("**$571**"), ...END], [NY]), kind).toBe(answer);
      // An amount from an earlier turn counts too.
      expect(await shown([...refusal, text("It stays at that."), ...END], [NY], [{ toolName: "compute", args: { program: "us-ny-snap" }, result: given(571, "A") }]), kind)
        .toBe(question ? "Refused." : "It stays at that.");
      // Without a result the refusal is the whole reply.
      expect(await shown([...refusal, text("Roughly $485."), ...END], [NY]), kind).toBe("Refused.");
      expect(await shown([text("Roughly $485."), ...refusal, ...END], [NY]), kind).toBe("Refused.");
      const other = result("us-co-snap", given(298, "A"));
      expect(await shown([...other, ...refusal, text("**$298**"), ...END], [NY]), kind).toBe(`Refused.\n\n**$298**\n\n${LINE}`);
    }
    const barred = result("us-ny-snap", { error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: "us-ny-snap" });
    expect(await shown([...amount, ...barred, text("**$571**"), ...END], [NY])).toBe(`${MEMBER_CANNOT_GET_SNAP}\n\n**$571**\n\n${LINE}`);
    expect(await shown([...barred, text("About $400 for the others."), ...END], [NY])).toBe(MEMBER_CANNOT_GET_SNAP);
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
    const { messages, outcomes } = withoutPausedResults([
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
    const { messages } = withoutPausedResults([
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
    const { messages } = withoutPausedResults([
      user("Florida, 3 people"),
      turn("$485 a month", "lookup_value", { program: "us-fl-tca", output }, { program: "us-fl-tca", name: output, value: 485 }),
    ]);
    expect(messages[1].content).toBe(pausedReply("us-fl-snap"));
  });

  it("keeps the results of the other States, however they were calculated", () => {
    const open = [
      user("How much CalFresh would we get in California?"),
      turn("**Estimated SNAP: $254/month.**", "compute", { program: "us-ca-snap", facts: { household_size: 3 } }, { program: "us-ca-snap", outputs: [{ name: "snap_benefit", value: 254 }] }),
      user("Per year?"),
      { role: "assistant", content: "$3,048 a year." },
    ];
    const { messages, outcomes } = withoutPausedResults(open);
    expect(messages).toEqual(open);
    expect(outcomes.some((o) => o.toolName === "compute")).toBe(true);
  });

  it("keeps everything else as it was", () => {
    const open = [
      user("How much TANF in Georgia?"),
      turn("**Estimated TANF: $280/month.**", "compute", { program: "us-ga-tanf" }, TANF.result as object),
      user("And tax on $40,000?"),
      { role: "assistant", content: "Your tax is $2,650." },
    ];
    expect(withoutPausedResults(open).messages).toEqual(open);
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
    const raw = (messages: object[]) => exports.POST(new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ messages }) }));
    return Object.assign(async (...texts: string[]) => raw(chat(...texts).map(({ role, text }) => ({ role, content: text }))), { raw });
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

  it("write the reply themselves once a tool refused, whatever the model writes or leaves out", async () => {
    const refused = callTool("compute", { program: "us-ga-snap", facts: { household_size: 3 } });
    expect(await answer([refused, say("Sorry, I can't help with that one.")], ASKED)).toBe(`${GEORGIA}\n\nSorry, I can't help with that one.`);
    expect(await answer([refused, []], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, say("About $485 a month in SNAP.")], ASKED)).toBe(GEORGIA);
    expect(await answer([refused, []], "How much SNAP would I get in Atlanta?")).toBe(GEORGIA);
  });

  it("put the question as the whole reply, once, then calculate and print what was taken as given", async () => {
    const question = "How much SNAP would I get in Colorado?";
    const madeUp = callTool("compute", { program: "us-co-snap", ...answers("us-co-snap") });
    for (const text of ["Roughly $485/month, if you have no savings.", "How old are you?", ""]) {
      expect(await answer([madeUp, say(text)], question)).toBe(QUESTION);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    const amount = "**Estimated SNAP: $298/month.**";
    for (const reply of ["None, no.", "Just estimate"]) {
      const text = await answer([madeUp, say(amount)], question, QUESTION, reply);
      expect(text).toMatch(/^\*\*Estimated SNAP: \$298\/month\.\*\*\n\nThis takes as given: you live in Colorado, 1 person, .*no earnings, .*savings.*\. If one of these is wrong, tell me\.$/);
    }
    // Colorado's "not eligible" isn't shown, whatever the model makes of it.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule))));
    expect(await answer([madeUp, say("You don't qualify: $0.")], question, QUESTION, "None, no.")).toBe(UNDETERMINED["us-co-snap"]);
    vi.mocked(runCompiled).mockImplementation(mockRun());
    // Beside another program's result, before the answer about that.
    const both = [...callTool("lookup_value", { program: "us-co-tanf", output: "co_tanf" }), ...madeUp];
    expect(await answer([both, say("**TANF: $559/month.**")], "SNAP and TANF in Colorado?")).toBe(`${QUESTION}\n\n**TANF: $559/month.**`);
  });

  it("ask again where the tools wait for an answer, though the chat holds a result", async () => {
    const amount = callTool("compute", { program: "us-ny-snap", ...answers("us-ny-snap") });
    const post = route("chat/route.ts", modelOf([amount, say("")]));
    const earlier = { role: "assistant", content: "**$571**", toolInvocations: [
      { state: "result", toolCallId: "a", toolName: "compute", args: { program: "us-ny-snap" }, result: { program: "us-ny-snap", outputs: [{ name: "snap_benefit", value: 571 }] } },
    ] };
    const ask = async (send: typeof post, messages: object[]) => (await (await send.raw(messages)).text())
      .split("\n").filter((l) => l.startsWith("0:")).map((l) => JSON.parse(l.slice(2)) as string).join("");
    const before = [
      { role: "user", content: "SNAP in New York City? No savings, nobody 60 or disabled." }, earlier,
      { role: "user", content: "What would we get if we moved to Florida?" }, { role: "assistant", content: pausedReply("us-fl-snap") },
      { role: "user", content: "And here, if I earn $200 more?" },
    ];
    expect(await ask(post, before)).toBe(STATE_QUESTION);
    const next = route("chat/route.ts", modelOf([amount, say("**$498**")]));
    expect(await ask(next, [...before, { role: "assistant", content: STATE_QUESTION }, { role: "user", content: "We live here." }])).toMatch(/^\*\*\$498\*\*\n\nThis takes as given: you live in New York City/);
    // A chat that was open before the question existed.
    const open = route("chat/route.ts", modelOf([amount, say("")]));
    expect(await ask(open, [{ role: "user", content: "SNAP in New York City?" }, earlier, { role: "user", content: "And if I earn $200 more?" }])).toBe(`${SNAP_QUESTION} ${CITY_QUESTION}`);
  });

  it("give no amount for the others once a member can't get SNAP, also when the next call leaves the member out", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun((rule, entity) => (/ssn/.test(rule) && entity === "person:2" ? (passing(rule) === "holds" ? "not_holds" : "holds") : passing(rule))));
    const facts = { ...answers("us-ny-snap").facts, household_size: 2 };
    const full = callTool("compute", { program: "us-ny-snap", facts, members: [{}, {}] });
    const without = callTool("compute", { program: "us-ny-snap", facts: { ...facts, household_size: 1 }, members: [{}] });
    expect(await answer([full, without, say("**$298** for you.")], "SNAP in New York? No savings, nobody is disabled.")).toBe(MEMBER_CANNOT_GET_SNAP);
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("calculate a full month where the first is asked for, after every question and refusal as asked", async () => {
    const TOLD = "No savings, nobody is disabled.";
    const firstMonth = (request: ExecutionRequest) =>
      request.dataset.inputs.some((i) => /#input\.(household_initial_month|initial_application_month)$/.test(i.name) && i.value.value === true);
    // One person's amount: $298, and $0 for the first month in New York and California, as on the real engine.
    const engine = (outcome = passing): typeof runCompiled => async (slug, request) => {
      const response = await mockRun(outcome)(slug, request);
      request.queries.forEach((query, i) => {
        const key = query.outputs.find((o) => /(^|#)snap_benefit$/.test(o));
        const value = firstMonth(request) && slug !== "us-co-snap" ? "0" : "298";
        if (key) response.results[i].outputs[key] = { kind: "scalar", name: "snap_benefit", id: key, dtype: "decimal", value: { kind: "decimal", value } };
      });
      return response;
    };
    /** The same, but the full month's calculation fails. */
    const failing = (outcome = passing): typeof runCompiled => async (slug, request) => {
      if (slug.endsWith("-snap") && request.mode === "explain" && !firstMonth(request)) throw new EngineError("axiom-engine 503: ");
      return engine(outcome)(slug, request);
    };
    for (const [program, flag, state] of [
      ["us-ny-snap", "household_initial_month", "New York City"], ["us-ca-snap", "household_initial_month", "California"], ["us-co-snap", "initial_application_month", "Colorado"],
    ] as const) {
      const first = callTool("compute", { program, facts: { ...answers(program).facts, [flag]: true }, members: [{}] });
      const question = `I applied for SNAP in ${state} on December 16. ${TOLD}`;
      vi.mocked(runCompiled).mockClear().mockImplementation(engine());
      const reply = await answer([first, say("**$298.**")], question);
      expect(reply.startsWith(`**$298.**\n\n${FIRST_PAYMENT}\n\nThis takes as given: you live in ${state}, 1 person, `), reply).toBe(true);
      expect(reply).not.toMatch(/initial|application month/);
      // As asked in every check, and the full month last.
      const asked = vi.mocked(runCompiled).mock.calls.map(([, request]) => firstMonth(request));
      expect(asked.length, program).toBeGreaterThan(1);
      expect(asked, program).toEqual(asked.map((_, i) => i < asked.length - 1));
      // An empty last step, and another program's answer.
      expect(await answer([first, say("")], question)).toBe(FIRST_PAYMENT);
      expect(await answer([first, say("**TANF: $559/month.**")], question)).toContain(`**TANF: $559/month.**\n\n${FIRST_PAYMENT}\n\n`);
      // The full month fails: the result as asked, with the sentence under it.
      vi.mocked(runCompiled).mockImplementation(failing());
      const amount = program === "us-co-snap" ? 298 : 0;
      const asLive = await answer([first, say(`**$${amount}.**`)], question);
      expect(asLive.startsWith(`**$${amount}.**\n\n${FIRST_PAYMENT}\n\nThis takes as given: you live in ${state}, 1 person, `), asLive).toBe(true);
      const kept = await createTools(undefined, chat(question)).compute.execute!({ program, facts: { ...answers(program).facts, [flag]: true }, members: [{}] }, { toolCallId: "t", messages: [] });
      expect(kept).toMatchObject({ outputs: expect.arrayContaining([expect.objectContaining({ name: "snap_benefit", value: amount })]), taken_as_given: { result: `$${amount}`, full_month: false } });
      expect(kept).not.toHaveProperty("error");
    }
    const extra_outputs = ["snap_maximum_allotment"];
    const colorado = (facts: object) => callTool("compute", { program: "us-co-snap", facts: { ...facts, initial_application_month: true, application_date: "2026-12-16" }, extra_outputs });
    const tanf = callTool("lookup_value", { program: "us-co-tanf", output: "co_tanf" });
    const facts = { ...answers("us-ny-snap").facts, household_initial_month: true };
    const everybody = callTool("compute", { program: "us-ny-snap", facts: { ...facts, household_size: 2, household_member_ineligible_to_participate_in_snap: true }, members: [{}, {}], extra_outputs });
    const without = callTool("compute", { program: "us-ny-snap", facts, members: [{}] });
    for (const run of [engine, failing]) {
      // Colorado: the question beside another program's answer, and no "not eligible".
      vi.mocked(runCompiled).mockImplementation(run());
      for (const calls of [[...colorado({}), ...tanf], [...tanf, ...colorado({})]]) {
        expect(await answer([calls, say("**TANF: $559/month.**")], "First-month SNAP and TANF in Colorado?")).toBe(`${QUESTION}\n\n**TANF: $559/month.**`);
      }
      // New York: a member who can't get SNAP, and a second call that leaves the member out.
      expect(await answer([everybody, without, say("**$298** for you.")], `First-month SNAP in New York? ${TOLD}`)).toBe(MEMBER_CANNOT_GET_SNAP);
      vi.mocked(runCompiled).mockImplementation(run((rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule))));
      const over = colorado({ ...answers("us-co-snap").facts, snap_countable_earned_income: 2200 });
      expect(await answer([over, say("You don't qualify: $0.")], `First-month SNAP in Colorado? I'm 40, live alone and earn $2,200. ${TOLD}`)).toBe(UNDETERMINED["us-co-snap"]);
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("answer about another program in the same State, and give the reply beside it", async () => {
    const text = "Cash assistance is a separate program.";
    const steps = [[...callTool("compute", { program: "us-ga-tanf" }), ...callTool("lookup_value", { program: "us-ga-snap", output: "snap_benefit" })], say(text)];
    expect(await answer(steps, "TANF and SNAP in Georgia?")).toBe(`${GEORGIA}\n\n${text}`);
  });

  it("stream a chat without SNAP piece by piece, and hold one about SNAP until it's clear that nothing was refused", async () => {
    const text = "Your tax is $4,120 this year.";
    expect(await pieces([say(text)], "What's my federal tax on $60,000 in Georgia?")).toEqual(text.split(/(?<= )/));
    expect(await pieces([say(text)], "How much SNAP in New York?")).toEqual([text]);
  });

  it("the compare column gives the paused State's reply only where the last question names it, without asking the model", async () => {
    for (const slug of Object.keys(PAUSED_PROGRAMS)) {
      const model = modelOf([say("About $485 a month.")]);
      const doGenerate = vi.spyOn(model, "doGenerate");
      const response = await route("raw/route.ts", model)(`How much SNAP would I get in ${PAUSED_PROGRAMS[slug].state}?`);
      expect(await response.json()).toEqual({ text: pausedReply(slug) });
      expect(doGenerate).not.toHaveBeenCalled();
    }
    for (const texts of [
      ["I moved from Florida to New York. SNAP?"], ["SNAP in Georgia?", GEORGIA, "And my federal tax on $60,000?"], ["What's my federal tax on $60,000 in Georgia?"],
    ]) expect(pausedComparison(chat(...texts)), texts.at(-1)).toBeNull();
    const response = await route("raw/route.ts", modelOf([say("About $4,000.")]))("What's my federal tax on $60,000 in Georgia?");
    expect(await response.json()).toEqual({ text: "About $4,000." });
  });
});
