import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import fc from "fast-check";
import posthog from "posthog-js";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { EngineError, runCompiled } from "./engine";
import * as grounding from "./grounding";
import * as pausedAnswer from "./paused-answer";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
import * as serverLog from "./server-log";
import type { ChatTurn } from "./snap-household";
import { createTools, tools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("./engine")>()), runCompiled: vi.fn() }));
vi.mock("posthog-js", () => ({ default: { init: vi.fn() } }));

const recordingConsole = () => ({
  log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  debug: vi.fn(), trace: vi.fn(), table: vi.fn(),
});

// Execute the actual Next modules with their dependencies substituted. This
// avoids a DOM/test-renderer dependency and resolves the app's @/ aliases.
function loadSource<T>(file: string, modules: Record<string, unknown>, console: object): T {
  const filename = path.resolve(__dirname, "..", file);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: filename,
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, console, Error, Response, AbortSignal,
    process: { env: { OPENAI_API_KEY: "offline-test" } },
    require(name: string) {
      if (!(name in modules)) throw new Error(`Unmocked dependency: ${name}`);
      return modules[name];
    },
  }, { filename });
  return exports as T;
}

const loadRoute = (route: "chat" | "raw", model: MockLanguageModelV1) =>
  loadSource<{ POST: (request: Request) => Promise<Response> }>(`app/api/${route}/route.ts`, {
    ai, "@/lib/model": { FINBOT_MODEL_NAME: "offline-test", finbotModel: () => model }, "@/lib/copy": {},
    "@/lib/prefetch": prefetch, "@/lib/prompts": prompts, "@/lib/tools": { createTools },
    "@/lib/rate-limit": { enforceRateLimit: () => null },
    "@/lib/grounding": grounding, "@/lib/paused-answer": pausedAnswer, "@/lib/server-log": serverLog,
  }, console).POST;

const METHODS = [
  "log", "info", "warn", "error", "debug", "trace", "table", "dir", "dirxml", "assert", "count", "countReset", "group", "groupCollapsed", "groupEnd",
  "time", "timeEnd", "timeLog", "clear",
] as const;
/** What `run` gives, with everything that this process wrote meanwhile: every
 *  call of every console method and both streams, whole and in order. */
async function written<T>(run: () => Promise<T>): Promise<{ result: T; calls: unknown[][] }> {
  const calls: unknown[][] = [];
  const spies = [
    ...METHODS.map((method) => vi.spyOn(console, method as "log").mockImplementation((...args: unknown[]) => void calls.push([method, ...args]))),
    ...[process.stdout, process.stderr].map((stream) => vi.spyOn(stream, "write").mockImplementation((text) => calls.push(["write", text]) > 0)),
  ];
  try {
    return { result: await run(), calls };
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

function chatErrorHandler(console: ReturnType<typeof recordingConsole>) {
  let options: { onError?: (error: Error) => void } | undefined;
  const stop = new Error("captured useChat options");
  const { Chat } = loadSource<{ Chat: () => unknown }>("components/Chat.tsx", {
    "@ai-sdk/react": { useChat(value: typeof options) { options = value; throw stop; } },
    "react": {}, "react/jsx-runtime": {},
    "@/lib/copy": {}, "@/lib/starters": {}, "@/lib/chat-launch": { isFramed: () => false },
    "./AssistantTurn": {}, "./MarkdownText": {}, "./RunningPill": {},
  }, console);
  expect(() => Chat()).toThrow(stop);
  return (error: Error) => options?.onError?.(error);
}

afterEach(() => vi.unstubAllGlobals());

/** The five lines that the server may write (server-log.ts). */
const [ENGINE, CALCULATION, ANSWER, REQUEST] = [
  "the engine returned an error", "a calculation failed before the engine answered, or in our own code",
  "an answer broke off, at the model's provider or in our own code", "a request failed in our own code",
].map((line) => ["error", `[finbot] ${line}`]);
/** Each line comes at most once a minute, so each test starts a minute later. */
let clock = Date.now();
const aMinuteLater = () => vi.setSystemTime((clock += 60_000));
beforeEach(() => void aMinuteLater());
afterAll(() => void vi.useRealTimers());

describe("conversation privacy", () => {
  it("explicitly disables PostHog console recording, overriding remote settings", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {});
    await import("../instrumentation-client");
    expect(posthog.init).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      enable_recording_console_log: false,
    }));
  });

  it("pins PostHog network body and header capture off in the client config", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {});
    await import("../instrumentation-client");
    expect(posthog.init).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      session_recording: expect.objectContaining({ recordBody: false, recordHeaders: false }),
    }));
  });

  it("keeps bodies and headers out of replays even when the project enables network capture", async () => {
    // posthog-js's own merge of local and remote network options (#35). The
    // dashboard turning body and header capture on must not reach replays.
    vi.resetModules();
    vi.mocked(posthog.init).mockClear();
    vi.stubGlobal("window", {});
    await import("../instrumentation-client");
    const { buildNetworkRequestOptions } = await import("posthog-js/lib/src/extensions/replay/external/config");
    const config = vi.mocked(posthog.init).mock.calls[0]?.[1];
    expect(config).toBeDefined();
    const remote = { recordBody: true, recordHeaders: true, recordPerformance: true, payloadHostDenyList: [] };
    const merged = buildNetworkRequestOptions(config as Parameters<typeof buildNetworkRequestOptions>[0], remote);
    expect(merged.recordBody).toBe(false);
    expect(merged.recordHeaders).toBe(false);
  });

  it("keeps household facts out of the client console after a failed compute repair", async () => {
    const facts = { household_size: 3, monthly_income: 1373 };
    const repair = vi.fn().mockRejectedValue(new Error("repair failed"));
    const model = new MockLanguageModelV1({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "tool-call", toolCallType: "function", toolCallId: "bad-compute", toolName: "compute", args: JSON.stringify({ program: 123, facts }) },
          { type: "finish", finishReason: "tool-calls", usage: { promptTokens: 1, completionTokens: 1 } },
        ]),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    const { POST } = loadSource<{ POST: (request: Request) => Promise<Response> }>("app/api/chat/route.ts", {
      "ai": { ...ai, generateObject: repair },
      "@/lib/model": { FINBOT_MODEL_NAME: "offline-test", finbotModel: () => model },
      "@/lib/prefetch": { prefetchSection: () => null },
      "@/lib/prompts": { buildSystemPrompt: () => "offline test" },
      "@/lib/rate-limit": { enforceRateLimit: () => null },
      "@/lib/tools": { tools, createTools: () => tools },
      "@/lib/grounding": grounding,
      "@/lib/paused-answer": pausedAnswer,
      "@/lib/server-log": serverLog,
    }, console);
    const { result: body, calls } = await written(async () => (await POST(new Request("http://localhost/api/chat", {
      method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "Compute my estimate." }] }),
    }))).text());
    const errorPart = body.split("\n").find((line) => line.startsWith("3:"));
    expect(errorPart).toBeDefined();
    const message = JSON.parse(errorPart!.slice(2)) as string;
    expect(message).toContain("AI_InvalidToolArgumentsError");
    expect(message).toContain(JSON.stringify(facts));
    expect(repair).toHaveBeenCalledOnce();
    expect(calls).toEqual([ANSWER]);

    const clientConsole = recordingConsole();
    chatErrorHandler(clientConsole)(new Error(message));
    for (const method of Object.values(clientConsole)) expect(method).not.toHaveBeenCalled();
  });

  it("never writes error facts to any client console method, for arbitrary household values", () => {
    const clientConsole = recordingConsole();
    const onError = chatErrorHandler(clientConsole);
    fc.assert(fc.property(
      fc.dictionary(fc.string({ minLength: 1 }), fc.oneof(fc.boolean(), fc.integer(), fc.string())),
      (facts) => {
        onError(new Error(`Invalid arguments for tool compute: ${JSON.stringify({ program: 123, facts })}`));
        for (const method of Object.values(clientConsole)) expect(method).not.toHaveBeenCalled();
      }
    ), { numRuns: 100 });
  });
});

describe("the server log", () => {
  type Part = ai.LanguageModelV1StreamPart;
  const call = (toolName: string, args: object): Part => ({ type: "tool-call", toolCallType: "function", toolCallId: `${toolName}-${JSON.stringify(args).length}`, toolName, args: JSON.stringify(args) });
  /** A model that gives one of these steps after the other. */
  const modelOf = (...steps: Part[][]) => new MockLanguageModelV1({
    doStream: async () => {
      const parts = steps.shift()!;
      const finishReason = parts.some((part) => part.type === "tool-call") ? ("tool-calls" as const) : ("stop" as const);
      return {
        stream: convertArrayToReadableStream<Part>([...parts, { type: "finish", finishReason, usage: { promptTokens: 1, completionTokens: 1 } }]),
        rawCall: { rawPrompt: null, rawSettings: {} },
      };
    },
  });
  const post = (route: "chat" | "raw", model: MockLanguageModelV1, body: string) => written(async () => {
    const response = await loadRoute(route, model)(new Request("http://localhost/api", { method: "POST", body }));
    return { status: response.status, text: await response.text() };
  });
  const asking = (content: string) => JSON.stringify({ messages: [{ role: "user", content }] });
  const use = (name: "compute" | "lookup_value", args: object, chat?: ChatTurn[]) =>
    written(() => (createTools(undefined, chat)[name].execute as unknown as (args: object, options: object) => Promise<Record<string, unknown>>)(args, { toolCallId: "t", messages: [] }));
  const [NY, CO] = ["us-ny-snap", "us-co-snap"];
  const { facts } = answers(NY);
  const student = { enrolled_in_college_or_university_degree_program: true };
  /** The run for an adult's age fails, after the one for the unstated age. */
  const failingAgeCheck: typeof runCompiled = async (slug, request) => {
    if (request.dataset.inputs.some((i) => i.name.endsWith("#input.member_age") && Number(i.value.value) > 0)) throw new EngineError("rent $2846");
    const response = await mockRun()(slug, request);
    const rule = "snap_member_general_work_requirement_exempt";
    for (const result of response.results) if (result.entity_id === "person:1") result.trace = { [rule]: { kind: "judgment", name: rule, outcome: "holds", dependencies: [] } };
    return response;
  };

  it("holds nothing about an answer with refusals, results, a failed check, and a figure without a source", async () => {
    vi.mocked(runCompiled).mockImplementation(failingAgeCheck);
    const everybody = call("compute", { program: NY, facts: { ...facts, household_size: 2, household_member_ineligible_to_participate_in_snap: true }, members: [{}, {}] });
    const lone = call("compute", { program: NY, facts, members: [{ facts: student }] });
    const ordinary = call("compute", { program: NY, facts, members: [{}] });
    const wrong = call("lookup_value", { program: NY, facts, output: "rent_3825" });
    const text: Part = { type: "text-delta", textDelta: "For example, if rent is $3,197, ask your State." };
    // The first refusal holds for the rest of the answer, the second doesn't.
    for (const [first, kind, results] of [[everybody, "member_cannot_get_snap", 0], [lone, "student_facts_missing", 1]] as const) {
      const { result, calls } = await post("chat", modelOf([first], [ordinary, wrong], [text]), asking("How much SNAP in New York City? I get welfare. No savings, nobody is disabled. My rent is $3297."));
      expect(result.text).toContain(`"kind":"${kind}"`);
      expect(result.text.match(/"primary_output":"snap_benefit"/g) ?? []).toHaveLength(results);
      // Where there is a result, the model's own words stay.
      if (results > 0) expect(result.text).toContain('"grounded":false,"invented":[3197]');
      expect(calls, kind).toEqual([]);
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("holds nothing about a refusal, a wrong call, a rule that isn't there, or a result", async () => {
    const refusals: Array<[kind: string, args: { program: string; facts?: object; members?: object[] }, chat?: ChatTurn[]]> = [
      ["member_cannot_get_snap", { program: NY, facts: { ...facts, household_size: 2, household_member_ineligible_to_participate_in_snap: true }, members: [{}, {}] }],
      ["student_facts_missing", { program: NY, facts, members: [{ facts: student }] }],
      ["members_missing", { program: NY, facts: { ...facts, household_size: 3 }, members: [{}, {}] }],
      ["unstated_citizenship", { program: NY, facts, members: [{ facts: { member_is_refugee: true } }] }],
      ["age_contradicts_answer", { program: NY, facts, members: [{ facts: { member_age: 67 } }] }],
      ["household_facts_missing", { program: NY, facts }, [{ role: "user", text: "How much SNAP in New York?" }]],
      ["snap_not_determined", { program: CO, facts: answers(CO).facts }],
      ["not_boolean_input", { program: NY, facts, members: [{ facts: { member_is_refugee: "1373" } }] }],
      ["program_paused", { program: "us-ga-snap", facts: { household_size: 3 } }],
    ];
    for (const [kind, args, chat] of refusals) {
      vi.mocked(runCompiled).mockImplementation(mockRun(kind === "snap_not_determined" ? (rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule)) : passing));
      for (const name of ["compute", "lookup_value"] as const) {
        const { result, calls } = await use(name, name === "compute" ? args : { ...args, output: "snap_benefit" }, chat);
        expect(result.kind, `${name} ${kind}`).toBe(kind);
        expect(calls, `${name} ${kind}`).toEqual([]);
      }
    }
    vi.mocked(runCompiled).mockRejectedValue(new EngineError("parameter `x` has no value for key `1373` at 2026-01-01"));
    for (const args of [{ program: "us-fiit", facts: { taxable_income: 1373 } }, { program: "us-fiit", facts: { no_such_input: "1373" } }, { program: "1373" }]) {
      const { result, calls } = await use("compute", args);
      expect(result).toHaveProperty("error");
      expect(calls).toEqual([]);
    }
    vi.mocked(runCompiled).mockImplementation(failingAgeCheck);
    const { result, calls } = await use("compute", { program: NY, facts, members: [{}] });
    expect(result).toHaveProperty("outputs");
    expect(calls).toEqual([]);
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("holds one fixed line when something of ours fails, at most once a minute", async () => {
    // Facts in every error. The provider's carries the whole request.
    const content = "I earn $1,373 a month.";
    const failure = new ai.APICallError({
      message: `Invalid input: ${content}`, url: "https://example.com", statusCode: 400, isRetryable: false,
      requestBodyValues: { messages: [{ role: "user", content }] }, responseBody: content,
    });
    const failing = () => new MockLanguageModelV1({ doStream: async () => { throw failure; }, doGenerate: async () => { throw failure; } });
    for (const route of ["chat", "raw"] as const) {
      aMinuteLater();
      expect((await post(route, failing(), asking(content))).calls, route).toEqual([ANSWER]);
      expect((await post(route, failing(), asking(content))).calls, route).toEqual([]);
    }
    for (const [error, line] of [
      [new EngineError("no arm matches 1373"), ENGINE], [new EngineError("missing input `x` for entity `1373`"), ENGINE],
      [new TypeError("fetch failed"), CALCULATION], [new Error("could not parse engine output: 1373"), CALCULATION],
    ] as const) {
      vi.mocked(runCompiled).mockRejectedValue(error);
      for (const [name, args] of [["compute", { program: "us-fiit" }], ["lookup_value", { program: "us-fiit", output: "regular_tax_before_credits" }]] as const) {
        aMinuteLater();
        expect((await use(name, args)).calls, `${name} ${error.message}`).toEqual([line]);
        expect((await use(name, args)).calls, `${name} ${error.message}`).toEqual([]);
      }
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("holds nothing about a request that can't be read, and the framework gets no error to print", async () => {
    for (const route of ["chat", "raw"] as const) {
      for (const body of ['{"messages":[{"role":"user","content":Rent $2846}]}', "Rent $2846", ""]) {
        aMinuteLater();
        const { result, calls } = await post(route, modelOf(), body);
        expect(result.status, body).toBe(400);
        expect(JSON.parse(result.text)).toEqual({ error: "Something went wrong with this request. Please reload the page and ask again." });
        expect(calls, body).toEqual([]);
      }
      for (const body of ["null", "{}", '{"messages":"Rent $2846"}', '{"messages":["Rent $2846",null]}', '{"messages":[{"role":"Rent $2846"}]}']) {
        aMinuteLater();
        const { calls } = await post(route, modelOf(), body);
        expect([[], [ANSWER], [REQUEST]], body).toContainEqual(calls);
      }
    }
  });

  it("is written by server-log.ts alone", () => {
    const root = path.resolve(__dirname, "..");
    const writing = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /\bconsole\s*[.[]|\bprocess\.std(out|err)\b/.test(readFileSync(path.join(root, file), "utf8")));
    expect(writing).toEqual([path.join("lib", "server-log.ts")]);
  });
});
