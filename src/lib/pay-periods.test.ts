import { describe, expect, it } from "vitest";
import { getCatalog, getProgram } from "./catalog";
import { checkGrounding } from "./grounding";
import { PAY_PERIOD_RULES, payPeriodFactors, payPeriodInstruction, programsCalled } from "./pay-periods";
import { isPaused } from "./paused-programs";
import { buildSystemPrompt } from "./prompts";

describe("each state's own pay factors", () => {
  it.each(PAY_PERIOD_RULES.map((rule) => [rule.program, rule] as const))("%s still has the rule they come from", (program, rule) => {
    expect(getProgram(program)?.outputs.map((output) => output.id)).toContain(rule.ruleId);
  });

  it("match every factor the catalog states", () => {
    const stated = getCatalog().programs.flatMap((program) =>
      program.outputs.flatMap((output) => {
        const match = /(biweekly|semi-monthly|weekly)-to-monthly conversion using factor ([\d.]+)/.exec(output.source ?? "");
        return match && match[1] !== "semi-monthly" ? [[program.slug, match[1], Number(match[2])]] : [];
      }),
    );
    expect(stated).toEqual([["us-al-snap", "weekly", 4.3], ["us-al-snap", "biweekly", 2.15]]);
    for (const [program, period, factor] of stated) {
      expect(PAY_PERIOD_RULES.find((rule) => rule.program === program)?.[period as "weekly" | "biweekly"]).toBe(factor);
    }
  });
});

it("tells the model each state's factor, and 4.33 for the rest", () => {
  const line = payPeriodInstruction();
  expect(buildSystemPrompt()).toContain(line);
  // Alabama is paused: named again, without another edit, once it is back.
  expect(line.includes("Alabama SNAP (`us-al-snap`): weekly × 4.3, every two weeks × 2.15")).toBe(!isPaused("us-al-snap"));
  expect(line).toContain("Colorado SNAP (`us-co-snap`): weekly × 4.3, every two weeks × 2.15");
  expect(line).toContain("For every other program, those states' own other programs included: weekly × 4.33.");
});

it("knows the programs of a turn from its tool calls", () => {
  expect(programsCalled([{ args: { program: "us-co-snap" } }, { args: { program: "us-co-snap" } }, { args: null }, { args: { search: "x" } }])).toEqual(["us-co-snap"]);
  expect(payPeriodFactors(["us-co-snap"])).toEqual([4.3, 2.15]);
  expect(payPeriodFactors(["us-ny-snap"])).toEqual([4.33]);
  expect(payPeriodFactors(["us-co-tanf"])).toEqual([4.33]);
  expect(payPeriodFactors(["us-co-snap", "us-ny-snap"])).toEqual([4.3, 2.15, 4.33]);
  expect(payPeriodFactors([])).toEqual([4.33, 4.3, 2.15]);
});

describe("the check of a reply's figures", () => {
  // $500 a week: $2,150 at 4.3, $2,165 at 4.33.
  const invented = (amount: string, program: string) =>
    checkGrounding(`Monthly wages: ${amount}.`, [], "I earn $500 a week.", payPeriodFactors([program])).invented;

  it("follows the state", () => {
    expect(invented("$2,150", "us-co-snap")).toEqual([]);
    expect(invented("$2,165", "us-co-snap")).toEqual([2165]);
    expect(invented("$2,165", "us-ny-snap")).toEqual([]);
    expect(invented("$2,150", "us-ny-snap")).toEqual([2150]);
  });
  it("stays on 4.33 where no factor is given", () => {
    expect(checkGrounding("Monthly wages: $2,165.", [], "I earn $500 a week.").grounded).toBe(true);
  });
});
