/**
 * The quick calculations of one tool call: the checks and comparisons beside
 * the main one. What is asked for at the same moment goes to the engine in one
 * run: a household once, with everything that is read from it, and several
 * households side by side. The same one never runs twice in a call. Where a run
 * of several fails or leaves somebody out, each goes by itself, so that an error
 * stays with its own.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { runCompiled, type ExecutionRequest, type ExecutionResponse, type InputRecord, type QueryRequest, type RelationRecord } from "./engine";
import type { BuildOptions } from "./request-builder";

interface Quick { slug: string; home: string; request: ExecutionRequest; answer: (found: Promise<ExecutionResponse>) => void }
const ofCall = new AsyncLocalStorage<{ asked: Map<string, Promise<ExecutionResponse>>; waiting: Quick[] }>();
/** A tool call with a place for its quick calculations. */
export const withQuickRuns = <R>(call: () => Promise<R>): Promise<R> => ofCall.run({ asked: new Map(), waiting: [] }, call);

/** The engine's answer to a request that was built from these options. Outside a tool call it goes out at once. */
export function quickRun({ program: { slug }, period, facts, members }: BuildOptions, request: ExecutionRequest): Promise<ExecutionResponse> {
  const store = ofCall.getStore();
  if (!store) return runCompiled(slug, request);
  const home = JSON.stringify([slug, period, facts, members]);
  const key = home + JSON.stringify(request.queries);
  const before = store.asked.get(key);
  if (before) return before;
  const found = new Promise<ExecutionResponse>((answer) => {
    if (store.waiting.length === 0) setImmediate(() => runAll(store.waiting.splice(0)));
    store.waiting.push({ slug, home, request, answer });
  });
  store.asked.set(key, found);
  return found;
}

function runAll(waiting: readonly Quick[]) {
  for (const slug of new Set(waiting.map((one) => one.slug))) {
    const some = waiting.filter((one) => one.slug === slug);
    const alone = ({ request }: Quick) => runCompiled(slug, request);
    const together = some.length > 1 ? runTogether(slug, some) : undefined;
    for (const [i, one] of some.entries()) one.answer(together ? together.then((all) => all[i], () => alone(one)) : alone(one));
  }
}

async function runTogether(slug: string, some: readonly Quick[]): Promise<ExecutionResponse[]> {
  const homes = [...new Set(some.map(({ home }) => home))];
  const inputs = new Map<string, InputRecord>();
  const relations = new Map<string, RelationRecord>();
  const queries = new Map<string, QueryRequest>();
  const asked = some.map(({ home, request }) => {
    // Every household has its own people: "person:1" is another one in each.
    const place = homes.indexOf(home), own = (id: string) => (place ? `${id}~${place}` : id);
    for (const one of request.dataset.inputs) inputs.set(`${one.name} ${own(one.entity_id)} ${one.interval.start}`, { ...one, entity_id: own(one.entity_id) });
    for (const one of request.dataset.relations) relations.set(`${one.name} ${one.tuple.map(own)} ${one.interval.start}`, { ...one, tuple: [own(one.tuple[0]), own(one.tuple[1])] });
    // What is read of one person or household is one query.
    return request.queries.map((query) => {
      const key = `${own(query.entity_id)} ${JSON.stringify(query.period)}`;
      queries.set(key, { ...query, entity_id: own(query.entity_id), outputs: [...new Set([...(queries.get(key)?.outputs ?? []), ...query.outputs])] });
      return [...queries.keys()].indexOf(key);
    });
  });
  const sent = [...queries.values()];
  const { metadata, results } = await runCompiled(slug, { mode: "fast", dataset: { inputs: [...inputs.values()], relations: [...relations.values()] }, queries: sent });
  return asked.map((found, i) => ({
    metadata,
    results: found.map((at, j) => {
      const { entity_id, period, outputs } = some[i].request.queries[j];
      const [own, ...more] = results.filter((one) => one.entity_id === sent[at].entity_id && one.period.start === period.start && one.period.end === period.end);
      if (!own || more.length > 0 || outputs.some((id) => !own.outputs[id])) throw new Error("A result is missing from the run.");
      return { ...own, entity_id, outputs: Object.fromEntries(outputs.map((id) => [id, own.outputs[id]])) };
    }),
  }));
}
