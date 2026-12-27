/**
 * Which outputs rest on a number that the rules take as an input and the
 * release doesn't have: directly or through other rules, in any version of
 * their formula.
 *
 *   bun run missing-numbers
 *
 * rewrites the lists in src/lib/missing-number-outputs.json from the compiled
 * rules (bun run artifacts:fetch gets them). The file says which programs and
 * inputs. A list that comes out empty means that the rules no longer read the
 * input: delete it there and in src/lib/missing-number.ts.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname ?? __dirname, "..");
const ARTIFACTS = process.env.AXIOM_ARTIFACTS_DIR || path.join(ROOT, "engine", "artifacts");
const LISTS = path.join(ROOT, "src", "lib", "missing-number-outputs.json");

interface Rule { id: string; name: string; expr?: unknown; versions?: Array<{ expr: unknown }> }

/** The names of every input or rule that a formula reads. */
export function read(formula: unknown, kind: "input" | "derived", found = new Set<string>()): Set<string> {
  if (Array.isArray(formula)) formula.forEach((part) => read(part, kind, found));
  else if (formula !== null && typeof formula === "object") {
    const node = formula as { kind?: unknown; name?: unknown };
    if (node.kind === kind && typeof node.name === "string") found.add(node.name);
    Object.values(node).forEach((part) => read(part, kind, found));
  }
  return found;
}

/** A rule's formula in every version. */
export const formulasOf = ({ expr, versions = [] }: Rule) => [expr, ...versions.map((version) => version.expr)];

export function restingOn(rules: Rule[], input: string): string[] {
  const formulas = rules.map((rule) => ({ name: rule.name, parts: formulasOf(rule) }));
  const resting = new Set(formulas.filter(({ parts }) => read(parts, "input").has(input)).map(({ name }) => name));
  for (let before = -1; before !== resting.size; ) {
    before = resting.size;
    for (const { name, parts } of formulas) if ([...read(parts, "derived")].some((other) => resting.has(other))) resting.add(name);
  }
  return [...resting].sort();
}

const compiledFile = (slug: string) => path.join(ARTIFACTS, `${slug}.compiled.json`);
export const compiledRules = (slug: string): Rule[] => JSON.parse(readFileSync(compiledFile(slug), "utf8")).program.derived;
/** Whether the hosted engine is in use and the compiled rules aren't here. */
export const hostedOnly = (slugs: string[]) => Boolean(process.env.AXIOM_ENGINE_URL) && !slugs.every((slug) => existsSync(compiledFile(slug)));

if (process.argv[1]?.endsWith("missing-numbers.ts")) {
  const lists = JSON.parse(readFileSync(LISTS, "utf8")) as Record<string, Record<string, string[]>>;
  for (const [slug, inputs] of Object.entries(lists)) {
    for (const input of Object.keys(inputs)) inputs[input] = restingOn(compiledRules(slug), input);
  }
  writeFileSync(LISTS, `${JSON.stringify(lists, null, 2)}\n`);
  console.log(JSON.stringify(lists, null, 2));
}
