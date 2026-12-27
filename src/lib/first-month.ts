/**
 * SNAP for the month of the application, which counts only from the day of the
 * application.
 *
 * California's and New York's rules take that month's share as an input, 0
 * when nobody states it, so with the flag alone a household that qualifies got
 * $0. Colorado's benefit doesn't read the day. The tools then calculate a full
 * month and say so. Every other output is looked up as asked: Colorado has the
 * prorated allotment itself, from the date of the application.
 */
import type { BuildOptions, Facts, ShapedResult } from "./request-builder";

const SHARE = { flag: "household_initial_month", share: "snap_initial_month_prorated_allotment" };
const FIRST_MONTH: Record<string, { flag: string; share?: string; date?: string }> = {
  "us-ca-snap": SHARE,
  "us-ny-snap": SHARE,
  "us-co-snap": { flag: "initial_application_month", date: "application_date" },
};
const FULL_MONTH = "This is the amount for a full month. In the first month it may be less, depending on the day of the application";

/** The calculation to run when a SNAP benefit is asked for the first month
 *  without its share: the full month's, and the sentence that goes with it. */
export function fullMonth(asked: BuildOptions): { options: BuildOptions; note?: string } {
  const { program, facts, members, outputsOverride } = asked;
  const first = FIRST_MONTH[program.slug];
  if (!first || facts?.[first.flag] !== true || (first.share && Number(facts[first.share] ?? 0) > 0)) return { options: asked };
  if (outputsOverride && !outputsOverride.includes(program.primary_output)) return { options: asked };
  const without = (given: Facts = {}): Facts => Object.fromEntries(Object.entries(given).filter(([name]) => name !== first.flag && name !== first.date));
  return {
    options: { ...asked, facts: without(facts), members: members?.map((member) => ({ ...member, facts: without(member.facts) })) },
    note: `${FULL_MONTH}${first.share ? "; Axiom can't calculate that part yet" : ""}.`,
  };
}

/** The full month's result with the extra outputs as they were asked: one of
 *  them may be about the first month itself. */
export function withExtras(full: ShapedResult, asked: ShapedResult, published: readonly string[]): ShapedResult {
  const extras = asked.outputs.filter((o) => !published.includes(o.name));
  return {
    ...full,
    outputs: full.outputs.map((o) => extras.find((extra) => extra.name === o.name) ?? o),
    provenance: { ...full.provenance, ...Object.fromEntries(extras.flatMap((o) => (o.name in asked.provenance ? [[o.name, asked.provenance[o.name]]] : []))) },
  };
}
