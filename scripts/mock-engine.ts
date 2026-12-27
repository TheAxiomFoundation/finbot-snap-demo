/** An engine for tests of the tools: it calculates nothing, and answers every
 *  member rule as for somebody who can get SNAP, and snap_eligible as met.
 *  Use it inside vi.mock("./engine", ...). */
import type { ExecutionRequest, ExecutionResponse, OutputValue } from "../src/lib/engine";

export type Outcome = "holds" | "not_holds" | undefined;

export const passing = (name: string): Outcome =>
  /^snap_member_\w*ineligible$|_exclusion_applies$/.test(name) ? "not_holds" : /^snap_member_\w*eligible$|^snap_eligible$/.test(name) ? "holds" : undefined;

/** `outcome` gives a rule's result for one entity ("person:2"); undefined
 *  leaves it out of the response. */
export function mockRun(outcome: (name: string, entity: string) => Outcome = passing) {
  return async (_slug: string, request: ExecutionRequest): Promise<ExecutionResponse> => ({
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map((query) => ({
      entity_id: query.entity_id,
      period: query.period as ExecutionResponse["results"][number]["period"],
      outputs: Object.fromEntries(
        query.outputs.flatMap((key): Array<[string, OutputValue]> => {
          const name = key.split("#").pop()!;
          const result = outcome(name, query.entity_id);
          return result ? [[key, { kind: "judgment", name, id: key, outcome: result }]] : [];
        })
      ),
    })),
  });
}
