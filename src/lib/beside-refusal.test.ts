/** What stays of an answer beside a refused SNAP amount. The cases on the compiled rules
 *  are in snap-needs.test.ts, those of the whole answer in paused-answer.test.ts. */
import { describe, expect, it } from "vitest";

import { figureLines, isFigure, saysNoMore, withoutRefusedAmounts } from "./beside-refusal";
import type { ToolOutcome } from "./paused-answer";

const CO = "us-co-snap";
const one = (args: object, result: object = {}, toolName = "compute"): ToolOutcome => ({ toolName, args: { program: CO, period: "2026-10", ...args }, result });
const look = (name: string, value: unknown, args: object = {}) => one(args, { name, value }, "lookup_value");
const costs = { household_size: 1, total_medical_expenses: 100, other_gain_or_benefit_payments: 1000 };
const older = [{ facts: { member_age: 70 } }];

describe("the same household in two calls", () => {
  const refused = one({ facts: costs, members: older });
  it("says no more than the refused one", () => {
    for (const args of [
      { facts: costs, members: older }, { facts: { ...costs, total_medical_expenses: 0 }, members: older }, { facts: { other_gain_or_benefit_payments: "1000" }, members: older },
      { facts: { ...costs, household_pays_electricity_utility_cost: false }, members: older }, { facts: { household_size: 1, member_age: 70 } }, { facts: {} }, {}, { facts: costs, members: older, period: undefined },
    ]) expect(saysNoMore(one(args), refused), JSON.stringify(args)).toBe(true);
  });
  it("is another one with another amount, size, month or State", () => {
    for (const args of [
      { facts: { ...costs, other_gain_or_benefit_payments: 600 }, members: older }, { facts: { ...costs, household_size: 2 } }, { facts: costs, members: [...older, ...older] },
      { facts: { ...costs, household_pays_electricity_utility_cost: true }, members: older }, { facts: costs, members: [{ facts: { member_age: 40 } }] }, { facts: costs, period: "2026-09" }, { facts: costs, program: "us-ny-snap" },
    ]) expect(saysNoMore(one(args), refused), JSON.stringify(args)).toBe(false);
    // A refusal whose facts nobody knows takes nothing with it.
    expect(saysNoMore(one({}), one({}))).toBe(false);
  });
});

describe("figures beside a refusal", () => {
  const refused = [one({ facts: costs, members: older })];
  it("are table values, and what isn't the benefit for the very same facts", () => {
    expect(isFigure(look("snap_standard_deduction", 209), refused)).toBe(true);
    expect(isFigure(look("medical_excess", 65, { facts: costs, members: older }), refused)).toBe(true);
    expect(isFigure(look("medical_excess", 0, { facts: { ...costs, total_medical_expenses: 0 }, members: older }), refused)).toBe(false);
    for (const name of ["snap_benefit", "snap_allotment", "snap_regular_month_allotment", "snap_allotment_before_minimum"]) expect(isFigure(look(name, 80, { facts: costs, members: older }), refused), name).toBe(false);
    expect(isFigure(look("snap_standard_deduction", null), refused)).toBe(false);
    expect(isFigure(one({}, { outputs: [] }), refused)).toBe(false);
  });
  it("are written once, with the size they are for", () => {
    const table = look("snap_maximum_allotment", 1183, { facts: { household_size: 5 } });
    expect(figureLines([table, table], "")).toEqual(["SNAP maximum allotment for 5 people: $1,183 a month."]);
    expect(figureLines([look("snap_standard_deduction", 209)], "")).toEqual(["SNAP standard deduction: $209 a month."]);
    expect(figureLines([table], "The most for five is **$1,183**.")).toEqual([]);
  });
});

describe("the text beside a refusal and a result that stands", () => {
  const snap = one({ facts: { other_gain_or_benefit_payments: 600 } }, { outputs: [{ name: "snap_benefit", value: 180 }] });
  const tax: ToolOutcome = { toolName: "compute", args: { program: "us-oasdi-wage-tax" }, result: { outputs: [{ name: "oasdi_wage_tax", value: 3360 }] } };
  const table = look("snap_standard_deduction", 209);
  const cut = (text: string, standing = [snap]) => withoutRefusedAmounts(text, { standing, figures: [table], words: "I get $1,000, or $600 from March on. We pay 450 in rent." });

  it("loses the sentences with another amount", () => {
    for (const text of ["You'd get $180.", "With $600 and rent of $450 you\u2019d get **$180**.", "The standard deduction is $209.", "Ask your county.\n\n- Rent: $450\n- Income: $1,000"]) expect(cut(text), text).toBe(text);
    expect(cut("With $600 you'd get $180. With $1,000 you'd get $80. Ask your county.")).toBe("With $600 you'd get $180. Ask your county.");
    expect(cut("**Your SNAP: $80 a month.**\n\nAsk your county.")).toBe("\nAsk your county.");
    for (const text of ["That leaves 80 dollars.", "About $80.50 a month.", "You'd get $209."]) expect(cut(text), text).toBe("");
  });
  it("beside another program's result loses only what is on SNAP", () => {
    expect(cut("Your tax is $3,360, or $280 a month. Your SNAP would be $80.", [tax])).toBe("Your tax is $3,360, or $280 a month.");
  });
});
