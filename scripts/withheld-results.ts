/**
 * Which results of a program the chatbot doesn't give, by the reason: for each
 * one, the results of the sections named in src/lib/withheld-results.json, every
 * one that reads them, directly or through other rules (unless the reason is
 * marked sections_only), and every one that
 * takes over a result through an input that nobody fills (`carried_by`). A
 * result with two reasons stands under the first. Beside them, the inputs that
 * nothing else reads, so that nobody is asked for them, and those that the
 * program's headline reads.
 *
 *   bun run withheld-results
 *
 * rewrites the lists from the compiled rules (bun run artifacts:fetch gets
 * them).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compiledRules, formulasOf, read, restingOn } from "./missing-numbers";

const LISTS = path.resolve(import.meta.dirname ?? __dirname, "..", "src", "lib", "withheld-results.json");

interface Reason { sections: string[]; sections_only?: boolean; carried_by: string[]; outputs: string[] }
export interface Withheld { headline?: string; reasons: Record<string, Reason>; inputs: string[]; headline_inputs: string[] }

export function withheldBy(slug: string, { headline, reasons }: Pick<Withheld, "headline" | "reasons">): Withheld {
  const rules = compiledRules(slug);
  const all = new Set<string>();
  const listed: Record<string, Reason> = {};
  for (const [reason, { sections, sections_only, carried_by }] of Object.entries(reasons)) {
    const outputs = new Set(rules.filter((rule) => sections.includes(rule.id.split("#")[0])).map((rule) => rule.name));
    for (const input of carried_by) for (const name of restingOn(rules, input)) outputs.add(name);
    for (let before = -1; !sections_only && before !== outputs.size; ) {
      before = outputs.size;
      for (const rule of rules) if ([...read(formulasOf(rule), "derived")].some((name) => outputs.has(name))) outputs.add(rule.name);
    }
    listed[reason] = { sections, ...(sections_only && { sections_only }), carried_by, outputs: [...outputs].filter((name) => !all.has(name)).sort() };
    for (const name of outputs) all.add(name);
  }
  const path = new Set(headline ? [headline] : []);
  for (const name of path) for (const next of read(formulasOf(rules.find((rule) => rule.name === name)!), "derived")) path.add(next);
  const inputs = (of: (name: string) => boolean) => [...new Set(rules.filter((rule) => of(rule.name)).flatMap((rule) => [...read(formulasOf(rule), "input")]))].sort();
  const others = new Set(inputs((name) => !all.has(name)));
  return {
    ...(headline && { headline }),
    reasons: listed,
    inputs: inputs((name) => all.has(name)).filter((name) => !others.has(name)),
    headline_inputs: inputs((name) => path.has(name)),
  };
}

if (process.argv[1]?.endsWith("withheld-results.ts")) {
  const lists = JSON.parse(readFileSync(LISTS, "utf8")) as Record<string, Withheld>;
  for (const [slug, entry] of Object.entries(lists)) lists[slug] = withheldBy(slug, entry);
  writeFileSync(LISTS, `${JSON.stringify(lists, null, 2)}\n`);
  for (const [slug, { reasons, inputs }] of Object.entries(lists)) {
    console.log(`${slug}: ${Object.entries(reasons).map(([reason, { outputs }]) => `${outputs.length} results (${reason})`).join(", ")}, ${inputs.length} inputs`);
  }
}
