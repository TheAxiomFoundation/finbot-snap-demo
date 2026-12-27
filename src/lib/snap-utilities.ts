/**
 * California's smaller utility allowances, which the pinned rules leave out: for
 * two utilities other than heating and cooling, or for a telephone alone (MPP
 * 63-502.363(d) and (e)). A result that they could raise says so.
 */
import { EngineError, readOutput, runCompiled } from "./engine";
import { buildRequest, queryKey, resolveOutput, type BuildOptions } from "./request-builder";

const HEATING = "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage";
/** The amounts, and the yes or no on income, that an allowance reaches. */
const REACHED = /^snap_(benefit|eligible|standard.*income_eligible|.*allotment.*)$/;
const NOT_COUNTED =
  "doesn't count California's smaller allowance for households that pay for other utilities, such as water, sewer, trash or a phone, but not for heating or cooling. If you pay for at least two of these, or for a phone,";

/** What the app writes after "This", or null where the allowance can't raise the
 *  result. The larger one, for heating or cooling, is tried in its place: if that
 *  changes nothing, the smaller one doesn't either. */
export async function utilityNote(options: BuildOptions, name: string, value: unknown): Promise<string | null> {
  const { program, facts } = options;
  const no = value === "not_holds" || value === 0;
  if (program.slug !== "us-ca-snap" || facts?.[HEATING] === true || !REACHED.test(name) || !(no || typeof value === "number")) return null;
  const { request } = buildRequest({ ...options, facts: { ...facts, [HEATING]: true }, extraOutputs: undefined, outputsOverride: [name], mode: "fast" });
  const key = queryKey(resolveOutput(program, name));
  try {
    const found = (await runCompiled(program.slug, request)).results.find((r) => r.outputs?.[key] !== undefined)?.outputs[key];
    const counted = found && readOutput(found);
    if (counted && counted.outcome !== "holds" && !(typeof value === "number" && (counted.numeric ?? 0) > value)) return null;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
  }
  return `${NOT_COUNTED} ${no ? "you might still qualify" : "your real amount may be higher"}. Your county office can tell you.`;
}
