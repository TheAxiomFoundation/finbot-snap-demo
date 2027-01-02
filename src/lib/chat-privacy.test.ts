import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as ai from "ai";
import { convertArrayToReadableStream, MockLanguageModelV1 } from "ai/test";
import fc from "fast-check";
import posthog from "posthog-js";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import * as answeringRoutes from "./answering";
import { EngineError, runCompiled } from "./engine";
import * as grounding from "./grounding";
import * as payPeriods from "./pay-periods";
import * as pausedAnswer from "./paused-answer";
import * as prefetch from "./prefetch";
import * as prompts from "./prompts";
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
    "@/lib/grounding": grounding,
    "@/lib/pay-periods": payPeriods, "@/lib/paused-answer": pausedAnswer, "@/lib/answering": answeringRoutes,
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
      "@/lib/pay-periods": payPeriods,
      "@/lib/paused-answer": pausedAnswer,
      "@/lib/answering": answeringRoutes,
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
    expect(calls).toEqual([]);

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
  const post = (route: "chat" | "raw", model: MockLanguageModelV1, body: string | ReadableStream) => written(async () => {
    const response = await loadRoute(route, model)(new Request("http://localhost/api", { method: "POST", body, duplex: "half" } as RequestInit));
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
      ["energy_aid_missing", { program: "us-ca-snap", facts: { ...answers("us-ca-snap").facts, household_size: 1, snap_member_is_elderly_or_disabled: true }, members: [{ facts: { member_age: 70, member_is_us_citizen: true } }] }],
      ["fact_missing", { program: NY, facts, members: [{ facts: { member_age: 40, member_weekly_wages: 1373 } }] }],
      ["snap_not_determined", { program: CO, facts: answers(CO).facts }],
      ["not_boolean_input", { program: NY, facts, members: [{ facts: { member_is_refugee: "1373" } }] }],
      ["program_paused", { program: "us-ga-snap", facts: { household_size: 3 } }],
    ];
    for (const [kind, args, chat] of refusals) {
      const run = mockRun(kind === "snap_not_determined" ? (rule) => (rule === "snap_eligible" ? "not_holds" : passing(rule)) : passing);
      const HEATING = "#input.household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
      vi.mocked(runCompiled).mockImplementation(async (slug, request) => {
        // The calculation with the allowance, or with the month's earnings, gives something else than the one without it.
        if (kind === "fact_missing" && request.dataset.inputs.some((i) => i.name.endsWith("#input.snap_gross_monthly_earned_income") && Number(i.value.value) > 0)) throw new EngineError("1373");
        if (kind === "energy_aid_missing" && request.dataset.inputs.some((i) => i.name.endsWith(HEATING) && i.value.value === true)) throw new EngineError("1373");
        return run(slug, request);
      });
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

  it("holds nothing when something of ours fails, and the answer to the page is as before", async () => {
    // Facts in every error. The provider's carries the whole request.
    const content = "I earn $1,373 a month.";
    const failure = new ai.APICallError({
      message: `Invalid input: ${content}`, url: "https://example.com", statusCode: 400, isRetryable: false,
      requestBodyValues: { messages: [{ role: "user", content }] }, responseBody: content,
    });
    const failing = new MockLanguageModelV1({ doStream: async () => { throw failure; }, doGenerate: async () => { throw failure; } });
    const inTheMiddle = new MockLanguageModelV1({
      doStream: async () => ({
        stream: convertArrayToReadableStream<Part>([{ type: "text-delta", textDelta: "You " }, { type: "error", error: failure }]),
        rawCall: { rawPrompt: null, rawSettings: {} },
      }),
    });
    for (const model of [failing, inTheMiddle]) {
      const { result, calls } = await post("chat", model, asking(content));
      expect(result.text).toContain(`3:${JSON.stringify(`AI_APICallError: Invalid input: ${content}`)}`);
      expect(calls).toEqual([]);
    }
    const raw = await post("raw", failing, asking(content));
    expect([raw.result.status, JSON.parse(raw.result.text)]).toEqual([500, { error: `Invalid input: ${content}` }]);
    expect(raw.calls).toEqual([]);
    for (const error of [
      new EngineError("no arm matches 1373"), new EngineError("missing input `x` for entity `1373`"),
      new TypeError("fetch failed"), new Error("could not parse engine output: 1373"),
    ]) {
      vi.mocked(runCompiled).mockRejectedValue(error);
      for (const [name, args] of [["compute", { program: "us-fiit", facts: { adjusted_gross_income: "100k" } }], ["lookup_value", { program: "us-fiit", output: "regular_tax_before_credits" }]] as const) {
        const { result, calls } = await use(name, args);
        expect(result.error, name).toBe(`calculation failed: ${error.message}`);
        expect(calls, name).toEqual([]);
      }
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
    const corpus = [async () => new Response("rent 2846", { status: 503 }), async () => new Response("rent 2846"), async () => { throw new TypeError("rent 2846"); }];
    for (const [i, answer] of corpus.entries()) {
      const legal_id = `us:regulations/7-cfr/273/${[9, 10, 24][i]}`;
      vi.stubGlobal("fetch", vi.fn(answer));
      const cite = tools.fetch_citation.execute as unknown as (args: object, options: object) => Promise<object>;
      const { result, calls } = await written(() => cite({ legal_id }, { toolCallId: "t", messages: [] }));
      expect(fetch).toHaveBeenCalled();
      expect(result).toMatchObject({ resolved: false, resolution: "unavailable" });
      expect(calls).toEqual([]);
    }
  });

  it("holds nothing when an answer breaks off in the middle, on the provider's side or the reader's", async () => {
    const words = ["You ", "earn ", "$1,373 ", "a ", "month."];
    const broken = new ai.APICallError({
      message: "Lost: I earn $1,373 a month.", url: "https://example.com", statusCode: 500, isRetryable: false,
      requestBodyValues: { messages: ["I earn $1,373 a month."] }, responseBody: "I earn $1,373 a month.",
    });
    /** One word after the other. After `most` words the connection breaks. */
    const slowly = (most = Infinity) => {
      let sent = 0;
      return new MockLanguageModelV1({
        doStream: async () => ({
          stream: new ReadableStream<Part>({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 5));
              if (sent >= most) return controller.error(broken);
              if (sent < words.length) return controller.enqueue({ type: "text-delta", textDelta: words[sent++] });
              controller.enqueue({ type: "finish", finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1 } });
              controller.close();
            },
          }),
          rawCall: { rawPrompt: null, rawSettings: {} },
        }),
      });
    };
    const lost = await post("chat", slowly(2), asking("I earn $1,373 a month."));
    expect(lost.result.text).toContain('0:"You "');
    expect(lost.result.text).toContain('3:"AI_APICallError: Lost: I earn $1,373 a month."');
    expect(lost.calls).toEqual([]);
    const left = await written(async () => {
      const response = await loadRoute("chat", slowly())(new Request("http://localhost/api", { method: "POST", body: asking("I earn $1,373 a month.") }));
      const reader = response.body!.getReader();
      const first = await reader.read();
      await reader.cancel();
      // Longer than the rest of the answer takes.
      await new Promise((resolve) => setTimeout(resolve, 200));
      return first.done;
    });
    expect(left).toEqual({ result: false, calls: [] });
  });

  it("holds nothing when only the check beside a calculation fails, which depends on the household", async () => {
    // Colorado asks about the person when the benefit is $0, New York when nobody is said to be barred.
    let failed = false;
    const personCheckFails = (benefit: string): typeof runCompiled => async (slug, request) => {
      const amounts = request.queries.map((query) => query.outputs.find((key) => /(^|#)snap_benefit$/.test(key)));
      if (request.mode === "fast" && !amounts.some(Boolean)) { failed = true; throw new TypeError("fetch failed"); }
      const response = await mockRun()(slug, request);
      for (const [i, key] of amounts.entries()) {
        if (key) response.results[i].outputs[key] = { kind: "scalar", name: "snap_benefit", id: key, dtype: "decimal", value: { kind: "decimal", value: benefit } };
      }
      return response;
    };
    const one = { program: CO, facts: answers(CO).facts, members: [{ facts: { member_age: 36 } }] };
    const two = { program: NY, facts: { ...facts, household_size: 2 }, members: [{}, {}] };
    const barred = { ...two, facts: { ...two.facts, household_member_ineligible_to_participate_in_snap: true } };
    for (const [benefit, args, asks] of [["80", one, false], ["0", one, true], ["80", two, true], ["80", barred, false]] as const) {
      vi.mocked(runCompiled).mockImplementation(personCheckFails(benefit));
      for (const name of ["compute", "lookup_value"] as const) {
        failed = false;
        const { result, calls } = await use(name, name === "compute" ? args : { ...args, output: "snap_benefit" });
        expect(failed, JSON.stringify([name, benefit, args])).toBe(asks);
        if (asks) expect(result.error).toBe("calculation failed: fetch failed");
        expect(calls).toEqual([]);
      }
    }
    vi.mocked(runCompiled).mockImplementation(mockRun());
  });

  it("holds nothing about a request that can't be read or breaks off, and the framework gets no error to print", async () => {
    const refused = { error: "Something went wrong with this request. Please reload the page and ask again." };
    const start = new TextEncoder().encode('{"messages":[{"role":"user","content":"Rent $2846');
    const interrupted = () => new ReadableStream({
      start: (controller) => controller.enqueue(start), pull: (controller) => controller.error(new DOMException("Rent $2846", "AbortError")),
    });
    for (const route of ["chat", "raw"] as const) {
      for (const body of ['{"messages":[{"role":"user","content":Rent $2846}]}', "Rent $2846", ""]) {
        const { result, calls } = await post(route, modelOf(), body);
        expect([result.status, JSON.parse(result.text)], body).toEqual([400, refused]);
        expect(calls, body).toEqual([]);
      }
      const { result, calls } = await post(route, modelOf(), interrupted());
      expect([result.status, JSON.parse(result.text)]).toEqual([500, refused]);
      expect(calls).toEqual([]);
      for (const body of ["null", "{}", '{"messages":"Rent $2846"}', '{"messages":["Rent $2846",null]}', '{"messages":[{"role":"Rent $2846"}]}']) {
        expect((await post(route, modelOf(), body)).calls, body).toEqual([]);
      }
    }
  });

  it("isn't written by anything in src/", () => {
    const root = path.resolve(__dirname, "..");
    const writing = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      // The word at all, except in the page's sentence on PostHog.
      .filter((file) => /\bconsole\b(?! recording is)|\bprocess\s*\.\s*(stdout|stderr|emitWarning)\b/.test(readFileSync(path.join(root, file), "utf8")));
    expect(writing).toEqual([]);
  });
});
