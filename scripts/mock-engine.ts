/** An engine for tests of the tools: it calculates nothing, and answers every
 *  member rule as for somebody who can get SNAP, and snap_eligible as met.
 *  Use it inside vi.mock("./engine", ...). */
import type { ExecutionRequest, ExecutionResponse, OutputValue } from "../src/lib/engine";

export type Outcome = "holds" | "not_holds" | undefined;

export const passing = (name: string): Outcome =>
  /^snap_member_\w*ineligible$|_exclusion_applies$/.test(name) ? "not_holds" : /^snap_member_\w*eligible$|^snap_eligible$/.test(name) ? "holds" : undefined;

/** The same engine with one amount of SNAP for everybody. */
export const withBenefit = (amount: number, run = mockRun()) => async (slug: string, request: ExecutionRequest): Promise<ExecutionResponse> => {
  const response = await run(slug, request);
  request.queries.forEach(({ outputs }, i) => {
    const id = outputs.find((one) => /(^|#)snap_benefit$/.test(one));
    if (id) response.results[i].outputs[id] = { kind: "scalar", name: "snap_benefit", id, dtype: "decimal", value: { kind: "decimal", value: String(amount) } };
  });
  return response;
};

/** A mock that looks at a request's inputs sees one household at a time: a run can hold several (quick-runs.ts). */
export const byHousehold = (run: (slug: string, request: ExecutionRequest) => Promise<ExecutionResponse>) => async (slug: string, request: ExecutionRequest): Promise<ExecutionResponse> => {
  const of = (id: string) => id.split("~")[1] ?? "";
  const results = await Promise.all(request.queries.map(async (query) => {
    const own = of(query.entity_id);
    const dataset = { inputs: request.dataset.inputs.filter((one) => of(one.entity_id) === own), relations: request.dataset.relations.filter(({ tuple }) => of(tuple[1]) === own) };
    return (await run(slug, { ...request, dataset, queries: [query] })).results[0];
  }));
  return { metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null }, results };
};

/** `outcome` gives a rule's result for one entity ("person:2"); undefined
 *  leaves it out of the response. Who can get SNAP gets $100. */
export function mockRun(outcome: (name: string, entity: string) => Outcome = passing) {
  return async (_slug: string, request: ExecutionRequest): Promise<ExecutionResponse> => ({
    metadata: { requested_mode: request.mode, actual_mode: request.mode, fallback_reason: null },
    results: request.queries.map((query) => ({
      entity_id: query.entity_id,
      period: query.period as ExecutionResponse["results"][number]["period"],
      outputs: Object.fromEntries(
        query.outputs.flatMap((key): Array<[string, OutputValue]> => {
          const name = key.split("#").pop()!;
          if (name === "snap_benefit" && outcome("snap_eligible", query.entity_id) === "holds") return [[key, { kind: "scalar", name, id: key, dtype: "decimal", value: { kind: "decimal", value: "100" } }]];
          const result = outcome(name, query.entity_id);
          return result ? [[key, { kind: "judgment", name, id: key, outcome: result }]] : [];
        })
      ),
    })),
  });
}
