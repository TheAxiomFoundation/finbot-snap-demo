import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { runCompiled } from "./engine";
import { buildSystemPrompt } from "./prompts";
import type { Facts } from "./request-builder";
import {
  CITY_QUESTION, memberFacts, questionBefore, SNAP_QUESTION, SNAP_TABLE_VALUES, STATE_QUESTION, statedAge, type ChatTurn,
} from "./snap-household";
import { missingAges, readyHistory, stillHomeless } from "./snap-questions";
import { STARTERS } from "./starters";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).withBenefit(298)),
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
    for (const text of ["I moved from New York to Georgia. SNAP?", "I live in New York, my sister in north carolina.", "My daughter Georgia is in school."]) {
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
    expect(prompt).toContain("Don't write these lines yourself");
  });

  it("the model is told to wait for the user only where a result doesn't say to call again at once", () => {
    const user = (text: string): ChatTurn => ({ role: "user", text }), AT_ONCE = "call again at once", program = getProgram("us-co-snap")!;
    const homeless = { program: "us-co-snap", facts: { household_size: 1, all_household_members_experiencing_homelessness: true }, members: [{ facts: { member_age: 40 } }] };
    const before: ChatTurn[] = [user("I'm 40. SNAP?"), { role: "assistant", text: "$298", calls: [{ args: homeless, result: {} }] }, user("And with a room for $300?")];
    const waits = questionBefore(program, [user("SNAP?")])!, ages = missingAges({ program, facts: { household_size: 1 } }, readyHistory(before))!;
    const home = stillHomeless({ program, facts: { household_size: 1, household_shelter_costs_incurred: 300 }, members: homeless.members }, readyHistory(before))!;
    // All three have one kind, which the prompt says to wait on.
    expect([waits, ages, home].map(({ kind }) => kind)).toEqual(Array(3).fill("household_facts_missing"));
    expect([waits, ages, home].map(({ hint }) => hint.includes(AT_ONCE))).toEqual([false, true, true]);
    const rule = buildSystemPrompt().split("\n").find((line) => line.includes("household_facts_missing"))!;
    const [wait, exception] = [rule.indexOf("After the user's next message call again."), rule.indexOf(`if its \`hint\` names a case in which to ${AT_ONCE}`)];
    expect(wait).toBeGreaterThan(-1);
    expect(exception).toBeGreaterThan(wait);
    expect(rule.slice(exception)).toContain("make that call first, and write nothing before it");
    // And to send the ages before it has to be told.
    expect(buildSystemPrompt()).toContain("Name everybody's age as `member_age` in every SNAP call");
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
      // Disability benefits without a word on it, too: a yes or a no settles it. 7 U.S.C. 2012(j)(2) to (4) counts these.
      const BENEFITS_QUESTION =
        "The person gets disability benefits, and SNAP counts only some of them as a disability. " +
        "Do they get Social Security disability, SSI, Medicaid because of a disability, a railroad disability annuity, a government pension for a permanent disability, or a VA benefit that is rated or paid as total (100%) or is for aid and attendance or being housebound?";
      const BENEFITS = { member_age: 35, member_receives_blindness_or_disability_benefits: true };
      for (const result of await both(undefined, slug, { facts: { household_size: 1, ...BENEFITS } })) {
        expect(result).toMatchObject({ kind: "age_contradicts_answer", error: BENEFITS_QUESTION, hint: expect.stringMatching(/also for interim aid before SSI or .* surviving spouse or child .* A railroad annuity counts only if .* false for somebody who gets only a lower VA rating, .* or an employer's insurance.* already said in the chat which one it is, call again at once with true or false; if the user has said that they don't know, with false, and keep member_receives_blindness_or_disability_benefits true\./) });
      }
      // Each person who gets them is named, and an age of 60 or over comes first.
      const [two] = await both(undefined, slug, { facts: { household_size: 2 }, members: [{ facts: BENEFITS }, { facts: BENEFITS }] });
      expect(two).toMatchObject({ error: BENEFITS_QUESTION.replace("The person gets", "Person 1 and Person 2 get") });
      const [older] = await both(undefined, slug, { facts: { household_size: 2 }, members: [{ facts: { member_age: 67 } }, { facts: BENEFITS }] });
      expect(older).toMatchObject({ kind: "age_contradicts_answer", error: expect.stringMatching(/^Person 1 is 67, but/), hint: expect.stringMatching(/who is 60 or over, and call again\.$/) });
      expect(runCompiled).not.toHaveBeenCalled();
      for (const said of [true, false]) {
        const [settled] = await both(undefined, slug, { facts: { household_size: 1, ...BENEFITS, [ELDERLY]: said } });
        expect(settled).toMatchObject({ primary_output: "snap_benefit" });
      }
      // Somebody else who counts settles it for the household.
      const [beside] = await both(undefined, slug, { facts: { household_size: 2 }, members: [{ facts: { member_age: 68, [ELDERLY]: true } }, { facts: BENEFITS }] });
      expect(beside).toMatchObject({ primary_output: "snap_benefit" });
      vi.mocked(runCompiled).mockClear();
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
