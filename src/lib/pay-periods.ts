/**
 * How weekly pay becomes monthly income. A state's SNAP rule can set its own
 * factors; everywhere else the app multiplies by 4.33.
 *
 * Only a state whose factors have been read in its encoded rule is listed.
 * Massachusetts, North Carolina and South Carolina have such a rule too, but
 * this repository's catalog doesn't hold their factors, so they stay on 4.33.
 */
import { isPaused } from "./paused-programs";

export const DEFAULT_WEEKLY_FACTOR = 4.33;

export interface PayPeriodRule {
  program: string;
  state: string;
  weekly: number;
  biweekly: number;
  source: string;
  /** The encoded rule the factors come from. */
  ruleId: string;
}

export const PAY_PERIOD_RULES: readonly PayPeriodRule[] = [
  {
    program: "us-al-snap",
    state: "Alabama",
    weekly: 4.3,
    biweekly: 2.15,
    source: "DHR POE manual, chapter 10, section 1002 C",
    ruleId: "us-al:policies/dhr/poe/chapter-10-determining-household-eligibility-and-benefit-levels/1002#monthly_income_from_weekly",
  },
  {
    program: "us-co-snap",
    state: "Colorado",
    weekly: 4.3,
    biweekly: 2.15,
    source: "10 CCR 2506-1, section 4.402",
    ruleId: "us-co:regulations/10-ccr-2506-1/4.402#snap_monthly_income_conversion_factor",
  },
];

/** The instruction to the model, one line. A paused program gets no run, so its
 *  factors stay out until it comes back. */
export function payPeriodInstruction(): string {
  const states = PAY_PERIOD_RULES.filter((rule) => !isPaused(rule.program)).map(
    (rule) => `${rule.state} SNAP (\`${rule.program}\`): weekly × ${rule.weekly}, every two weeks × ${rule.biweekly} (${rule.source})`,
  ).join("; ");
  return `Weekly pay to monthly income: the factor depends on the program you run. ${states}. For every other program, those states' own other programs included: weekly × ${DEFAULT_WEEKLY_FACTOR}. When you compare programs, convert the pay for each one separately.`;
}

/** The factors a reply may show for the programs it ran. A turn that ran none
 *  can go on from an earlier one, so any of them may be right there. */
export function payPeriodFactors(programs: Iterable<string>): number[] {
  const factors = new Set<number>();
  for (const program of programs) {
    const rule = PAY_PERIOD_RULES.find((item) => item.program === program);
    for (const factor of rule ? [rule.weekly, rule.biweekly] : [DEFAULT_WEEKLY_FACTOR]) factors.add(factor);
  }
  return factors.size > 0 ? [...factors] : payPeriodFactors(["", ...PAY_PERIOD_RULES.map((rule) => rule.program)]);
}

/** The programs named in a turn's tool calls. */
export function programsCalled(calls: Iterable<{ args: unknown }>): string[] {
  const programs = new Set<string>();
  for (const { args } of calls) {
    const program = (args as { program?: unknown } | null | undefined)?.program;
    if (typeof program === "string") programs.add(program);
  }
  return [...programs];
}
