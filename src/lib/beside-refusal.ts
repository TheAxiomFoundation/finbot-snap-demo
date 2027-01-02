/** Only structured tool results reach a visitor beside a refused SNAP amount. */
import { getProgram } from "./catalog";
import type { ToolOutcome } from "./paused-answer";
import { FIRST_MONTH_REASON } from "./missing-number";
import { evaluationMonth, labelFor, type ShapedOutput, type ShapedResult } from "./request-builder";
import { resultValue, type Given } from "./snap-given";
import { EXCESS_HEAT, WITH_ENERGY_AID } from "./snap-allowance";
import { isTableValue, SNAP_TABLE_VALUES, type Household } from "./snap-household";
import { isOtherResult } from "./snap-member-facts";
import { homeLabel, isAllotment, monthKey } from "./snap-members";
import { STANDARD_MEDICAL } from "./snap-needs";

type Call = Household & { program: string; period?: string };
export const callOf = (one: ToolOutcome) => one.args as Call;
export const keyOf = (one: ToolOutcome) => monthKey(callOf(one));
export const monthOf = (one: ToolOutcome) => evaluationMonth(getProgram(callOf(one).program), callOf(one).period);

/** Comparisons share the member error kind, but withhold only the affected
 * household's figures. Older results can lack the list of those figures. */
export function refusedProgram(one: ToolOutcome): string | null {
  const result = one.result as { kind?: string; error?: string; withheld_outputs?: string[] };
  if (result?.kind !== "member_cannot_get_snap" || result.withheld_outputs) return null;
  return [STANDARD_MEDICAL, WITH_ENERGY_AID, EXCESS_HEAT].includes(result.error ?? "") ? null : callOf(one).program;
}

/** A second call for the refused household can't restore the benefit. The
 * tools compare separate lookups individually, including conditional ones. */
export function resultLines(outcomes: readonly ToolOutcome[], refused: readonly ToolOutcome[]): string[] {
  const lines = new Set<string>();
  const barred = new Set(refused.map(refusedProgram));
  const months = new Set<string>();
  for (const one of outcomes) {
    if (one.toolName !== "compute" && one.toolName !== "lookup_value") continue;
    const call = callOf(one);
    const program = getProgram(call.program);
    if (!program || !one.result) continue;
    const result = one.result as Partial<ShapedResult & ShapedOutput> & { error?: string; other_results?: ShapedOutput[]; compared_energy?: boolean; taken_as_given?: Given };
    const outputs = result.error ? result.other_results ?? [] : result.outputs ?? [result];
    const blocked = refused.filter((other) => keyOf(other) === keyOf(one));
    for (const { name, label: ownLabel, value } of outputs) {
      if (!name || value == null) continue;
      const independent = isTableValue(program, name) || isOtherResult(program, name);
      if (barred.has(call.program) && !independent) continue;
      if (!result.error && blocked.length && !independent) {
        if (isAllotment(program, name) || one.toolName === "compute") continue;
        // A parallel call might have finished before the first mention of aid.
        if (SNAP_TABLE_VALUES.has(name) && !result.compared_energy && blocked.some((other) => (other.result as { kind?: string }).kind === "energy_aid_missing")) continue;
        if (blocked.some((other) => (other.result as { withheld_outputs?: string[] }).withheld_outputs?.includes(name))) continue;
      }
      const label = (ownLabel || labelFor(name)).replace(/\b(snap|oasdi)\b/gi, (word) => word.toUpperCase());
      const at = result.period ?? result.applied?.period ?? call.period;
      const given = isAllotment(program, name) ? result.taken_as_given : undefined;
      if (given?.full_month) months.add(given.full_month);
      lines.add(`${homeLabel(call)}${at ? ` (${at})` : ""} — ${label} is ${resultValue(program, name, value)}.`);
      for (const notice of result.applied?.disclosures ?? []) {
        if (notice !== FIRST_MONTH_REASON) lines.add(notice);
      }
      // Without a second question beside the one that waits for an answer.
      for (const note of [...(given?.sentences ?? []), ...(given?.printed_notes ?? [])]) if (!note.includes("?")) lines.add(note);
    }
  }
  return [...lines, ...months];
}
