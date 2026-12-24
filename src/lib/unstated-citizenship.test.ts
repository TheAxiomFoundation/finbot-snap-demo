import { generateText } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { describe, expect, it } from "vitest";

import { engineAvailable, numericOutput } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { buildSystemPrompt } from "./prompts";
import { buildRequest, computeProgram, UnstatedCitizenshipError, type Facts } from "./request-builder";
import { createTools } from "./tools";

// A fact about immigration status turned the citizen assumption off and left
// the catalog default, which is true in AZ, CA, CO and NY: a stated refugee
// was sent there as a U.S. citizen. The builder now asks instead.
const CITIZEN = "member_is_us_citizen";
const snap = getCatalog().programs.filter((p) => /-snap$/.test(p.slug));
const options = (slug: string, facts: Facts, members?: Facts[]) => ({
  program: getProgram(slug)!,
  period: "2026-10",
  facts,
  members: members?.map((m) => ({ facts: m })),
});
const build = (...args: Parameters<typeof options>) => buildRequest(options(...args));
/** The question raised, or null when the request was built. */
const question = (...args: Parameters<typeof options>): UnstatedCitizenshipError | null => {
  try {
    build(...args);
    return null;
  } catch (err) {
    if (err instanceof UnstatedCitizenshipError) return err;
    throw err;
  }
};
/** A slot as sent, one value per member. */
const sent = (built: ReturnType<typeof build>, slot = CITIZEN) =>
  Array.from({ length: built.applied.member_count }, (_, i) =>
    built.request.dataset.inputs.find((r) => r.entity_id === `person:${i + 1}` && r.name.endsWith(`#input.${slot}`))?.value.value
  );

describe("a fact about citizenship or immigration without a stated citizenship", () => {
  it("raises the question in every SNAP program, and sends the answer as given", () => {
    expect(snap).toHaveLength(11);
    for (const { slug } of snap) {
      for (const status of ["member_is_refugee", "member_is_asylee", "member_is_lawful_permanent_resident"]) {
        for (const args of [[{}, [{ [status]: true }]], [{ [status]: true }, [{}]], [{ [status]: true }]] as Array<[Facts, Facts[]?]>) {
          expect(question(slug, ...args)?.message, slug).toBe(
            `State ${CITIZEN} for member 1 (true or false). You gave: ${status}=true.`
          );
        }
        for (const answer of [true, false]) {
          for (const built of [
            build(slug, {}, [{ [status]: true, [CITIZEN]: answer }]),
            build(slug, { [CITIZEN]: answer }, [{ [status]: true }]),
            build(slug, { [status]: true, [CITIZEN]: answer }),
          ]) {
            expect(sent(built), slug).toEqual([answer]);
            expect(built.applied.assumed_facts, slug).toBeUndefined();
          }
        }
      }
    }
  });

  it.each<[string, Facts]>([
    ["us-co-snap", { tourist: true, person_is_non_citizen: true }],
    ["us-co-snap", { person_is_noncitizen_national: true, person_is_non_citizen: true }],
    ["us-ny-snap", { member_is_child_of_sponsored_alien: true }],
    ["us-ny-snap", { member_qualifying_quarters: 40 }],
    ["us-nc-snap", { person_is_naturalized_us_citizen: true }],
    ["us-nc-snap", { certificate_of_naturalization_n_550_or_n_570: true, member_is_refugee: true }],
    ["us-ny-snap", { member_is_refugee: 1 }],
    ["us-ny-snap", { member_is_refugee: "yes" }],
    ["us-ny-snap", { member_is_refugee: "false" }],
    ["us-ny-snap", { member_is_refugee: "0" }],
    ["us-ny-snap", { [CITIZEN]: "false" }],
    ["us-ny-snap", { [CITIZEN]: "false", member_is_refugee: true }],
    ["us-co-snap", { sponsored_noncitizen_household: true }],
  ])("asks in %s about %j", (slug, facts) => {
    expect(question(slug, facts)?.members).toHaveLength(1);
  });

  it("raises no question for a false, zero or empty value, or a stated citizenship", () => {
    for (const program of snap) {
      const byDefault = program.inputs.Person.find((s) => s.name === CITIZEN)!.default;
      for (const value of [false, 0, ""]) {
        expect(sent(build(program.slug, {}, [{ member_is_refugee: value }])), program.slug).toEqual([byDefault]);
      }
      for (const answer of [true, false]) expect(sent(build(program.slug, { [CITIZEN]: answer }))).toEqual([answer]);
      expect(sent(build(program.slug, { household_size: 2 }))).toEqual([true, true]);
    }
  });

  it("asks only where the citizen assumption applies", () => {
    expect(question("us-fiit", { certain_noncitizen_exception_applies: true })).toBeNull();
    const ny = getProgram("us-ny-snap")!;
    const withoutSlot = { ...ny, inputs: { ...ny.inputs, Person: ny.inputs.Person.filter((s) => s.name !== CITIZEN) } };
    for (const program of [withoutSlot, { ...ny, slug: "us-ny-other" }]) {
      expect(() => buildRequest({ program, facts: { member_is_refugee: true } })).not.toThrow();
    }
  });

  it("names every listed member the facts reach, and only those still unanswered", () => {
    const own = question("us-ny-snap", {}, [{ member_is_refugee: true }, { member_age: 5 }, { member_is_asylee: true }]);
    expect(own?.message).toBe(
      `State ${CITIZEN} for member 1, member 3 (true or false). You gave: member 1: member_is_refugee=true; member 3: member_is_asylee=true.`
    );
    const shared = { member_is_refugee: true };
    expect(question("us-ny-snap", shared, [{}, { member_is_refugee: false }, {}])?.members.map((m) => m.member)).toEqual([1, 3]);
    expect(question("us-ny-snap", shared, [{ [CITIZEN]: false }, {}])?.members.map((m) => m.member)).toEqual([2]);
    expect(sent(build("us-ny-snap", shared, [{ [CITIZEN]: false }, { [CITIZEN]: true }]))).toEqual([false, true]);
  });

  it("asks about member 1 of a household given only by its size, and takes either answer", async () => {
    const facts = { household_size: 3, member_is_refugee: true };
    expect(question("us-ny-snap", facts)?.members.map((m) => m.member)).toEqual([1]);
    const result = await createTools().compute.execute!({ program: "us-ny-snap", facts }, { toolCallId: "t", messages: [] });
    expect(result).toMatchObject({
      kind: "unstated_citizenship",
      hint: expect.stringContaining("top-level facts describe member 1 only: to state citizenship or status for the other 2"),
    });
    const topLevel = build("us-ny-snap", { ...facts, [CITIZEN]: false });
    expect([sent(topLevel), sent(topLevel, "member_is_refugee")]).toEqual([[false, true, true], [true, false, false]]);
    const each = { member_is_refugee: true, [CITIZEN]: false };
    expect(sent(build("us-ny-snap", { household_size: 3 }, [each, each, each]))).toEqual([false, false, false]);
  });
});

describe("the tools and the prompt", () => {
  it("compute and lookup_value return the question", async () => {
    const tools = createTools();
    const call = { program: "us-ca-snap", members: [{}, { facts: { member_is_refugee: true } }] };
    const context = { toolCallId: "t", messages: [] };
    const asked = {
      kind: "unstated_citizenship",
      slot: CITIZEN,
      members: [{ member: 2, facts: ["member_is_refugee=true"] }],
      hint: expect.stringContaining("in the facts of each member named"),
    };
    expect(await tools.compute.execute!(call, context)).toMatchObject(asked);
    expect(await tools.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)).toMatchObject(asked);
    expect(buildSystemPrompt()).toContain("On an `unstated_citizenship` error");
  });

  it("a tool loop answers the question on its second try", async () => {
    const args = (facts: Facts) => JSON.stringify({ program: "us-ca-snap", period: "2026-10", facts: { household_size: 1 }, members: [{ facts }] });
    const base = { rawCall: { rawPrompt: null, rawSettings: {} }, usage: { promptTokens: 0, completionTokens: 0 } };
    const compute = (facts: Facts) => ({
      ...base,
      finishReason: "tool-calls" as const,
      toolCalls: [{ toolCallType: "function" as const, toolCallId: "call", toolName: "compute", args: args(facts) }],
    });
    const model = new MockLanguageModelV1({
      doGenerate: async ({ prompt }) => {
        const last = JSON.stringify(prompt.at(-1));
        if (prompt.at(-1)!.role !== "tool") return compute({ member_is_refugee: true });
        if (last.includes(`State ${CITIZEN} for member 1`)) return compute({ member_is_refugee: true, [CITIZEN]: false });
        return { ...base, finishReason: "stop", text: "done" };
      },
    });
    const { steps, text } = await generateText({ model, tools: createTools(), maxSteps: 4, prompt: "I am a refugee in California with no income." });
    const results = steps.flatMap((s) => s.toolResults.map((r) => r.result as Record<string, unknown>));
    expect(text).toBe("done");
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ kind: "unstated_citizenship" });
    expect(results[1].kind).not.toBe("unstated_citizenship");
    if (engineAvailable()) expect(numericOutput(results[1] as never, "snap_benefit")).toBe(0);
  }, 30_000);
});

describe.skipIf(!engineAvailable())("real-engine answers", () => {
  it.each(["us-ca-snap", "us-co-snap", "us-ny-snap"])("%s pays a refugee by the citizenship stated", async (slug) => {
    for (const [answer, benefit] of [[false, 0], [true, 298]] as const) {
      const result = await computeProgram(options(slug, { household_size: 1 }, [{ member_is_refugee: true, [CITIZEN]: answer }]));
      expect(numericOutput(result, "snap_benefit")).toBe(benefit);
    }
  }, 30_000);
});
