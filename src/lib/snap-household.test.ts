import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import { prefetchSection } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import type { Facts } from "./request-builder";
import { memberFacts, requiredSnapFacts, SNAP_TABLE_VALUES, statedAge } from "./snap-household";
import { stateCode } from "./state-names";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(async () => ({
    metadata: { requested_mode: "fast", actual_mode: "fast", fallback_reason: null },
    results: [],
  })),
}));

const SAVINGS = {
  "us-ca-snap": "snap_countable_financial_resources",
  "us-co-snap": "liquid_resource_current_redemption_rate",
  "us-ny-snap": "snap_countable_financial_resources",
} as const;
const STATE = { "us-ca-snap": "California", "us-co-snap": "Colorado", "us-ny-snap": "New York" } as const;
const slugs = Object.keys(SAVINGS) as Array<keyof typeof SAVINGS>;
const LIVES = "household_lives_in_application_state";
const ELDERLY = "snap_member_is_elderly_or_disabled";

const onProvenance = vi.fn();
const tools = createTools(onProvenance);
type Result = Record<string, unknown> & { error?: string; kind?: string; ask?: string; missing?: string[]; hint?: string };
type Call = { household_state?: string; facts?: Facts; members?: Array<{ facts?: Facts }> };
const context = { toolCallId: "snap-household-test", messages: [] };
const compute = async (program: string, call: Call = {}) => (await tools.compute.execute!({ program, ...call }, context)) as Result;
const lookup = async (program: string, output: string, call: Call = {}) =>
  (await tools.lookup_value.execute!({ program, output, ...call }, context)) as Result;
const without = (facts: Facts, name: string) => Object.fromEntries(Object.entries(facts).filter(([n]) => n !== name));
/** The residence as sent to the engine in the last run. */
const sentResidence = () =>
  vi.mocked(runCompiled).mock.lastCall![1].dataset.inputs.filter((i) => i.name.endsWith(`#input.${LIVES}`)).map((i) => i.value.value);

beforeEach(() => {
  vi.mocked(runCompiled).mockClear();
  onProvenance.mockClear();
});

describe("the three facts a SNAP result needs", () => {
  it("are read by each State's rules, and no other program asks for them", () => {
    for (const slug of slugs) {
      expect(requiredSnapFacts(getProgram(slug)!).map((f) => f.name)).toEqual([SAVINGS[slug], "household_state", ELDERLY]);
    }
    for (const program of getCatalog().programs) {
      const names = requiredSnapFacts(program).map((f) => f.name);
      if (program.program_id === "snap") expect(names, program.slug).toContain("household_state");
      else expect(names, program.slug).toEqual([]);
    }
  });

  it("are asked for in one question, before the engine runs", async () => {
    for (const slug of slugs) {
      const household = { facts: { household_size: 3 } };
      const ask = `How much money does the household have in cash and bank accounts, does it live in ${STATE[slug]}, and is anybody in it 60 or over, or disabled?`;
      for (const result of [
        await compute(slug),
        await compute(slug, household),
        await compute(slug, { ...household, members: [{ facts: { member_age: 35 } }, {}, {}] }),
        await lookup(slug, "snap_benefit", household),
        await lookup(slug, "snap_eligible", household),
        await lookup(slug, "snap_net_income", household),
      ]) {
        expect(Object.keys(result).sort()).toEqual(["_ms", "ask", "error", "hint", "kind", "missing", "program"]);
        expect(result).toMatchObject({
          kind: "household_facts_missing", program: slug, ask,
          error: `Axiom needs an answer before it calculates SNAP for ${STATE[slug]}. ${ask}`,
          missing: [SAVINGS[slug], "household_state", ELDERLY],
        });
        expect(result.hint).toContain("also when the user wants just an estimate");
        expect(JSON.stringify(result)).not.toContain("$");
      }
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(onProvenance).not.toHaveBeenCalled();
  });

  it("are each enough to stop the calculation, and the question names only what is missing", async () => {
    for (const slug of slugs) {
      const { household_state, facts } = answers(slug);
      for (const [name, call, ask] of [
        [SAVINGS[slug], { household_state, facts: without(facts, SAVINGS[slug]) }, "How much money does the household have in cash and bank accounts?"],
        ["household_state", { facts }, `Does the household live in ${STATE[slug]}?`],
        ["household_state", { household_state: " ", facts }, `Does the household live in ${STATE[slug]}?`],
        ["household_state", { household_state, facts: { ...facts, [LIVES]: false } }, `Does the household live in ${STATE[slug]}?`],
        [ELDERLY, { household_state, facts: without(facts, ELDERLY) }, "Is anybody in the household 60 or over, or disabled?"],
      ] as Array<[string, Call, string]>) {
        expect(await compute(slug, call)).toMatchObject({ kind: "household_facts_missing", missing: [name], ask });
        expect(await lookup(slug, "snap_benefit", call)).toMatchObject({ kind: "household_facts_missing", missing: [name] });
      }
      // The yes or no the rules read doesn't stand in for the State.
      expect(await compute(slug, { facts: { ...facts, [LIVES]: true } })).toMatchObject({ missing: ["household_state"] });
    }
    expect(runCompiled).not.toHaveBeenCalled();
  });

  it("take an amount and a yes or no, nothing that only looks like one", async () => {
    const slug = "us-ny-snap";
    const { household_state, facts } = answers(slug);
    for (const value of ["none", "", "5000", -1, Number.NaN, true]) {
      expect((await compute(slug, { household_state, facts: { ...facts, [SAVINGS[slug]]: value } })).missing, String(value)).toEqual([SAVINGS[slug]]);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    for (const given of [facts, { ...facts, [SAVINGS[slug]]: 5000, [ELDERLY]: true }]) {
      expect(await compute(slug, { household_state: "ny", facts: given })).toMatchObject({ program: slug, primary_output: "snap_benefit" });
      expect(sentResidence()).toEqual([true]);
      expect(await lookup(slug, "snap_benefit", { household_state: "N.Y.", facts: given })).toMatchObject({ program: slug, name: "snap_benefit" });
    }
  });

  it("need the third for every listed member", async () => {
    for (const slug of slugs) {
      const { household_state, facts } = answers(slug);
      const top = without(facts, ELDERLY);
      expect((await compute(slug, { household_state, facts: top, members: [{ facts: { [ELDERLY]: true } }, {}] })).missing).toEqual([ELDERLY]);
      expect(runCompiled).not.toHaveBeenCalled();
      for (const call of [
        { facts: top, members: [{ facts: { [ELDERLY]: true } }, { facts: { [ELDERLY]: false } }] },
        { facts, members: [{ facts: { [ELDERLY]: true } }, {}] },
      ]) {
        expect(await compute(slug, { household_state, ...call })).toMatchObject({ primary_output: "snap_benefit" });
      }
      vi.mocked(runCompiled).mockClear();
    }
  });

  it("a wrong input name is named first, as before", async () => {
    const call = { facts: { savings: 0 } };
    expect(await compute("us-ny-snap", call)).toMatchObject({ error: expect.stringContaining("unknown input") });
    expect(await lookup("us-ny-snap", "snap_benefit", call)).toMatchObject({ error: expect.stringContaining("unknown input") });
  });

  it("a table value by household size needs the State only", async () => {
    for (const slug of slugs) {
      const tables = getProgram(slug)!.outputs.map((o) => o.name).filter((name) => SNAP_TABLE_VALUES.has(name));
      expect(tables).toContain("snap_maximum_allotment");
      for (const name of tables) {
        const facts = { household_size: 4 };
        expect(await lookup(slug, name, { facts }), `${slug} ${name}`).toMatchObject({ kind: "household_facts_missing", missing: ["household_state"] });
        expect(await lookup(slug, name, { household_state: STATE[slug], facts }), `${slug} ${name}`).toMatchObject({ program: slug, name });
      }
    }
  });
});

describe("the State the household lives in", () => {
  it("must be the program's own", async () => {
    for (const slug of slugs) {
      for (const household_state of ["Texas", "tx", "Puerto Rico", ...slugs.filter((s) => s !== slug).map((s) => STATE[s])]) {
        const call = { ...answers(slug), household_state };
        for (const result of [await compute(slug, call), await lookup(slug, "snap_benefit", call), await lookup(slug, "snap_maximum_allotment", call)]) {
          expect(result, household_state).toMatchObject({
            kind: "other_state",
            error: `This household doesn't live in ${STATE[slug]}, so ${STATE[slug]}'s SNAP rules don't apply to it.`,
          });
        }
      }
    }
    expect(runCompiled).not.toHaveBeenCalled();
  });

  it("is read as people write it", () => {
    for (const [written, code] of [["Colorado", "co"], [" CO ", "co"], ["N.Y.", "ny"], ["New York City", "ny"], ["Fresno, California", "ca"], ["West Virginia", "wv"], ["Ontario", null], ["", null]] as const) {
      expect(stateCode(written), written).toBe(code);
    }
  });

  it("other programs ignore it", async () => {
    expect(await compute("us-ga-tanf", { household_state: "Colorado" })).toMatchObject({ program: "us-ga-tanf", primary_output: "ga_tanf_annual_benefit" });
  });
});

describe("an age of 60 or over sent with \"no\"", () => {
  it("is refused, and the answer names the contradiction", async () => {
    for (const slug of slugs) {
      const { household_state, facts } = answers(slug);
      expect(await compute(slug, { household_state, facts, members: [{ facts: { member_age: 40 } }, { facts: { member_age: 70 } }] })).toMatchObject({
        kind: "age_contradicts_answer", missing: [ELDERLY],
        error: "Person 2 is 70, and was also given as neither 60 or over nor disabled. Both can't be right.",
      });
      expect(await compute(slug, { household_state, facts: { ...facts, member_age: 60 } })).toMatchObject({
        kind: "age_contradicts_answer",
        error: "The person is 60, and was also given as neither 60 or over nor disabled. Both can't be right.",
      });
      expect(await lookup(slug, "snap_eligible", { household_state, facts, members: [{ facts: { student_age: 61 } }] })).toMatchObject({ kind: "age_contradicts_answer" });
      expect(runCompiled).not.toHaveBeenCalled();
      for (const members of [[{ facts: { member_age: 40 } }, { facts: { member_age: 70, [ELDERLY]: true } }], [{ facts: { member_age: 59 } }]]) {
        expect(await compute(slug, { household_state, facts, members })).toMatchObject({ primary_output: "snap_benefit" });
      }
      vi.mocked(runCompiled).mockClear();
    }
  });

  it("reads a person's own age under each of its names, and no other age", () => {
    expect(statedAge({ member_age: 30, person_age_in_years: 62 })).toBe(62);
    expect(statedAge({ member_age: "71" })).toBe(71);
    expect(statedAge({ member_youngest_dependent_child_age: 65, member_age: "" })).toBeNull();
    expect(memberFacts({ facts: { member_age: 30 }, members: [{ facts: { member_age: 70 } }, {}] })).toEqual([{ member_age: 70 }, { member_age: 30 }]);
  });
});

describe("what the model is told about them", () => {
  it("the description and the pre-fetch mark them required, without a default", () => {
    for (const slug of slugs) {
      const payload = describeProgramPayload(getProgram(slug)!);
      const shown = [...payload.inputs.Household.slots, ...payload.inputs.Person.slots];
      for (const name of [SAVINGS[slug], ELDERLY]) {
        expect(shown.find((s) => s.startsWith(`${name}:`)), name).toMatch(/^\w+:(integer|bool)\(required\)\*?$/);
      }
      // The tools set the residence, from the State.
      expect(shown.some((s) => s.startsWith(LIVES))).toBe(false);
      expect(payload.default_overrides ?? {}).not.toHaveProperty(LIVES);
      expect(payload.required_facts).toHaveLength(3);
      expect(payload.required_facts!.join("\n")).toContain("household_state: a parameter of its own beside facts");
      expect(prefetchSection(`How much SNAP would I get in ${STATE[slug]}?`)).toContain(`${ELDERLY}:bool(required)`);
    }
    expect(describeProgramPayload(getProgram("us-fiit")!)).not.toHaveProperty("required_facts");
  });

  it("the prompt asks for all three before an amount, and says where they go", () => {
    const prompt = buildSystemPrompt();
    for (const slug of slugs) expect(prompt).toContain(`${slug}: \`${SAVINGS[slug]}\`, \`household_state\`, \`${ELDERLY}\``);
    expect(prompt).toContain("Never send a value the user didn't give");
    expect(prompt).toContain('"Just estimate", "roughly" and "I don\'t know" get the question again');
  });
});
