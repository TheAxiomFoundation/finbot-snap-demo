import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { runCompiled } from "./engine";
import { buildSystemPrompt } from "./prompts";
import type { Facts } from "./request-builder";
import {
  CITY_QUESTION, HOUSEHOLD_QUESTION, memberFacts, questionBefore, SNAP_QUESTION, SNAP_TABLE_VALUES, STATE_QUESTION, statedAge, type ChatTurn,
} from "./snap-household";
import { STARTERS } from "./starters";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const slugs = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const ELDERLY = "snap_member_is_elderly_or_disabled";
const context = { toolCallId: "snap-household-test", messages: [] };
type Result = Record<string, unknown>;
const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
/** compute and a looked-up amount, which must agree, for a chat. */
async function both(turns: ChatTurn[] | undefined, program = "us-ny-snap", call: { facts?: Facts; members?: Array<{ facts: Facts }> } = answers(program)): Promise<Result[]> {
  const tools = createTools(undefined, turns);
  return [
    (await tools.compute.execute!({ program, ...call }, context)) as Result,
    (await tools.lookup_value.execute!({ program, ...call, output: "snap_benefit" }, context)) as Result,
  ];
}
const asks = async (question: string, turns: ChatTurn[], program?: string) => {
  for (const result of await both(turns, program)) {
    expect(result, JSON.stringify(turns.at(-1))).toMatchObject({ kind: "household_facts_missing", error: question });
    expect(result).not.toHaveProperty("outputs");
  }
  expect(runCompiled).not.toHaveBeenCalled();
};
const calculates = async (turns: ChatTurn[], program = "us-ny-snap") => {
  const [computed, looked] = await both(turns, program);
  expect(computed, JSON.stringify(turns.at(-1))).toMatchObject({ program, primary_output: "snap_benefit" });
  expect(looked).toMatchObject({ program, name: "snap_benefit" });
  vi.mocked(runCompiled).mockClear();
};

beforeEach(() => {
  vi.mocked(runCompiled).mockClear();
});

describe("the question before the first SNAP calculation", () => {
  const ASKED = "How much SNAP would we get? We're 3 and I make $1,800 a month.";

  it("is put whatever the model sends, and names the City for New York", async () => {
    await asks(`${SNAP_QUESTION} ${STATE_QUESTION}`, chat(ASKED), "us-ca-snap");
    await asks(`${SNAP_QUESTION} ${STATE_QUESTION}`, chat(ASKED), "us-co-snap");
    await asks(`${SNAP_QUESTION} ${CITY_QUESTION}`, chat(ASKED), "us-ny-snap");
    // In the model's own words it isn't the app's question.
    await asks(`${SNAP_QUESTION} ${CITY_QUESTION}`, chat(ASKED, "Do you have savings?", "no"));
  });

  it("is put once: any later message lets the calculation through", async () => {
    for (const program of slugs) {
      const question = (await both(chat(ASKED), program))[0].error as string;
      for (const answer of ["None, no, yes.", "$500", "No idea, just estimate.", "LA, California", "What if I earn $200 more?"]) {
        await calculates(chat(ASKED, question, answer), program);
      }
      await calculates(chat(ASKED, `${question}\n\n**TANF: $559/month.**`, "ok", "**$571**", "And per year?"), program);
    }
  });

  it("asks first, alone and once who lives there, when nothing says how many they are", async () => {
    const both = async (text: string | ChatTurn[], facts: Facts = {}, program = "us-ny-snap", members?: Array<{ facts: Facts }>) => {
      const tools = createTools(undefined, typeof text === "string" ? chat(text) : text);
      return [
        (await tools.compute.execute!({ program, facts, members }, context)) as Result,
        (await tools.lookup_value.execute!({ program, facts, members, output: "snap_eligible" }, context)) as Result,
      ];
    };
    const QUIET = "No savings, nobody is disabled.";
    for (const program of slugs) {
      for (const text of ["How much SNAP can I get? I make $1,800 a month.", "My kids and I need food stamps.", `I'm single with no children. ${QUIET} SNAP?`, `I don't live alone. ${QUIET} SNAP?`, `I live alone with my son. ${QUIET} SNAP?`, `It's just me and my kids. ${QUIET} SNAP?`, `It's not just me. ${QUIET} SNAP?`, `I used to live alone. ${QUIET} SNAP?`]) {
        for (const result of await both(text, {}, program)) expect(result, text).toMatchObject({ kind: "household_facts_missing", error: HOUSEHOLD_QUESTION });
      }
      // One person, in the visitor's words or as sent; a number; a list.
      for (const text of ["I live alone.", "I live alone with no income.", "I'm 58, living by myself.", "It's just me.", "We're a household of one."]) {
        for (const result of await both(`${text} ${QUIET} SNAP?`, {}, program)) expect(result, text).not.toHaveProperty("error");
      }
      for (const result of await both(`We're a family of four. ${QUIET} SNAP?`, { household_size: 4 }, program)) expect(result).not.toHaveProperty("error");
      for (const result of await both(`My son and I. ${QUIET} SNAP?`, {}, program, [{ facts: { member_age: 40 } }, { facts: { member_age: 9 } }])) expect(result).not.toHaveProperty("error");
      // Once, and then the app's other question.
      const answered = chat("SNAP?", HOUSEHOLD_QUESTION, "The three of us.");
      for (const facts of [{ household_size: 3 }, {}] as Facts[]) for (const result of await both(answered, facts, program)) expect(result.error).toMatch(SNAP_QUESTION);
    }
    // A table value and a rule about one person need no number, and a paused State comes first.
    const tools = createTools(undefined, chat(`SNAP? ${QUIET}`));
    for (const output of ["snap_maximum_allotment", "snap_member_citizenship_or_alien_status_eligible", "snap_student_age_exemption"]) expect(await tools.lookup_value.execute!({ program: "us-ny-snap", output }, context)).not.toHaveProperty("error");
    for (const result of await both(`I moved from New York to Georgia. SNAP? ${QUIET}`)) expect(result).toMatchObject({ error: STATE_QUESTION });
    // Taxes don't ask it, New York's own neither.
    for (const program of ["us-fiit", "us-ny-income-tax"]) {
      expect(getProgram(program), program).toBeDefined();
      expect(questionBefore(getProgram(program)!, chat("What's my income tax?"), false, true), program).toBeNull();
    }
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("Say in every call how many people the household has");
  });

  it("is skipped when the visitor's messages hold a word on savings and one on age or disability", async () => {
    for (const facts of [
      "No savings, nobody is 60 or disabled.", "$500 in the BANK, no seniors.", "No assets. My mother is elderly.", "No disability; we have some savings.",
    ]) await calculates(chat(`${ASKED} ${facts}`));
    await calculates(chat("We have no savings.", "ok", "Nobody is older than 50. SNAP?"));
    for (const facts of ["No savings.", "Nobody is disabled.", "I'm 67.", "All healthy, and I make $60."]) {
      await asks(`${SNAP_QUESTION} ${CITY_QUESTION}`, chat(`${ASKED} ${facts}`));
    }
    // The start question calculates at once.
    const starter = STARTERS.find((question) => question.includes("SNAP"))!;
    expect(questionBefore(getProgram("us-co-snap")!, chat(starter))).toBeNull();
  });

  it("asks for the State once when a paused State is named, for a table value too", async () => {
    const facts = "No savings, nobody is disabled.";
    for (const text of ["I moved from New York to Georgia. SNAP?", "I live in New York, my sister in north carolina.", "My daughter Georgia is 5."]) {
      await asks(STATE_QUESTION, chat(`${text} ${facts}`));
      await calculates(chat(`${text} ${facts}`, STATE_QUESTION, "New York"));
    }
    await asks(`${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}`, chat("I moved from Georgia to New York. SNAP?"));
    const table = async (turns: ChatTurn[]) =>
      (await createTools(undefined, turns).lookup_value.execute!({ program: "us-co-snap", output: "snap_maximum_allotment" }, context)) as Result;
    expect(await table(chat("What's the maximum SNAP in Georgia?"))).toMatchObject({ kind: "household_facts_missing", error: STATE_QUESTION });
    expect(await table(chat("What's the maximum SNAP for one person in Colorado?"))).toMatchObject({ name: "snap_maximum_allotment" });
  });

  it("isn't put for another program, nor outside a chat", async () => {
    for (const program of getCatalog().programs.filter((p) => p.program_id !== "snap")) expect(questionBefore(program, chat("Georgia")), program.slug).toBeNull();
    for (const program of slugs) for (const result of await both(undefined, program)) expect(result).not.toHaveProperty("error");
  });

  it("table values read no fact about the household", () => {
    for (const slug of slugs) {
      const names = getProgram(slug)!.outputs.map((o) => o.name);
      expect(names.filter((name) => SNAP_TABLE_VALUES.has(name)).length, slug).toBeGreaterThan(3);
    }
    for (const name of ["snap_benefit", "snap_eligible", "snap_net_income", "snap_regular_month_allotment"]) expect(SNAP_TABLE_VALUES.has(name)).toBe(false);
  });

  it("the model is told that the app asks and prints", () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain("the app asks first, and prints what a result took as given");
    expect(prompt).toContain("Don't write that line yourself");
  });
});

describe("an age of 60 or over without \"60 or over or disabled\"", () => {
  it("goes back to the model, whether the fact was sent as false or left out", async () => {
    for (const slug of slugs) {
      for (const facts of [{ household_size: 1, member_age: 60 }, { household_size: 1, member_age: 60, [ELDERLY]: false }] as Facts[]) {
        for (const result of await both(undefined, slug, { facts })) {
          expect(result).toMatchObject({ kind: "age_contradicts_answer", error: expect.stringMatching(/^The person is 60, but wasn't given/) });
        }
      }
      const [second] = await both(undefined, slug, { facts: { household_size: 2 }, members: [{ facts: { member_age: 40 } }, { facts: { student_age: 70 } }] });
      expect(second).toMatchObject({ kind: "age_contradicts_answer", error: expect.stringMatching(/^Person 2 is 70, but/) });
      expect(runCompiled).not.toHaveBeenCalled();
      const [corrected] = await both(undefined, slug, { facts: { household_size: 2 }, members: [{ facts: { member_age: 59 } }, { facts: { member_age: 70, [ELDERLY]: true } }] });
      expect(corrected).toMatchObject({ primary_output: "snap_benefit" });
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
