/**
 * No "$0" and no "not eligible" from SNAP rules that leave a way to qualify out.
 *
 * Colorado takes households up to a higher gross income limit, most of them
 * without a savings limit. The pinned rules apply the lower limit and the
 * savings limit to everybody (the input that would lift them also lifts them
 * for members who bar the household, so the assistant can't set it). A result
 * that somebody qualifies holds either way; one that nobody does may be wrong.
 */
import { EngineError, readOutput, runCompiled } from "./engine";
import { buildRequest, queryKey, resolveOutput, type BuildOptions } from "./request-builder";
import { everybodyPasses, householdSize } from "./snap-members";

/** What the visitor reads in place of the result, by program. */
export const UNDETERMINED: Readonly<Record<string, string>> = {
  "us-co-snap":
    "Axiom can't tell yet whether this household can get SNAP in Colorado. Colorado has a higher income limit and often no savings limit, so please ask your county office.",
};

export type UndeterminedSnap = { error: string; kind: "snap_not_determined"; program: string; hint: string };

/** Whether the rules find the household eligible for more than $0. */
async function qualifies(options: BuildOptions): Promise<boolean> {
  const { program } = options;
  const outputs = ["snap_eligible", "snap_benefit"].map((name) => resolveOutput(program, name));
  const built = buildRequest({ ...options, extraOutputs: undefined, outputsOverride: outputs.map((o) => o.name), mode: "fast" });
  try {
    const { results } = await runCompiled(program.slug, built.request);
    const [eligible, benefit] = outputs.map((o) => {
      const value = results.find((r) => r.outputs?.[queryKey(o)] !== undefined)?.outputs[queryKey(o)];
      return value && readOutput(value);
    });
    return eligible?.outcome === "holds" && benefit?.numeric !== 0;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return false;
  }
}

/** Why a SNAP result may not be given for this household, or null. Somebody who
 *  lives alone and fails a rule about the person (citizenship, Social Security
 *  number, student, work) gets the rules' answer: no income limit changes it. */
export async function undeterminedSnap(options: BuildOptions): Promise<UndeterminedSnap | null> {
  const { program } = options;
  if (!Object.hasOwn(UNDETERMINED, program.slug)) return null;
  if (await qualifies(options)) return null;
  if (householdSize(options) === 1 && (await everybodyPasses(options, 1, false)) === false) return null;
  return {
    error: UNDETERMINED[program.slug],
    kind: "snap_not_determined",
    program: program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the household gets $0, isn't eligible or is over a limit, and don't look for the reason with another call.",
  };
}
