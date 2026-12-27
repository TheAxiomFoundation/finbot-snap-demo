/**
 * SNAP for the month of the application, which counts only from the day of the
 * application.
 *
 * California's and New York's rules take that month's share as an input, 0
 * when nobody states it, so with the flag alone a household that qualifies got
 * $0. Colorado's benefit doesn't read the day. So once a benefit for the first
 * month has passed every check as asked, the tools calculate it for a full
 * month, and the app says under the answer what it leaves out. Every other
 * output stays as asked, Colorado's own prorated allotment included.
 */
import { computeProgram, type BuildOptions, type Facts, type ShapedResult } from "./request-builder";

const SHARE = { flag: "household_initial_month", share: "snap_initial_month_prorated_allotment" };
const FIRST_MONTH: Record<string, { flag: string; share?: string; date?: string }> = {
  "us-ca-snap": SHARE,
  "us-ny-snap": SHARE,
  "us-co-snap": { flag: "initial_application_month", date: "application_date" },
};

/** Printed by the app (paused-answer.ts), so it has to be true under any
 *  answer. */
export const FIRST_PAYMENT = "If SNAP starts during a month, the first payment covers only part of that month. Axiom can't calculate that part yet.";

/** What to give for a result calculated as asked: itself, or the full month's
 *  where it has a benefit for the first month and nobody stated its share. */
export async function orFullMonth(options: BuildOptions, result: ShapedResult): Promise<{ options: BuildOptions; result: ShapedResult; full_month?: true }> {
  const { program, facts, members } = options;
  const first = FIRST_MONTH[program.slug];
  if (!first || facts?.[first.flag] !== true || (first.share && facts[first.share] !== undefined)) return { options, result };
  const given = new Map(result.outputs.map((o) => [o.name, o.value]));
  if (!given.has(program.primary_output) || given.get("snap_eligible") === "not_holds") return { options, result };
  const without = (stated: Facts = {}): Facts => Object.fromEntries(Object.entries(stated).filter(([name]) => name !== first.flag && name !== first.date));
  const month = { ...options, facts: without(facts), members: members?.map((member) => ({ ...member, facts: without(member.facts) })) };
  const full = await computeProgram(month);
  // An output that was asked for beside the benefit can be about the first month itself.
  const extras = new Map(result.outputs.filter((o) => !program.certified_outputs.includes(o.name)).map((o) => [o.name, o]));
  return {
    options: month,
    result: {
      ...full,
      outputs: full.outputs.map((o) => extras.get(o.name) ?? o),
      provenance: { ...full.provenance, ...Object.fromEntries(Object.entries(result.provenance).filter(([name]) => extras.has(name))) },
    },
    full_month: true,
  };
}
