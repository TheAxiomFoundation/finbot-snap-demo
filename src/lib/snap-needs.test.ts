import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { answers, engineAvailable, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { answerStream } from "./paused-answer";
import type { Facts } from "./request-builder";
import { SNAP_QUESTION, STATE_QUESTION, type ChatTurn } from "./snap-household";
import { createTools } from "./tools";

const [CA, CO, NY] = ["us-ca-snap", "us-co-snap", "us-ny-snap"];
const [RENT, COSTS, MANAGING] = ["rental_property_gross_income", "rental_property_business_costs", "average_rental_property_management_hours_per_week"];
const EARNED = "snap_countable_earned_income";
const ASKED: ChatTurn[] = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }];
const RENT_IS_EARNED =
  "In Colorado, rent counts as earnings if your household manages the property 20 hours a week or more. Axiom hasn't calculated SNAP with it yet. Your county can tell you the amount.";

describe.skipIf(!engineAvailable())("facts that count only together with another one, on the compiled rules", () => {
  type Result = { kind?: string; error?: string; value?: unknown; hint?: string; outputs?: Array<{ name: string; value: unknown }> };
  const context = { toolCallId: "snap-needs-test", messages: [] };
  const call = (program: string, facts: Facts, ...people: Facts[]) => ({
    program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: people.length, ...facts }, members: people.map((own) => ({ facts: own })),
  });
  const compute = async (args: ReturnType<typeof call>, tools = createTools()) => (await tools.compute.execute!(args, context)) as Result;
  const lookup = async (output: string, args: ReturnType<typeof call>, tools = createTools()) => (await tools.lookup_value.execute!({ ...args, output }, context)) as Result;
  /** The benefit, or the kind of what stands in its place. */
  const said = (result: Result) => result.kind ?? result.outputs?.find(({ name }) => name === "snap_benefit")?.value;
  /** What the visitor reads after these results if the assistant adds only this. */
  const read = async (results: Array<{ args: object; result: object }>, text = "Here is the result.") => {
    const parts = [...results.map((one) => ({ type: "tool-result", toolName: "compute", ...one })), { type: "step-finish", finishReason: "tool-calls" }, { type: "text-delta", textDelta: text }, { type: "step-finish", finishReason: "stop" }, { type: "finish" }];
    const stream = answerStream([{ role: "user", text: "How much SNAP?" }])({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    let all = "";
    for await (const part of convertArrayToReadableStream<object>(parts).pipeThrough(stream) as unknown as AsyncIterable<{ type: string; textDelta?: string }>) if (part.type === "text-delta") all += part.textDelta;
    return all;
  };

  describe("rent in Colorado", () => {
    const owner: Facts = { member_age: 55, member_is_us_citizen: true };
    const rent = (gross: number, costs: number, hours: number, more: Facts = {}): Facts => ({ household_shelter_costs_incurred: 700, [RENT]: gross, [COSTS]: costs, [MANAGING]: hours, ...more });

    // By hand: $1,000 of earnings less 20% and $209, and $700 of rent: $242. As other income it's $152.
    it.each([
      ["$1,000 after costs", 1500, 500, {}, 1000, 242],
      ["and wages of $400", 1500, 500, { [EARNED]: 400 }, 1400, 98],
      ["that the earnings already hold", 1500, 500, { [EARNED]: 1000 }, 1000, 242],
      ["$800 without costs", 800, 0, {}, 800, 298],
    ] as Array<[string, number, number, Facts, number, number]>)("counts as earnings from 20 hours of managing on: %s", async (_case, gross, costs, wages, earned, amount) => {
      const tools = createTools(undefined, ASKED);
      const first = await compute(call(CO, rent(gross, costs, 20, wages), owner), tools);
      expect(first).toMatchObject({ kind: "member_cannot_get_snap", error: RENT_IS_EARNED, until_corrected: true });
      expect(first.hint).toContain(`$${gross - costs} a month`);
      // No later call of the answer leaves it out or manages less.
      for (const facts of [{ household_shelter_costs_incurred: 700 }, rent(gross, costs, 10)]) expect(said(await compute(call(CO, facts, owner), tools))).toBe("member_cannot_get_snap");
      expect(said(await compute(call(CO, { household_shelter_costs_incurred: 700, [EARNED]: earned, [MANAGING]: 20 }, owner), tools))).toBe(amount);
    });

    it("is complete for the visitor if nothing else is calculated, and gone after the second call", async () => {
      const [args, right] = [call(CO, rent(1500, 500, 22), owner), call(CO, { household_shelter_costs_incurred: 700, [EARNED]: 1000, [MANAGING]: 22 }, owner)];
      const tools = createTools(undefined, ASKED);
      const [first, second] = [await compute(args, tools), await compute(right, tools)];
      expect(await read([{ args, result: first }], "You'd get $298.")).toContain(RENT_IS_EARNED);
      const after = await read([{ args, result: first }, { args: right, result: second }], "You'd get $242.");
      expect(after).toContain("$242");
      expect(after).not.toContain(RENT_IS_EARNED);
    });

    it("changes nothing under 20 hours, without a gain, for a table's value or in another State", async () => {
      expect(said(await compute(call(CO, rent(1500, 500, 19), owner)))).toBe(152);
      expect(said(await compute(call(CO, rent(500, 500, 22), owner)))).toBe(298);
      expect(said(await compute(call(CO, { household_shelter_costs_incurred: 700, [MANAGING]: 22 }, owner)))).toBe(298);
      expect((await lookup("snap_maximum_allotment", call(CO, rent(1500, 500, 22), owner))).value).toBe(298);
      expect(await lookup("snap_benefit", call(CO, rent(1500, 500, 22), owner))).toMatchObject({ error: RENT_IS_EARNED });
      for (const slug of [CA, NY]) expect(typeof said(await compute(call(slug, {}, owner)))).toBe("number");
    });
  });
});
