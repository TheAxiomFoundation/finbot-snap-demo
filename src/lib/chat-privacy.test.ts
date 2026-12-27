import { readFileSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import fc from "fast-check";
import posthog from "posthog-js";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { fetchCitation } from "./citations";
import { EngineError, runCompiled } from "./engine";
import * as grounding from "./grounding";
import * as pausedAnswer from "./paused-answer";
import * as serverLog from "./server-log";
import type { ChatTurn } from "./snap-household";
import { createTools, tools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("./engine")>()), runCompiled: vi.fn() }));
vi.mock("./citations", async (importOriginal) => ({ ...(await importOriginal<typeof import("./citations")>()), fetchCitation: vi.fn() }));
vi.mock("posthog-js", () => ({ default: { init: vi.fn() } }));

const recordingConsole = () => ({
  log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  debug: vi.fn(), trace: vi.fn(), table: vi.fn(),
});

// Execute the actual Next modules with their dependencies substituted. This
// avoids a DOM/test-renderer dependency and resolves the app's @/ aliases.
function loadSource<T>(file: string, modules: Record<string, unknown>, console: ReturnType<typeof recordingConsole>): T {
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

const loadRoute = (file: string, model: MockLanguageModelV1, serverConsole: ReturnType<typeof recordingConsole>) =>
  loadSource<{ POST: (request: Request) => Promise<Response> }>(file, {
    ai, "@/lib/model": { FINBOT_MODEL_NAME: "offline-test", finbotModel: () => model }, "@/lib/copy": {},
    "@/lib/prefetch": { prefetchSection: () => null }, "@/lib/prompts": { buildSystemPrompt: () => "offline test" },
    "@/lib/rate-limit": { enforceRateLimit: () => null }, "@/lib/tools": { createTools: () => tools },
    "@/lib/grounding": grounding, "@/lib/paused-answer": pausedAnswer, "@/lib/server-log": serverLog,
  }, serverConsole).POST;

/** Silences this process's console. The function returned gives its calls. */
function spiedConsole() {
  const methods = (["log", "info", "warn", "error", "debug", "trace"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  return () => {
    const calls = methods.flatMap((method) => method.mock.calls as unknown[][]);
    methods.forEach((method) => method.mockRestore());
    return calls;
  };
}

/** Console calls in full, each with all its arguments, but without the number of
 *  milliseconds. */
const withoutTimes = (calls: unknown[][]) => calls.map((call) => call.map((part) => (typeof part === "string" ? part.replace(/\b\d+ms\b/g, "Nms") : part)));

/** Console calls as the console would print them, in full: an error object
 *  shows everything it carries. */
const printed = (calls: unknown[]) => inspect(calls, { depth: null, maxArrayLength: null, maxStringLength: null });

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
    const serverConsole = recordingConsole();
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
    }, serverConsole);
    const response = await POST(new Request("http://localhost/api/chat", {
      method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "Compute my estimate." }] }),
    }));
    const body = await response.text();
    const errorPart = body.split("\n").find((line) => line.startsWith("3:"));
    expect(errorPart).toBeDefined();
    const message = JSON.parse(errorPart!.slice(2)) as string;
    expect(message).toContain("AI_InvalidToolArgumentsError");
    expect(message).toContain(JSON.stringify(facts));
    expect(repair).toHaveBeenCalledOnce();
    expect(serverConsole.warn.mock.calls).toContainEqual(["[finbot:tool-repair] compute: AI_InvalidToolArgumentsError"]);
    expect(serverConsole.error.mock.calls).toEqual([
      ["[finbot:tool-repair] compute repair failed:", "Error"], ["[finbot] streamText error:", "AI_InvalidToolArgumentsError"],
    ]);
    expect(printed(Object.values(serverConsole).flatMap((method) => method.mock.calls))).not.toMatch(/1373|household|income|estimate/);

    const clientConsole = recordingConsole();
    chatErrorHandler(clientConsole)(new Error(message));
    for (const method of Object.values(clientConsole)) expect(method).not.toHaveBeenCalled();
  });

  it("keeps the chat out of the server log when the model's provider fails, or a figure has no source", async () => {
    // The error carries the whole request, and its text may quote it.
    const content = "I earn $1,373 a month.";
    const failure = new ai.APICallError({
      message: `Invalid input: ${content}`, url: "https://example.com", statusCode: 400, isRetryable: false,
      requestBodyValues: { messages: [{ role: "user", content }] }, responseBody: content,
    });
    expect(printed([failure])).toContain("requestBodyValues");
    /** Every console call of the request, whole. */
    const linesOf = async (route: "chat" | "raw", model: MockLanguageModelV1) => {
      const calls = spiedConsole();
      const serverConsole = recordingConsole();
      const response = await loadRoute(`app/api/${route}/route.ts`, model, serverConsole)(new Request("http://localhost/api", {
        method: "POST", body: JSON.stringify({ messages: [{ role: "user", content }] }),
      }));
      await response.text();
      return withoutTimes([...calls(), ...Object.values(serverConsole).flatMap((method) => method.mock.calls)]);
    };
    const failing = new MockLanguageModelV1({ doStream: async () => { throw failure; }, doGenerate: async () => { throw failure; } });
    expect(await linesOf("chat", failing)).toEqual([["[finbot] streamText error:", "AI_APICallError 400"]]);
    expect(await linesOf("raw", failing)).toEqual([["[finbot] /api/raw failed:", "AI_APICallError 400"]]);
    const answered = new MockLanguageModelV1({
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: "text-delta", textDelta: "That is about $98,765." },
          { type: "finish", finishReason: "stop", usage: { promptTokens: 4_321, completionTokens: 8_642 } },
        ]),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    expect(await linesOf("chat", answered)).toEqual([["[finbot:timing] step 1 text Nms (total Nms)"], ["[finbot:grounding] ungrounded figures: 1"]]);
  });

  /** A tool's result, and every console call that it made, whole. */
  async function logged(name: "compute" | "lookup_value", args: object, chat?: ChatTurn[]) {
    const calls = spiedConsole();
    const result = await (createTools(undefined, chat)[name].execute as unknown as (args: object, options: object) => Promise<Record<string, unknown>>)(args, { toolCallId: "t", messages: [] });
    return { result, lines: withoutTimes(calls()) };
  }

  it("names the tool and the program for a refusal, and nothing that tells one refusal from another", async () => {
    const [NY, CO] = ["us-ny-snap", "us-co-snap"];
    const { facts } = answers(NY);
    const refusals: Array<[kind: string, args: { program: string; facts?: object; members?: object[] }, chat?: ChatTurn[]]> = [
      ["member_cannot_get_snap", { program: NY, facts: { ...facts, household_size: 2, household_member_ineligible_to_participate_in_snap: true }, members: [{}, {}] }],
      ["student_facts_missing", { program: NY, facts, members: [{ facts: { enrolled_in_college_or_university_degree_program: true } }] }],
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
        const { result, lines } = await logged(name, name === "compute" ? args : { ...args, output: "snap_benefit" }, chat);
        expect(result.kind, `${name} ${kind}`).toBe(kind);
        expect(lines, `${name} ${kind}`).toEqual([[`[finbot:tool-error] ${name} ${args.program}`]]);
      }
      // Nor as the name of an error.
      expect(serverLog.forLog(Object.assign(new Error("x"), { kind })), kind).toBe("Error");
    }
  });

  it("keeps a household's facts out of the server log when the engine fails or the call is wrong, and gives no length of a result", async () => {
    const [program, facts] = ["us-fiit", { taxable_income: 1373 }];
    for (const [name, args] of [["compute", { program, facts }], ["lookup_value", { program, facts, output: "regular_tax_before_credits" }]] as const) {
      const refused = [`[finbot:tool-error] ${name} ${program}`];
      for (const message of ["no arm matches 1373", "missing input `x` for entity `1373`"]) {
        vi.mocked(runCompiled).mockRejectedValue(new EngineError(message));
        expect((await logged(name, args)).lines, message).toEqual([refused, [`[finbot] ${name} failed:`, "engine_error", "program:", program]]);
      }
      vi.mocked(runCompiled).mockRejectedValue(new EngineError("parameter `x` has no value for key `1373` at 2026-01-01"));
      expect((await logged(name, args)).lines).toEqual([refused]);
    }
    expect((await logged("compute", { program, facts: { ...facts, no_such_input: "1373" } })).lines).toEqual([["[finbot:tool-error] compute us-fiit"]]);
    expect((await logged("lookup_value", { program, facts, output: "1373" })).lines).toEqual([["[finbot:tool-error] lookup_value us-fiit"]]);
    expect((await logged("compute", { program: "1373", facts })).lines).toEqual([["[finbot:tool-error] compute"]]);
    vi.mocked(runCompiled).mockImplementation(mockRun());
    const { result, lines } = await logged("compute", { program: "us-ny-snap", facts: answers("us-ny-snap").facts });
    expect(result).toHaveProperty("outputs");
    expect(lines).toEqual([["[finbot:timing] tool compute Nms"]]);
  });

  it("doesn't say which check failed where the answer goes on, nor the text of a failed citation", async () => {
    // The run for an adult's age fails, after the one for the unstated age.
    vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
      if (request.dataset.inputs.some((i) => i.name.endsWith("#input.member_age") && Number(i.value.value) > 0)) throw new Error("rent $2846");
      const response = await mockRun()(slug, request);
      const rule = "snap_member_general_work_requirement_exempt";
      for (const result of response.results) if (result.entity_id === "person:1") result.trace = { [rule]: { kind: "judgment", name: rule, outcome: "holds", dependencies: [] } };
      return response;
    });
    const { result, lines } = await logged("compute", { program: "us-ny-snap", facts: answers("us-ny-snap").facts, members: [{}] });
    expect(result).toHaveProperty("outputs");
    expect(lines).toEqual([["[finbot:timing] tool compute Nms"], ["[finbot] secondary check failed:", "us-ny-snap"]]);
    vi.mocked(fetchCitation).mockRejectedValue(new Error("rent $2846"));
    const calls = spiedConsole();
    const cited = (tools.fetch_citation.execute as unknown as (args: object, options: object) => Promise<object>)({ legal_id: "us:statutes/7/2017/a" }, { toolCallId: "t", messages: [] });
    await expect(cited).rejects.toThrow("rent $2846");
    expect(calls()).toEqual([["[finbot] fetch_citation failed:", "Error"]]);
  });

  it("answers a request that can't be read itself, so that the framework doesn't print it", async () => {
    const fail = async () => { throw new Error("rent $2846"); };
    const model = new MockLanguageModelV1({ doStream: fail, doGenerate: fail });
    for (const route of ["chat", "raw"]) {
      for (const body of ['{"messages":[{"role":"user","content":Rent $2846}]}', "Rent $2846", "", "null", "{}", '{"messages":"Rent $2846"}', '{"messages":["Rent $2846",null]}', '{"messages":[{"role":"Rent $2846"}]}']) {
        const calls = spiedConsole();
        const serverConsole = recordingConsole();
        const response = await loadRoute(`app/api/${route}/route.ts`, model, serverConsole)(new Request("http://localhost/api", { method: "POST", body }));
        const text = await response.text();
        const lines = [...calls(), ...Object.values(serverConsole).flatMap((method) => method.mock.calls)];
        expect(printed(lines), body).not.toMatch(/2846|rent/i);
        if (body === "" || /^Rent|:Rent/.test(body)) {
          expect(response.status, body).toBe(400);
          expect(JSON.parse(text)).toEqual({ error: "Something went wrong with this request. Please reload the page and ask again." });
          expect(lines).toEqual([[`[finbot] /api/${route} failed:`, "SyntaxError"]]);
        }
      }
    }
  });

  it("names an error only from a fixed list, with an HTTP status, and the last of several tries once", () => {
    const failure = (fields: object) => Object.assign(new Error("I earn $1,373"), fields);
    const last = failure({ name: "AI_APICallError", statusCode: 503 });
    expect(serverLog.forLog(failure({ name: "AI_RetryError", lastError: last }))).toBe("AI_RetryError AI_APICallError 503");
    expect(serverLog.forLog(new EngineError("I earn $1,373"))).toBe("engine_error");
    const circular = failure({ name: "AI_RetryError" }) as Error & { lastError?: unknown };
    circular.lastError = circular;
    expect(serverLog.forLog(circular)).toBe("AI_RetryError AI_RetryError");
    for (const fields of [{ kind: "I earn 1373" }, { name: "I earn 1373" }, { kind: { earn: 1373 } }, { statusCode: 1373 }, { statusCode: "137" }, { statusCode: 137.3 }, { statusCode: -137 }, { lastError: "I earn 1373" }]) {
      expect(serverLog.forLog(failure(fields)), JSON.stringify(fields)).toBe("Error");
    }
    for (const unknown of ["I earn $1,373", { message: "I earn $1,373" }, null, undefined]) expect(serverLog.forLog(unknown)).toBe("Error");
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
