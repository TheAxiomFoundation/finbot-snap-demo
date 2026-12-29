import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { buildRequest, NotBooleanInputError, UnknownInputError, type Facts } from "./request-builder";
import { ADDED_FACTS, addedFacts } from "./snap-added-facts";
import { CANNOT_TELL } from "./snap-members";
import { createTools } from "./tools";

const [CA, NY, CO] = ["us-ca-snap", "us-ny-snap", "us-co-snap"];
const STRIKE = "household_contains_striking_member";
const WIN = "substantial_lottery_or_gambling_winnings_received";
const ENDED = "calworks_ended_within_last_five_months";
const CUT = "calworks_reduced_as_penalty";
const INSTEAD: Record<string, string> = {
  [STRIKE]: "With somebody on strike, SNAP can depend on the household's income from before the strike, which this calculation doesn't have. The local SNAP office can work it out.",
  [WIN]: "After a large cash lottery or gambling prize received while getting SNAP, a household can't get SNAP until it meets the income and resource limits again. The local SNAP office can say whether it does.",
  [ENDED]: "After CalWORKs ends, the county may continue the last CalFresh amount for up to five months, adjusted for the cash aid that ended. This calculation doesn't include that. The county can say which amount applies.",
  // 7 CFR 273.11(j): not for a paper, nor for what somebody can't do.
  [CUT]: "When CalWORKs is cut as a penalty, the cut alone doesn't raise CalFresh. This calculation doesn't have the cash aid from before the cut. The county can say which amount applies.",
};
const STOPS = [[CA, STRIKE], [CA, WIN], [CA, ENDED], [CA, CUT], [NY, STRIKE], [NY, WIN]];
const adult = { member_age: 40 };
const call = (program: string, facts: Facts, ...people: Facts[]) => ({
  program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
});

describe("facts that the app takes and no rule reads", () => {
  type Described = { inputs: Record<string, { slots: string[] }>; input_hints: Record<string, string> };

  it("are shown to the assistant with what they mean, and are no inputs of the rules", () => {
    expect(Object.keys(ADDED_FACTS)).toEqual([NY, CA]);
    for (const slug of [NY, CA]) {
      const program = getProgram(slug)!;
      const known = Object.values(program.inputs).flat().map(({ name }) => name);
      const { inputs, input_hints } = describeProgramPayload(program) as unknown as Described;
      for (const { name, means } of addedFacts(slug)) {
        expect(known).not.toContain(name);
        expect(inputs[program.primary_entity].slots).toContain(`${name}:bool`);
        expect(input_hints[name]).toBe(means);
      }
      const strike = describeProgramPayload(program, "striking") as unknown as Described;
      expect(strike.inputs[program.primary_entity].slots).toContain(`${STRIKE}:bool`);
      expect(Object.keys(strike.input_hints)).toEqual([STRIKE]);
    }
    // Whom the law doesn't count, the assistant leaves out: 7 CFR 273.1(e), 273.11(r) and 273.11(j).
    const means = Object.fromEntries(addedFacts(CA).map((one) => [one.name, one.means]));
    for (const words of ["a lockout", "can't work because of one", "60 or over", "unfit for work", "responsible for the care of a child under 6", "at least half time in a recognized school, training program or college", "unemployment benefits", "took part regularly in", "Having a job isn't such a reason"]) expect(means[STRIKE]).toContain(words);
    for (const words of ["was getting SNAP on the day somebody in it received a cash prize", "hasn't been approved again since", "wasn't getting SNAP when the money came"]) expect(means[WIN]).toContain(words);
    for (const words of ["though they could and had no good reason", "because of fraud", "still open", "was getting CalFresh when it happened", "Don't send it for a late or missing paper, for something that the person wasn't able to do, for a time limit or a child who isn't counted", "nor if that person has since become ineligible for CalWORKs for another reason", "their case is closed", "only on a move to another household within California"]) expect(means[CUT]).toContain(words);
    expect(addedFacts(CO)).toEqual([]);
    expect(addedFacts("constructor")).toEqual([]);
  });

  it("never reach the engine, wherever they stand", () => {
    for (const slug of [NY, CA]) {
      const program = getProgram(slug)!;
      const plain = call(slug, {}, adult, adult);
      const { request } = buildRequest({ ...plain, program });
      for (const { name } of addedFacts(slug)) {
        for (const value of [true, false]) {
          expect(buildRequest({ ...plain, program, facts: { ...plain.facts, [name]: value } }).request).toEqual(request);
          expect(buildRequest({ ...plain, program, members: [{ facts: adult }, { facts: { ...adult, [name]: value } }] }).request).toEqual(request);
        }
        expect(() => buildRequest({ ...plain, program, facts: { ...plain.facts, [name]: "yes" } })).toThrow(NotBooleanInputError);
        expect(() => buildRequest({ ...plain, program, members: [{ facts: { ...adult, [name]: 1 } }, { facts: adult }] })).toThrow(NotBooleanInputError);
      }
      let wrong: unknown;
      try {
        buildRequest({ ...plain, program, facts: { household_contains_a_striking_member: true } });
      } catch (error) {
        wrong = error;
      }
      expect(wrong).toBeInstanceOf(UnknownInputError);
      expect((wrong as UnknownInputError).suggestions).toContain(STRIKE);
    }
    expect(() => buildRequest({ ...call(NY, { [CUT]: true }, adult), program: getProgram(NY)! })).toThrow(UnknownInputError);
  });
});

describe.skipIf(!engineAvailable())("a strike, a large win, and CalWORKs that ended or was cut, on the compiled rules", () => {
  const context = { toolCallId: "snap-added-facts-test", messages: [] };
  type Result = { kind?: string; error?: string; value?: unknown; outputs?: Array<{ name: string; value: unknown }> };
  const compute = async (...args: Parameters<typeof call>) => (await createTools().compute.execute!(call(...args), context)) as Result;
  const lookup = async (output: string, ...args: Parameters<typeof call>) => (await createTools().lookup_value.execute!({ ...call(...args), output }, context)) as Result;
  const benefit = ({ outputs }: Result) => outputs?.find(({ name }) => name === "snap_benefit")?.value;
  const refused = (error: string) => ({ kind: "member_cannot_get_snap", error });
  const EARNED = "snap_gross_monthly_earned_income";

  it.each(STOPS)("%s: a yes to %s stands in place of the amount, said of the household or of somebody in it", async (program, fact) => {
    const households: Array<[Facts, ...Facts[]]> = [[{ [fact]: true }, adult], [{ [fact]: true }, adult, adult], [{}, adult, { ...adult, [fact]: true }], [{ [fact]: true }, { ...adult, [fact]: false }]];
    for (const [facts, ...people] of households) {
      expect(await compute(program, facts, ...people)).toMatchObject(refused(INSTEAD[fact]));
      for (const output of ["snap_benefit", "snap_eligible", "snap_net_income"]) expect(await lookup(output, program, facts, ...people), output).toMatchObject(refused(INSTEAD[fact]));
    }
    // A table's value stays, and a no changes nothing.
    expect((await lookup("snap_maximum_allotment", program, { [fact]: true }, adult)).value).toBe(298);
    expect(benefit(await compute(program, { [fact]: false }, adult))).toBe(298);
  }, 60_000);

  it.each(STOPS)("%s: beside %s the $0 of somebody who lives alone stays, unless the amount can be higher", async (program, fact) => {
    const result = await compute(program, { [fact]: true, [EARNED]: 9000 }, adult);
    if (fact === ENDED) expect(result).toMatchObject(refused(INSTEAD[fact]));
    else expect(benefit(result)).toBe(0);
    expect(await compute(program, { [fact]: true, [EARNED]: 9000 }, adult, adult)).toMatchObject(refused(INSTEAD[fact]));
  }, 60_000);

  it("has the sentence of each stated one, and the general sentence where somebody may be out for another reason", async () => {
    expect((await compute(CA, { [WIN]: true, [STRIKE]: true }, adult)).error).toBe(`${INSTEAD[STRIKE]} ${INSTEAD[WIN]}`);
    const violation = "household_member_disqualified_for_intentional_program_violation";
    for (const program of [CA, NY]) expect((await compute(program, { [STRIKE]: true, [violation]: true }, adult)).error).toBe(CANNOT_TELL);
  }, 60_000);

  it("holds for the rest of an answer in a chat, also for a call without the fact", async () => {
    const tools = createTools(undefined, [{ role: "user", text: "SNAP? No savings, and nobody is over 60 or disabled." }]);
    for (const facts of [{ [STRIKE]: true }, {}] as Facts[]) expect(await tools.compute.execute!(call(NY, facts, adult), context)).toMatchObject(refused(INSTEAD[STRIKE]));
  }, 60_000);
});
