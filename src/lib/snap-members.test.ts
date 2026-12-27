import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockRun, passing } from "../../scripts/mock-engine";
import { answers } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { EngineError, runCompiled } from "./engine";
import type { Facts } from "./request-builder";
import { BARRED_MEMBER_FACTS, householdSize, MEMBER_CANNOT_GET_SNAP, memberRules, readStrictly } from "./snap-members";
import { buildSystemPrompt } from "./prompts";
import { HOUSEHOLD_QUESTION } from "./snap-household";
import { createTools } from "./tools";

vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn(),
}));

const slugs = ["us-ca-snap", "us-co-snap", "us-ny-snap"] as const;
const onProvenance = vi.fn();
const tools = createTools(onProvenance);
const context = { toolCallId: "snap-members-test", messages: [] };
type Result = Record<string, unknown>;
/** compute and two lookups, which must agree. */
async function results(program: string, facts: Facts = {}, members?: Facts[]): Promise<Result[]> {
  const given = answers(program);
  const call = { program, ...given, facts: { ...given.facts, household_size: members?.length ?? 3, ...facts }, members: members?.map((m) => ({ facts: m })) };
  return [
    (await tools.compute.execute!(call, context)) as Result,
    (await tools.lookup_value.execute!({ ...call, output: "snap_eligible" }, context)) as Result,
    (await tools.lookup_value.execute!({ ...call, output: "snap_net_income" }, context)) as Result,
  ];
}
const withheld = async (...args: Parameters<typeof results>) => {
  onProvenance.mockClear();
  for (const { _ms, ...result } of await results(...args)) {
    expect(result, JSON.stringify(args)).toEqual({ error: MEMBER_CANNOT_GET_SNAP, kind: "member_cannot_get_snap", program: args[0], hint: expect.any(String) });
  }
  expect(onProvenance).not.toHaveBeenCalled();
};
const given = async (...args: Parameters<typeof results>) => {
  const [computed, ...looked] = await results(...args);
  expect(computed, JSON.stringify(args)).toMatchObject({ program: args[0], primary_output: "snap_benefit" });
  for (const result of looked) expect(result).toMatchObject({ program: args[0], name: expect.any(String) });
};

beforeEach(() => {
  vi.mocked(runCompiled).mockReset().mockImplementation(mockRun());
  onProvenance.mockClear();
});

describe("a household in which somebody can't get SNAP", () => {
  it("the four rules, and California's household bar, are checked", () => {
    const names = (slug: string) => memberRules(getProgram(slug)!).map((r) => r.name).join(" ");
    for (const slug of slugs) for (const rule of ["citizenship", "ssn_requirement", "student", "work_requirement"]) expect(names(slug), slug).toContain(rule);
    expect(names("us-ca-snap")).toContain("calfresh_mce_member_household_exclusion_applies");
    for (const program of getCatalog().programs.filter((p) => p.program_id === "snap")) expect(memberRules(program).length, program.slug).toBeGreaterThan(0);
  });

  it("gets no answer when the second of three members fails any one rule", async () => {
    for (const slug of slugs) {
      for (const { name } of memberRules(getProgram(slug)!)) {
        vi.mocked(runCompiled).mockImplementation(
          mockRun((rule, entity) => (rule === name && entity === "person:2" ? (passing(rule) === "holds" ? "not_holds" : "holds") : passing(rule)))
        );
        await withheld(slug, {}, [{}, {}, {}]);
      }
    }
  });

  it("gets none when a member's result is missing, or the check fails", async () => {
    for (const slug of slugs) {
      vi.mocked(runCompiled).mockImplementation(mockRun((rule, entity) => (/student/.test(rule) && entity === "person:3" ? undefined : passing(rule))));
      await withheld(slug, {}, [{}, {}, {}]);
      // The household's own calculation went through; the check of its members didn't.
      vi.mocked(runCompiled).mockImplementation(async (program, request) => {
        if (request.mode === "fast") throw new EngineError("axiom-engine 500");
        return mockRun()(program, request);
      });
      await withheld(slug, {}, [{}, {}, {}]);
      await withheld(slug);
    }
  });

  it("gets none on a fact that says so by itself, wherever it stands", async () => {
    const triggers: Record<(typeof slugs)[number], string> = {
      "us-ca-snap": "member_disqualified_for_intentional_program_violation",
      "us-co-snap": "individual_is_ineligible_for_snap",
      "us-ny-snap": "household_member_ineligible_to_participate_in_snap",
    };
    for (const slug of slugs) {
      await withheld(slug, { [triggers[slug]]: true });
      await given(slug, { [triggers[slug]]: false });
    }
    await withheld("us-co-snap", {}, [{}, { individual_is_ineligible_for_snap: true }]);
    await withheld("us-co-snap", { disqualified_or_sanctioned_member_count: 1 });
  });

  it("every such fact is an input of one of the three programs", () => {
    const inputs = new Set(slugs.flatMap((slug) => Object.values(getProgram(slug)!.inputs).flat().map((s) => s.name)));
    for (const name of BARRED_MEMBER_FACTS) expect(inputs, name).toContain(name);
  });

  it("everybody else gets the answer as before", async () => {
    for (const slug of slugs) {
      await given(slug);
      await given(slug, {}, [{ member_age: 40 }, { member_age: 8 }, {}]);
    }
  });

  it("a person living alone gets the rules' own answer", async () => {
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" ? "not_holds" : /student/.test(rule) ? "not_holds" : passing(rule))));
    for (const slug of slugs) await given(slug, { household_size: 1 }, [{ member_refused_or_failed_to_provide_or_apply_for_ssn: true }]);
  });

  it("a household of unknown size is asked about it, and the corrected call goes through", async () => {
    // The app has put its own question already, and the visitor's answer gave no number: only that is asked.
    vi.mocked(runCompiled).mockImplementation(mockRun((rule) => (rule === "snap_eligible" || /citizenship/.test(rule) ? "not_holds" : passing(rule))));
    const refugee = { member_is_refugee: true, member_is_us_citizen: false };
    for (const program of slugs) {
      const inChat = createTools(undefined, [{ role: "user", text: "No savings, nobody is disabled. SNAP?" }, { role: "assistant", text: HOUSEHOLD_QUESTION }, { role: "user", text: "Us." }]);
      const call = async (facts: Facts) => (await inChat.compute.execute!({ program, facts }, context)) as Result;
      expect(await call(refugee), program).toMatchObject({ kind: "members_missing", ask: "How many people live in your household?" });
      expect(await call({ ...refugee, household_size: 1 }), program).toMatchObject({ primary_output: "snap_benefit" });
    }
  });

  it("the assistant asks who is in the household in the same words", () => {
    expect(HOUSEHOLD_QUESTION.split(" ")).toHaveLength(90);
    expect(buildSystemPrompt()).toContain(HOUSEHOLD_QUESTION);
  });

  it("a list shorter than the household is refused, and so is a student of unknown hours who lives alone", async () => {
    for (const slug of slugs) {
      for (const result of await results(slug, { household_size: 3 }, [{}, {}])) {
        expect(result).toMatchObject({ kind: "members_missing", hint: expect.stringContaining("has 3 people, but members[] lists 2") });
      }
      const student = { enrolled_in_college_or_university_degree_program: true };
      for (const result of await results(slug, { household_size: 1 }, [student])) {
        expect(result).toMatchObject({ kind: "student_facts_missing", ask: "Is the student enrolled at least half time?" });
      }
      await given(slug, { household_size: 1 }, [{ ...student, enrolled_at_least_half_time: false }]);
    }
  });
});

describe("how a member's facts are read for the check", () => {
  const COLLEGE = "enrolled_in_college_or_university_degree_program";
  const HALF_TIME = "enrolled_at_least_half_time";
  const MONTHS = "snap_abawd_countable_months_in_three_year_period";

  it("an unstated age counts as 18, a stated one under any name", () => {
    expect(readStrictly({})).toEqual({ member_age: 18, student_age: 18 });
    expect(readStrictly({ member_age: 8 })).toEqual({ student_age: 8 });
    expect(readStrictly({ person_age: 40 })).toEqual({ member_age: 40, student_age: 40 });
    expect(readStrictly({ member_is_under_age_eighteen: true })).toEqual({ member_age: 0, student_age: 0 });
  });

  it("in college counts as at least half time unless said otherwise", () => {
    expect(readStrictly({ [COLLEGE]: true })).toMatchObject({ [HALF_TIME]: true });
    expect(readStrictly({ [COLLEGE]: true, [HALF_TIME]: false })).not.toHaveProperty(HALF_TIME);
    expect(readStrictly({ person_is_enrolled_at_least_half_time_in_institution_of_higher_education: true })).toMatchObject({ [COLLEGE]: true, [HALF_TIME]: true });
    expect(readStrictly({ member_age: 20, member_is_full_time_student: true })).toMatchObject({ [COLLEGE]: true });
    expect(readStrictly({ member_age: 8, member_is_full_time_student: true })).toEqual({ student_age: 8 });
  });

  it("three months without work count as used up", () => {
    expect(readStrictly({ [MONTHS]: 3 })).toMatchObject({ [MONTHS]: 4 });
    expect(readStrictly({ abawd_snap_benefit_months_in_36_month_period: 3 })).toMatchObject({ [MONTHS]: 4 });
    expect(readStrictly({ [MONTHS]: 2 })).not.toHaveProperty(MONTHS);
  });

  it("the household is as large as the largest number stated", () => {
    expect(householdSize({})).toBeNull();
    expect(householdSize({ facts: { household_size: 2 }, members: [{}, {}, {}] })).toBe(3);
    expect(householdSize({ facts: { household_size: 2, household_size_including_disqualified_members: 3 } })).toBe(3);
  });
});
