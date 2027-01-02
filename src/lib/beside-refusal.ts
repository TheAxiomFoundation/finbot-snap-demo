/** Only structured tool results reach a visitor beside a refused SNAP amount. */
import { getProgram } from "./catalog";
import type { ToolOutcome } from "./paused-answer";
import { labelFor, type ShapedOutput, type ShapedResult } from "./request-builder";
import { resultValue } from "./snap-given";
import { isTableValue, SNAP_TABLE_VALUES, type Household } from "./snap-household";
import { isOtherResult } from "./snap-member-facts";
import { homeKey, homeLabel, isAllotment } from "./snap-members";

type Call = Household & { program: string; period?: string };
export const callOf = (one: ToolOutcome) => one.args as Call;
export const keyOf = (one: ToolOutcome) => homeKey(callOf(one));

/** A second call for the refused household can't restore the benefit. The
 * tools compare separate lookups individually, including conditional ones. */
export function resultLines(outcomes: readonly ToolOutcome[], refused: readonly ToolOutcome[]): string[] {
  const lines = new Set<string>();
  for (const one of outcomes) {
    if (one.toolName !== "compute" && one.toolName !== "lookup_value") continue;
    const call = callOf(one);
    const program = getProgram(call.program);
    if (!program || !one.result) continue;
    const result = one.result as Partial<ShapedResult & ShapedOutput> & { error?: string; other_results?: ShapedOutput[]; compared_energy?: boolean };
    const outputs = result.error ? result.other_results ?? [] : result.outputs ?? [result];
    const blocked = refused.filter((other) => keyOf(other) === keyOf(one));
    for (const { name, label: ownLabel, value } of outputs) {
      if (!name || value == null) continue;
      if (!result.error && blocked.length && !isTableValue(program, name) && !isOtherResult(program, name)) {
        if (isAllotment(program, name) || one.toolName === "compute") continue;
        // A parallel call might have finished before the first mention of aid.
        if (SNAP_TABLE_VALUES.has(name) && !result.compared_energy && blocked.some((other) => (other.result as { kind?: string }).kind === "energy_aid_missing")) continue;
        if (blocked.some((other) => (other.result as { withheld_outputs?: string[] }).withheld_outputs?.includes(name))) continue;
      }
      const label = (ownLabel || labelFor(name)).replace(/\b(snap|oasdi)\b/gi, (word) => word.toUpperCase());
      const at = result.period ?? result.applied?.period ?? call.period;
      lines.add(`${homeLabel(call)}${at ? ` (${at})` : ""} — ${label} is ${resultValue(program, name, value)}.`);
    }
  }
  return [...lines];
}
