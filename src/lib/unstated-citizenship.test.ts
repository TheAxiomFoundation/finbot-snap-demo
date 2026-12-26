import { generateText } from "ai";
import { MockLanguageModelV1 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { answers, engineAvailable, numericOutput } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { buildSystemPrompt } from "./prompts";
import { buildRequest, computeProgram, NotBooleanInputError, shownValue, UnstatedCitizenshipError, type BuildOptions, type Facts } from "./request-builder";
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

/** The members asked about, in the message's words. */
const asked = (...args: Parameters<typeof options>) => /for (.*) \(true or false\)/.exec(question(...args)?.message ?? "")?.[1];
const compute = (facts: Facts, members?: Facts[]) =>
  createTools().compute.execute!({ program: "us-ny-snap", facts, members: members?.map((m) => ({ facts: m })) }, { toolCallId: "t", messages: [] });

describe("a fact about citizenship or immigration without a stated citizenship", () => {
  it("raises the question in every SNAP program, and sends the answer as given", () => {
    expect(snap).toHaveLength(11);
    for (const { slug } of snap) {
      for (const status of ["member_is_refugee", "member_is_asylee", "member_is_lawful_permanent_resident"]) {
        for (const args of [[{}, [{ [status]: true }]], [{ [status]: true }, [{}]], [{ [status]: true }]] as Array<[Facts, Facts[]?]>) {
          expect(question(slug, ...args)?.message, slug).toBe(
            `State ${CITIZEN} for member 1 (true or false). You gave: ${status}=true (member 1).`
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
    ["us-ny-snap", { member_qualifying_quarters: "40" }],
    ["us-ny-snap", { member_qualifying_quarters: -1 }],
    ["us-nc-snap", { person_is_naturalized_us_citizen: true }],
    ["us-nc-snap", { certificate_of_naturalization_n_550_or_n_570: true, member_is_refugee: true }],
    ["us-co-snap", { sponsored_noncitizen_household: true }],
  ])("asks in %s about %j", (slug, facts) => {
    expect(asked(slug, facts)).toBe("member 1");
  });

  it("raises no question for a false or zero value, or a stated citizenship", () => {
    for (const program of snap) {
      const byDefault = program.inputs.Person.find((s) => s.name === CITIZEN)!.default;
      for (const facts of [{ member_is_refugee: false }, { member_qualifying_quarters: 0 }, { member_qualifying_quarters: "0" }] as Facts[]) {
        expect(sent(build(program.slug, {}, [facts])), program.slug).toEqual([byDefault]);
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
      `State ${CITIZEN} for member 1, member 3 (true or false). You gave: member_is_refugee=true (member 1); member_is_asylee=true (member 3).`
    );
    const shared = { member_is_refugee: true };
    const mixed = Array.from({ length: 11 }, (_, i): Facts => (i % 2 ? { member_is_asylee: true } : shared));
    expect(asked("us-ny-snap", {}, mixed)).toBe(mixed.map((_, i) => `member ${i + 1}`).join(", "));
    expect(asked("us-ny-snap", shared, [{}, { member_is_refugee: false }, {}])).toBe("member 1, member 3");
    expect(asked("us-ny-snap", shared, [{ [CITIZEN]: false }, {}])).toBe("member 2");
    expect(sent(build("us-ny-snap", shared, [{ [CITIZEN]: false }, { [CITIZEN]: true }]))).toEqual([false, true]);
  });

  it("asks about member 1 of a household given only by its size, and takes either answer", async () => {
    const facts = { household_size: 3, member_is_refugee: true };
    expect(asked("us-ny-snap", facts)).toBe("member 1");
    expect(await compute(facts)).toMatchObject({
      kind: "unstated_citizenship",
      hint: expect.stringContaining("top-level facts describe member 1 only: to state citizenship or status for the other 2"),
    });
    expect(question("us-ny-snap", facts, [])?.synthesizedCount).toBe(3);
    expect(await compute({ ...facts, household_size: 1 })).toMatchObject({
      hint: expect.stringMatching(/true or false in the top-level facts\.$/),
    });
    const topLevel = build("us-ny-snap", { ...facts, [CITIZEN]: false });
    expect([sent(topLevel), sent(topLevel, "member_is_refugee")]).toEqual([[false, true, true], [true, false, false]]);
    const each = { member_is_refugee: true, [CITIZEN]: false };
    expect(sent(build("us-ny-snap", { household_size: 3 }, [each, each, each]))).toEqual([false, false, false]);
  });
});

describe("lookups", () => {
  const lookup = (output: string, extra: Partial<BuildOptions> = {}) => () =>
    buildRequest({ ...options("us-nc-snap", {}, [{ person_service_is_national_guard_duty: true }]), outputsOverride: [output], ...extra });
  const limit = "snap_gross_income_limit_130_percent_fpl_48_states_dc";

  it("ask only when an output or a requested member check reads citizenship", () => {
    expect(lookup(limit)).not.toThrow();
    for (const asking of [
      lookup("snap_regular_month_allotment"),
      lookup(limit, { extraOutputs: ["snap_eligible"] }),
      lookup(limit, { memberChecks: ["snap_member_eligible"] }),
    ]) {
      expect(asking).toThrow(UnstatedCitizenshipError);
    }
    const nc = getProgram("us-nc-snap")!;
    const readBy = (read_by?: string[]) => {
      const Person = nc.inputs.Person.map((s) => (s.name === CITIZEN ? { ...s, read_by } : s));
      return { ...nc, inputs: { ...nc.inputs, Person } };
    };
    expect(lookup(limit, { program: readBy(undefined) })).toThrow(UnstatedCitizenshipError);
    expect(lookup("citizen_status_eligible", { program: readBy(undefined) })).not.toThrow();
    // A compute always asks.
    expect(lookup(limit, { program: readBy([]), outputsOverride: undefined })).toThrow(UnstatedCitizenshipError);
  });
});

describe("lookups of one person's value", () => {
  it("don't ask, because only member 1 is read, unless another output needs the answer", () => {
    for (const program of snap) {
      const gates = program.relations.flatMap((r) => r.gate_judgments ?? []);
      const readers = program.inputs.Person.find((s) => s.name === CITIZEN)!.read_by!;
      const lookup = (...outputsOverride: string[]) => () =>
        buildRequest({ ...options(program.slug, {}, [{ [CITIZEN]: true }, { member_is_refugee: true }]), outputsOverride });
      for (const { name, entity } of program.outputs.filter((o) => readers.includes(o.name))) {
        const at = expect(lookup(name), `${program.slug} ${name}`);
        if (entity === "Person" && !gates.includes(name)) at.not.toThrow();
        else at.toThrow(UnstatedCitizenshipError);
      }
      const gate = gates.find((g) => readers.includes(g))!;
      expect(lookup("citizen_status_eligible", gate), program.slug).toThrow(UnstatedCitizenshipError);
    }
  });
});

describe("text or a number in a true/false fact", () => {
  it("is refused in any program, with every such fact and place in one error", () => {
    const members: Facts[] = [{ member_is_refugee: "false" }, { member_is_refugee: "false", member_is_asylee: -1 }];
    expect(() => build("us-ny-snap", { [CITIZEN]: 0 }, members)).toThrow(
      "These facts take true or false, not text or a number: member_is_us_citizen=0 (top-level facts); " +
        'member_is_refugee="false" (member 1, member 2); member_is_asylee=-1 (member 2).'
    );
    for (const value of ["", "0", "yes", "true", 1]) {
      expect(() => build("us-fiit", {}, [{ is_taxpayer: value }]), String(value)).toThrow(NotBooleanInputError);
    }
    // Other slots keep taking numbers and text, and null stays main's.
    expect(() => build("us-ny-snap", { household_size: "2", member_is_refugee: null as never })).not.toThrow();
  });

  it.each<[string, Facts, Facts[] | undefined]>([
    ["a member's own", {}, [{ member_is_refugee: true, [CITIZEN]: "false" }, {}]],
    ["a shared", { member_is_refugee: true, [CITIZEN]: "false" }, [{}, {}]],
    ["a size-only household's", { household_size: 2, member_is_refugee: true, [CITIZEN]: "false" }, undefined],
  ])("%s citizenship: replacing it where the error says clears it", async (_, facts, members) => {
    const place = members && !(CITIZEN in facts) ? "member 1" : "top-level facts";
    expect(await compute(facts, members)).toMatchObject({
      kind: "not_boolean_input",
      given: [{ fact: `${CITIZEN}="false"`, in: [place] }],
      hint: expect.stringContaining("In each place named, replace the value with true or false"),
    });
    const fix = (given: Facts) => (CITIZEN in given ? { ...given, [CITIZEN]: false } : given);
    const retried = build("us-ny-snap", fix(facts), members?.map(fix));
    expect([sent(retried)[0], sent(retried, "member_is_refugee")[0]]).toEqual([false, true]);
  });

  it("cuts a shown value after 80 characters, but tells long values apart", () => {
    // The quotation marks count.
    expect([78, 79].map((n) => shownValue("x".repeat(n)))).toEqual([`"${"x".repeat(78)}"`, `"${"x".repeat(79)}…`]);
    const cut = `member_is_refugee="${"x".repeat(79)}…`;
    expect(() => build("us-ny-snap", {}, ["a", "b"].map((end) => ({ member_is_refugee: "x".repeat(90) + end })))).toThrow(
      `number: ${cut} (member 1); ${cut} (member 2).`
    );
  });

  it("keeps errors and their log line short for long values", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const long = "x".repeat(100_000);
    for (const facts of [{ member_is_refugee: long }, { member_qualifying_quarters: long }] as Facts[]) {
      const result: unknown = await compute(facts, Array.from({ length: 10 }, () => ({})));
      expect(JSON.stringify(result).length).toBeLessThan(1_500);
      expect(JSON.stringify(result)).toContain(Object.keys(facts)[0]);
      expect((result as { given: unknown[] }).given).toHaveLength(1);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [line] of warn.mock.calls) expect(line.length).toBeLessThan(2_500);
    await compute({ member_is_refugee: "x".repeat(80), member_is_asylee: "x".repeat(81) });
    const shownArgs = warn.mock.calls[2][0].split(" result=")[0];
    expect([shownArgs.includes("x".repeat(80)), shownArgs.includes("x".repeat(81))]).toEqual([true, false]);
    warn.mockRestore();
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
      given: [{ fact: "member_is_refugee=true", in: ["member 2"] }],
      hint: expect.stringContaining("in the facts of each member named"),
    };
    expect(await tools.compute.execute!(call, context)).toMatchObject(asked);
    expect(await tools.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)).toMatchObject(asked);
    expect(buildSystemPrompt()).toContain(
      "A call refused before anything was calculated (`not_boolean_input` or `unstated_citizenship`) doesn't count as a compute: correct it and call again, after at most three such refusals for one question."
    );
    expect(buildSystemPrompt()).toContain(
      "On an `unstated_citizenship` error, state `member_is_us_citizen` for each member it names from what the user said, or ask the user; never assume it."
    );
  });

  it("a tool loop makes both corrections in a row and still calculates", async () => {
    const args = (facts: Facts) => JSON.stringify({ program: "us-ca-snap", period: "2026-10", ...answers("us-ca-snap"), members: [{ facts }] });
    const base = { rawCall: { rawPrompt: null, rawSettings: {} }, usage: { promptTokens: 0, completionTokens: 0 } };
    const compute = (facts: Facts) => ({
      ...base,
      finishReason: "tool-calls" as const,
      toolCalls: [{ toolCallType: "function" as const, toolCallId: "call", toolName: "compute", args: args(facts) }],
    });
    const model = new MockLanguageModelV1({
      doGenerate: async ({ prompt }) => {
        const last = JSON.stringify(prompt.at(-1));
        if (prompt.at(-1)!.role !== "tool") return compute({ member_is_refugee: "true" });
        if (last.includes("take true or false, not text")) return compute({ member_is_refugee: true });
        if (last.includes(`State ${CITIZEN} for member 1`)) return compute({ member_is_refugee: true, [CITIZEN]: false });
        return { ...base, finishReason: "stop", text: "done" };
      },
    });
    const { steps, text } = await generateText({ model, tools: createTools(), maxSteps: 5, prompt: "I am a refugee in California with no income." });
    const results = steps.flatMap((s) => s.toolResults.map((r) => r.result as Record<string, unknown>));
    expect(text).toBe("done");
    expect(results.map((r) => r.kind)).toEqual(["not_boolean_input", "unstated_citizenship", undefined]);
    if (engineAvailable()) expect(numericOutput(results[2] as never, "snap_benefit")).toBe(0);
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
