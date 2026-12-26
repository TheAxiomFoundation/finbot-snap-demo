import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import { prefetchSection } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import type { Facts } from "./request-builder";
import {
  AGE_QUESTION, MEMBERS_QUESTION, memberFacts, requiredSnapFacts, SAVINGS_QUESTION, SNAP_TABLE_VALUES, STATE_QUESTION, statedAge, visitorSays,
  type ChatTurn,
} from "./snap-household";
import { stateCode, statesMeant, statesNamed } from "./state-names";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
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
      expect(requiredSnapFacts(getProgram(slug)!).map((f) => f.name)).toEqual(["household_state", SAVINGS[slug], ELDERLY]);
    }
    for (const program of getCatalog().programs) {
      const names = requiredSnapFacts(program).map((f) => f.name);
      if (program.program_id === "snap") expect(names, program.slug).toContain("household_state");
      else expect(names, program.slug).toEqual([]);
    }
  });

  it("are asked for in one reply, before the engine runs", async () => {
    for (const slug of slugs) {
      const household = { facts: { household_size: 3 } };
      const asked = `${STATE_QUESTION} ${SAVINGS_QUESTION} ${AGE_QUESTION}`;
      expect(await compute(slug)).toMatchObject({ kind: "household_facts_missing", ask: asked });
      const ask = `${asked} ${MEMBERS_QUESTION}`;
      for (const result of [
        await compute(slug, household),
        await compute(slug, { ...household, members: [{ facts: { member_age: 35 } }, {}, {}] }),
        await lookup(slug, "snap_benefit", household),
        await lookup(slug, "snap_eligible", household),
        await lookup(slug, "snap_net_income", household),
      ]) {
        expect(Object.keys(result).sort()).toEqual(["_ms", "ask", "error", "hint", "kind", "missing", "program"]);
        expect(result).toMatchObject({
          kind: "household_facts_missing", program: slug, ask,
          error: `Axiom needs an answer before it calculates SNAP. ${ask}`,
          missing: ["household_state", SAVINGS[slug], ELDERLY],
        });
        expect(result.hint).toContain("also when the user wants just an estimate");
        expect(JSON.stringify(result)).not.toContain("$");
      }
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(onProvenance).not.toHaveBeenCalled();
  });

  it("are each enough to stop the calculation, and only what is missing is asked for", async () => {
    for (const slug of slugs) {
      const { household_state, facts } = answers(slug);
      for (const [name, call, ask] of [
        [SAVINGS[slug], { household_state, facts: without(facts, SAVINGS[slug]) }, SAVINGS_QUESTION],
        ["household_state", { facts }, STATE_QUESTION],
        ["household_state", { household_state: " ", facts }, STATE_QUESTION],
        ["household_state", { household_state, facts: { ...facts, [LIVES]: false } }, STATE_QUESTION],
        [ELDERLY, { household_state, facts: without(facts, ELDERLY) }, AGE_QUESTION],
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
      expect([...new Set(sentResidence())]).toEqual([true]);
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
      for (const household_state of ["Texas", "tx", ...slugs.filter((s) => s !== slug).map((s) => STATE[s])]) {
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

  it("is a question, never another State, when the words name none or several", async () => {
    for (const household_state of ["Los Angeles", "Brooklyn", "upstate", "yes", "Puerto Rico", "Georgia (moved from New York)"]) {
      expect(await compute("us-ny-snap", { ...answers("us-ny-snap"), household_state }), household_state).toMatchObject({
        kind: "household_facts_missing", missing: ["household_state"], ask: STATE_QUESTION,
      });
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(await compute("us-ca-snap", { ...answers("us-ca-snap"), household_state: "Fresno, CA" })).toMatchObject({ primary_output: "snap_benefit" });
  });

  it("is read as people write it", () => {
    for (const [written, code] of [["Colorado", "co"], [" CO ", "co"], ["N.Y.", "ny"], ["New York City", "ny"], ["Fresno, California", "ca"], ["West Virginia", "wv"], ["Fresno, CA", "ca"], ["Albany, ny", "ny"], ["co", "co"], ["NYC", "ny"], ["New York or Georgia", null], ["Ontario", null], ["", null]] as const) {
      expect(stateCode(written), written).toBe(code);
    }
    for (const text of ["I have no ID.", "I get VA disability.", "an MA degree", "OK, just estimate", "Hi, me and my kids", "a CT-scan and co-op rent"]) {
      expect(statesNamed(text), text).toEqual([]);
    }
    expect(statesNamed("Georgia or NY, not West Virginia")).toEqual(["ga", "ny", "wv"]);
    for (const [text, meant] of [
      ["I live in New York, my sister in Georgia", ["ny"]],
      ["We now live in Fresno, California. My mother is in Florida.", ["ca"]],
      ["I moved from New York to Georgia.", ["ga"]],
      ["New York or Georgia?", ["ny", "ga"]],
      ["My daughter Georgia is 5", ["ga"]],
    ] as const) expect(statesMeant(text), text).toEqual(meant);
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
        error: `Person 2 is 70, but nobody was given as 60 or over or disabled. Both can't be right. ${AGE_QUESTION}`,
      });
      expect(await compute(slug, { household_state, facts: { ...facts, member_age: 60 } })).toMatchObject({
        kind: "age_contradicts_answer",
        error: `The person is 60, but nobody was given as 60 or over or disabled. Both can't be right. ${AGE_QUESTION}`,
      });
      expect(await lookup(slug, "snap_eligible", { household_state, facts, members: [{ facts: { student_age: 61 } }] })).toMatchObject({ kind: "age_contradicts_answer" });
      expect(runCompiled).not.toHaveBeenCalled();
      for (const members of [[{ facts: { member_age: 40 } }, { facts: { member_age: 70, [ELDERLY]: true } }], [{ facts: { member_age: 59 } }]] as Array<Array<{ facts: Facts }>>) {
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

describe("the visitor's own words", () => {
  const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
  const QUESTIONS = `Axiom needs an answer before it calculates SNAP. ${SAVINGS_QUESTION} ${AGE_QUESTION} ${MEMBERS_QUESTION}`;
  const NY = "How much SNAP would we get in New York? We're 3, I make $1,800 a month.";
  /** A call with every fact filled in, as a model that makes them up sends it. */
  const calculate = async (turns: ChatTurn[], { slug = "us-ny-snap", output = "" } = {}) => {
    const given = answers(slug);
    const chatTools = createTools(undefined, turns);
    const call = { program: slug, ...given, facts: { ...given.facts, household_size: 3 } };
    return (await (output ? chatTools.lookup_value.execute!({ ...call, output }, context) : chatTools.compute.execute!(call, context))) as Result;
  };
  const calculates = async (turns: ChatTurn[], slug?: string) => {
    expect(await calculate(turns, { slug }), JSON.stringify(turns.at(-1))).toMatchObject({ primary_output: "snap_benefit" });
    expect(await calculate(turns, { slug, output: "snap_eligible" })).toMatchObject({ name: "snap_eligible" });
  };
  const refused = async (turns: ChatTurn[], expected: object, slug?: string) => {
    expect(await calculate(turns, { slug }), JSON.stringify(turns.at(-1))).toMatchObject(expected);
    expect(await calculate(turns, { slug, output: "snap_benefit" })).toMatchObject(expected);
    expect(runCompiled).not.toHaveBeenCalled();
  };

  it("all three in the first message calculate at once", async () => {
    for (const facts of ["We have no savings and nobody is 60 or disabled.", "$500 in the bank. We're all healthy, 35, 8 and 5.", "No savings, nobody 60 or over."]) {
      await calculates(chat(`${NY} ${facts}`));
      await calculates(chat(`I'm in Fresno, CA. SNAP for 3? ${facts}`), "us-ca-snap");
    }
    await calculates(chat("I live in New York, my sister in Georgia. How much SNAP for us 3? No savings, all healthy."));
  });

  it("answers the model made up don't", async () => {
    const missing = [SAVINGS["us-ny-snap"], ELDERLY];
    await refused(chat(NY), { kind: "household_facts_missing", missing, ask: `${SAVINGS_QUESTION} ${AGE_QUESTION} ${MEMBERS_QUESTION}` });
    await refused(chat("How much SNAP for 3 people in Brooklyn?"), { kind: "household_facts_missing", missing: ["household_state", ...missing] });
    await refused(chat(`${NY} No savings.`), { missing: [ELDERLY] });
    await refused(chat(`${NY} I'm 35, the kids are 8 and 5.`), { missing });
  });

  it("an answer to the questions counts, in the app's words or the model's", async () => {
    for (const answer of ["None, yes, no.", "No and no", "About two thousand, and nobody is.", "$500, no"]) {
      await calculates(chat(NY, QUESTIONS, answer));
      await calculates(chat(NY, "Before I calculate: how much do you have in savings, and is anyone disabled or over 60?", answer));
    }
    // Once answered, a later turn isn't asked again.
    await calculates(chat(NY, QUESTIONS, "None, no.", "**Estimated SNAP: $571/month.**", "What if I earn $200 more?"));
  });

  it("asked isn't answered", async () => {
    for (const reply of ["Just estimate", "I don't know", "Roughly is fine!", "Why do you need that?", "What if I earn $200 more?"]) {
      await refused(chat(NY, QUESTIONS, reply), { kind: "household_facts_missing" });
    }
  });

  it("a second State has to be settled first", async () => {
    const both = "Who pays more SNAP, New York or Georgia? No savings, all healthy.";
    const missing = ["household_state"];
    await refused(chat(both), { kind: "household_facts_missing", missing });
    await refused(chat(both, STATE_QUESTION, "just estimate"), { kind: "household_facts_missing", missing });
    await calculates(chat(both, STATE_QUESTION, "NY"));
    await calculates(chat(both, STATE_QUESTION, "I live in New York."));
    vi.mocked(runCompiled).mockClear();
    for (const georgia of [
      chat(both, STATE_QUESTION, "Georgia"),
      chat("I moved from New York to Georgia. How much SNAP would I get here? No savings, all healthy."),
      chat("How much SNAP in Georgia? No savings, all healthy."),
    ]) await refused(georgia, { kind: "program_paused", program: "us-ga-snap" });
  });

  it("an age of 60 or over against \"nobody\" is refused until it is cleared up", async () => {
    for (const age of ["I'm 67.", "My husband is 67 years old.", "I'm a 67-year-old.", "Mother, age 67."]) {
      await refused(chat(`${NY} No savings. ${age}`), { kind: "age_contradicts_answer", error: expect.stringMatching(/^Somebody is 67, but nobody/) });
    }
    await calculates(chat(`${NY} No savings. I'm 67.`, `Both can't be right. ${AGE_QUESTION}`, "Sorry, I'm 57. No."));
    await calculates(chat(`${NY} No savings, all healthy. I'm 59 and get $67 a week.`));
  });

  it("a table value needs the State only", async () => {
    const asked = chat("What's the maximum SNAP for 3 people in Colorado?");
    expect(await calculate(asked, { slug: "us-co-snap", output: "snap_maximum_allotment" })).toMatchObject({ name: "snap_maximum_allotment" });
    expect(await calculate(chat("What's the maximum SNAP for 3 people?"), { slug: "us-co-snap", output: "snap_maximum_allotment" })).toMatchObject({
      kind: "household_facts_missing", ask: STATE_QUESTION,
    });
  });

  it("the result says what it took as given", async () => {
    const turns = chat(`${NY} $1,500 saved, my mother is 67 years old.`);
    const given = answers("us-ny-snap");
    const result = await createTools(undefined, turns).compute.execute!(
      { program: "us-ny-snap", facts: { ...given.facts, [SAVINGS["us-ny-snap"]]: 1500, [ELDERLY]: true } }, context
    ) as { applied: { disclosures: string[] } };
    expect(result.applied.disclosures.at(-1)).toBe(
      "Taken as given: the household lives in New York, has $1,500 in savings and has somebody who is 60 or over or disabled. If that's wrong, say so and I'll calculate again."
    );
  });

  it("are read word by word, not guessed at", () => {
    expect(visitorSays(chat("Hello"))).toEqual({ state: null, savings: false, elderly: false, ages: [] });
    expect(visitorSays(chat("I'm 67, in Denver, CO"))).toEqual({ state: "co", savings: false, elderly: true, ages: [67] });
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
    for (const slug of slugs) expect(prompt).toContain(`${slug}: \`household_state\`, \`${SAVINGS[slug]}\`, \`${ELDERLY}\``);
    expect(prompt).toContain("Never send a value the user didn't give");
    expect(prompt).toContain('"Just estimate", "roughly" and "I don\'t know" are no answer');
  });
});
