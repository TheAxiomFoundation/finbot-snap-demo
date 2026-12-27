/** A query ends on the last day of its month or year, which is what the rules
 *  read as `period_end`; what is stated and who belongs to the household cover
 *  the time up to the next first day. */
import { describe, expect, it } from "vitest";

import { answers, engineAvailable } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram } from "./catalog";
import { monthInterval, runCompiled, yearInterval, type ExecutionRequest } from "./engine";
import { buildRequest, computeProgram } from "./request-builder";

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}

describe("the end of a period", () => {
  it("is the last day for the query and the next first day for what is stated", () => {
    for (const [month, last, next] of [
      ["2026-01", "2026-01-31", "2026-02-01"], ["2026-02", "2026-02-28", "2026-03-01"], ["2028-02", "2028-02-29", "2028-03-01"],
      ["2026-04", "2026-04-30", "2026-05-01"], ["2026-12", "2026-12-31", "2027-01-01"],
    ]) {
      const start = `${month}-01`;
      expect(monthInterval(month), month).toEqual({ interval: { start, end: next }, period: { period_kind: "month", start, end: last } });
    }
    expect(yearInterval(2026)).toEqual({
      interval: { start: "2026-01-01", end: "2027-01-01" }, period: { period_kind: "custom", name: "cy-2026", start: "2026-01-01", end: "2026-12-31" },
    });
  });

  it("goes into the request like that", () => {
    const { request } = buildRequest({ program: getProgram("us-ny-snap")!, period: "2026-01", ...answers("us-ny-snap"), members: [{}] });
    expect(new Set(request.queries.map((query) => query.period.end))).toEqual(new Set(["2026-01-31"]));
    expect(request.dataset.relations.length).toBeGreaterThan(0);
    for (const { interval } of [...request.dataset.inputs, ...request.dataset.relations]) expect(interval.end >= "2026-02-01").toBe(true);
  });
});

describe.skipIf(!hasEngine)("on the real engine", () => {
  it("Colorado: the first month's share counts the days of the month", async () => {
    const program = getProgram("us-co-snap")!;
    const names = ["snap_days_in_application_month", "snap_initial_month_proration_days", "snap_initial_month_prorated_allotment", "snap_allotment"];
    for (const [application_date, expected] of [
      ["2026-01-01", [31, 31, 298, 298]],
      ["2026-01-16", [31, 16, 153, 153]],
      // $9 for one day of 31. Less than $10 isn't paid.
      ["2026-01-31", [31, 1, 9, 0]],
    ] as const) {
      const { outputs } = await computeProgram({
        program, period: "2026-01", facts: { ...answers("us-co-snap").facts, initial_application_month: true, application_date }, outputsOverride: names,
      });
      expect(names.map((name) => outputs.find((o) => o.name === name)?.value), application_date).toEqual(expected);
    }
  });

  it("changes no result of any program, and no rule on the way to one", async () => {
    const dayAfter = (request: ExecutionRequest): ExecutionRequest => ({
      ...request,
      queries: request.queries.map((query) => ({
        ...query, period: { ...query.period, end: new Date(Date.parse(`${query.period.end}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) },
      })),
    });
    let rules = 0;
    for (const program of getCatalog().programs) {
      const { request } = buildRequest({ program, ...answers(program.slug) });
      const read = async (sent: ExecutionRequest) => (await runCompiled(program.slug, sent)).results.map(({ entity_id, outputs, trace }) => ({ entity_id, outputs, trace }));
      const [now, before] = [await read(request), await read(dayAfter(request))];
      expect(now, program.slug).toEqual(before);
      rules += now.reduce((sum, { trace }) => sum + Object.keys(trace ?? {}).length, 0);
    }
    expect(rules).toBeGreaterThan(getCatalog().programs.length);
  }, 60_000);
});
