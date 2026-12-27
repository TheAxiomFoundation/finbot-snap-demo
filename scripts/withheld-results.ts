/**
 * Which results of a program hold a result that the chatbot doesn't give: the
 * results of the sections named in src/lib/withheld-results.json, every one
 * that reads them, directly or through other rules, and every one that takes
 * them over through an input (`carried_by`). Beside them, the inputs that
 * nothing else reads, so that nobody is asked for them, and those that the
 * program's headline reads.
 *
 *   bun run withheld-results
 *
 * rewrites the three lists from the compiled rules (bun run artifacts:fetch gets
 * them).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compiledRules, formulasOf, read, restingOn } from "./missing-numbers";

const LISTS = path.resolve(import.meta.dirname ?? __dirname, "..", "src", "lib", "withheld-results.json");

export interface Withheld { headline: string; sections: string[]; carried_by: string[]; outputs: string[]; inputs: string[]; headline_inputs: string[] }

export function withheldBy(slug: string, { headline, sections, carried_by }: Pick<Withheld, "headline" | "sections" | "carried_by">): Pick<Withheld, "outputs" | "inputs" | "headline_inputs"> {
  const rules = compiledRules(slug);
  const outputs = new Set(rules.filter((rule) => sections.includes(rule.id.split("#")[0])).map((rule) => rule.name));
  for (const input of carried_by) for (const name of restingOn(rules, input)) outputs.add(name);
  for (let before = -1; before !== outputs.size; ) {
    before = outputs.size;
    for (const rule of rules) if ([...read(formulasOf(rule), "derived")].some((name) => outputs.has(name))) outputs.add(rule.name);
  }
  const path = new Set([headline]);
  for (const name of path) for (const next of read(formulasOf(rules.find((rule) => rule.name === name)!), "derived")) path.add(next);
  const inputs = (of: (name: string) => boolean) => [...new Set(rules.filter((rule) => of(rule.name)).flatMap((rule) => [...read(formulasOf(rule), "input")]))].sort();
  const others = new Set(inputs((name) => !outputs.has(name)));
  return {
    outputs: [...outputs].sort(),
    inputs: inputs((name) => outputs.has(name)).filter((name) => !others.has(name)),
    headline_inputs: inputs((name) => path.has(name)),
  };
}

if (process.argv[1]?.endsWith("withheld-results.ts")) {
  const lists = JSON.parse(readFileSync(LISTS, "utf8")) as Record<string, Withheld>;
  for (const [slug, entry] of Object.entries(lists)) Object.assign(entry, withheldBy(slug, entry));
  writeFileSync(LISTS, `${JSON.stringify(lists, null, 2)}\n`);
  for (const [slug, { outputs, inputs }] of Object.entries(lists)) console.log(`${slug}: ${outputs.length} results, ${inputs.length} inputs`);
}
