/**
 * Build-time catalog generator.
 *
 * Generalizes the old scripts/regenerate-co-snap-base.py across the programs
 * finbot presents from the pinned rulespec-us release. For each compiled
 * artifact it:
 *
 *   - lists every derived rule as a queryable output (legal id when present;
 *     composition glue rules are addressable by bare name);
 *   - walks the compiled IR to find every `{kind: "input"}` reference, grouped
 *     by entity scope (relation aggregators flip scope to the related entity);
 *   - infers each input's dtype from surrounding expression context and picks
 *     a default (fixture-mined where a composition .test.yaml exists in the
 *     corpus, dtype heuristic otherwise);
 *   - infers each relation's related entity by a 3-signal vote (derived refs
 *     inside aggregator bodies → their rule's entity; inputs shared between
 *     scopes; most-common non-primary entity fallback — warned);
 *   - reads `acknowledged_incomplete` from the program spec in the corpus
 *     checkout and corpus citation paths from every rulespec module.
 *
 * Inputs:  engine/artifacts/ (run `bun run artifacts:fetch` first) and a
 *          one-shot corpus tarball cached under .cache/ at the pinned sha.
 * Output:  src/lib/generated/catalog.json (committed).
 *
 * Run at pin-bump time: bun run artifacts:fetch && bun run catalog:generate
 */
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";

import { classifyAnnualParameter, groupAnnualUpdates, ruleEnds, type AnnualParameter } from "../src/lib/annual-updates";
import {
  type ArtifactLock,
  type ManifestProgram,
  loadVerifiedManifestSync,
  readVerifiedFileSync,
  resolveContainedPath,
  verifyDirectoryTreeSha256,
} from "../src/lib/artifact-integrity";
import { ASSUMED_MEMBER_SLOTS } from "../src/lib/assumed-slots";
import type { CatalogAnnualUpdate } from "../src/lib/catalog";
import { CATALOG_OVERLAY, GLOBAL_DEFAULT_OVERRIDES } from "../src/lib/catalog-overlay";
import { STOPS } from "../src/lib/stopped-results";

/** Global override keys that matched at least one slot across all programs. */
const matchedGlobalOverrides = new Set<string>();
/** Slots that get a `read_by` list (see CatalogInputSlot). */
const ASSUMED_SLOTS = new Set<string>(ASSUMED_MEMBER_SLOTS);

const ROOT = path.resolve(path.join(import.meta.dirname ?? __dirname, ".."));
const ARTIFACTS_DIR = path.join(ROOT, "engine", "artifacts");
const CACHE_DIR = path.join(ROOT, ".cache");
const OUTPUT_PATH = path.join(ROOT, "src", "lib", "generated", "catalog.json");

// Programs currently presented by finbot. Release artifacts can add programs
// independently; expand this list deliberately when adding them to the app.
const CATALOG_PROGRAM_SLUGS = new Set([
  "us-ak-tanf", "us-al-snap", "us-al-tanf", "us-ar-tanf",
  "us-az-snap", "us-az-tanf", "us-ca-snap", "us-ca-tanf",
  "us-co-snap", "us-co-tanf", "us-ct-tanf", "us-de-tanf",
  "us-fiit", "us-fl-snap", "us-fl-tca", "us-ga-snap",
  "us-ga-tanf", "us-il-scretd", "us-in-tanf", "us-ks-tanf",
  "us-ma-snap", "us-md-tca", "us-me-tanf", "us-nc-snap",
  "us-nh-income-tax", "us-ny-income-tax", "us-ny-snap", "us-ny-tanf",
  "us-oasdi-wage-tax", "us-sc-snap", "us-tn-snap", "us-tx-tanf",
  "us-us-tariff-duty", "us-ut-tanf",
]);

// ---------------------------------------------------------------------------
// Types mirrored into src/lib/catalog.ts. Keep in sync.
// ---------------------------------------------------------------------------

interface CatalogOutput {
  name: string;
  /** Legal id, e.g. "us:statutes/7/2017/a#snap_regular_month_allotment".
   *  Null for composition glue rules — query those by bare name. */
  id: string | null;
  entity: string;
  semantics: string;
  dtype: string | null;
  unit: string | null;
  period: string | null;
  source: string | null;
  certified: boolean;
  acknowledged_incomplete: boolean;
  /** For judgments: input facts in the rule's unconditional conjunction
   *  chain (through derived refs, depth-capped) with the values that satisfy
   *  them. What the LLM needs to make the judgment hold — e.g. the CTC
   *  qualifying-child SSN facts. An entry with `op` is an ordering test
   *  against a fixed threshold (`age gte 65`, or a constant derived rule
   *  such as the 1/2 abode fraction): it names the slot the rule reads, not
   *  a value to set. Disjunctive/conditional branches are not
   *  descended; `requires_partial` marks truncation. */
  requires?: Array<{ slot: string; value: boolean | number | string; op?: "gt" | "gte" | "lt" | "lte" }>;
  /** For judgments: one entry per `or` in the same chain — `rule` holds it,
   *  and it is met when every entry of any one `any_of` group holds. */
  requires_any?: Array<{ rule: string; any_of: Array<NonNullable<CatalogOutput["requires"]>> }>;
  /** Logic beyond `requires` and `requires_any` (an `or` with a branch they
   *  can't express, a `not`, a threshold that changes by period or reads a
   *  fact). */
  requires_partial?: boolean;
  /** For judgments: sub-judgments read only under `not` or as an `if`
   *  condition. One that fails is no reason this rule failed, so the trace
   *  walk behind `failed_because` does not follow it. */
  negated_judgments?: string[];
  /** For judgments: the rule's own tests of a member's age slot against a
   *  fixed threshold, reached through `and`/`or` only (`member_age lt 16`).
   *  An unstated age is 0, so every `lt`/`lte` test here holds for it. */
  age_tests?: Array<{ slot: string; value: number; op: "gt" | "gte" | "lt" | "lte" }>;
  /** For scalars: judgments whose failure makes the rule 0 — it is
   *  `if J then X else 0` (through its `then` branch and derived refs) in
   *  every formula version. */
  zero_unless?: string[];
  /** Earliest due date among annually reissued parameters this rule reaches. */
  annual_update_due?: string;
  /** The first day on which an amount this rule reaches no longer holds. */
  amounts_end?: string;
  /** The rule's dated formula versions (`effective_to` inclusive), when the
   *  compiled artifact carries any — the law the engine applies changes at
   *  each boundary. Absent for single-formula rules. */
  versions?: Array<{ effective_from: string; effective_to?: string }>;
}

interface CatalogInputSlot {
  name: string;
  dtype: "bool" | "integer" | "decimal" | "date" | "text";
  default: boolean | number | string;
  /** Where the default came from; omitted for the plain dtype heuristic. */
  default_source?: "fixture" | "table_min" | "overlay";
  /** Overlay default that changes on a date (a PeriodDefault overlay):
   *  `default` holds for periods that start before `before`. */
  default_by_period?: { before: string; otherwise: boolean | number | string };
  /** Enum-coded input: value → label mined from the branch each code selects
   *  (e.g. filing_status 1 → "income_tax_bracket_thresholds_joint"). */
  enum?: Record<string, string>;
  /** Non-bool values some rules compare this slot against for equality and
   *  the default does not satisfy (e.g. taxable_year_months = 12). */
  eq_hints?: Array<number | string>;
  /** Bool flag whose branches select different rules/parameters — a
   *  law-variant or regime switch, not a household fact. */
  variant_switch?: boolean;
  /** Not reachable from any certified output — setting it cannot change the
   *  headline numbers (diagnostic/auxiliary chains only). */
  aux?: boolean;
  /** Rules whose chain reads this slot (sorted). Listed only for
   *  ASSUMED_MEMBER_SLOTS, so a lookup can tell whether its output depends
   *  on an assumed fact; empty when no rule reads it. */
  read_by?: string[];
  /** Computed allowances a certified-path rule adds to this slot's value
   *  (`add(input, derived *allowance*)`), each with the on-path bool slots
   *  its chain reads. SNAP's standard utility allowance stands in for actual
   *  utility costs (7 CFR 273.9(d)(6)(iii)) on top of
   *  household_shelter_costs_incurred, so that slot takes rent or mortgage
   *  without utilities; a utility figure added to it counts twice. */
  added_allowances?: Array<{ rule: string; flags: string[] }>;
  /** On an added-allowance slot: the flags the encoding's own test case set
   *  true to claim the allowance, now defaulted to false (see
   *  claim-flag suppression in analyzeProgram). Setting them all true
   *  restates that case: us-az-snap needs four facts for its heating SUA. */
  allowance_claims?: string[];
}

interface CatalogRelation {
  name: string;
  /** Entity on the "many" side (e.g. Person). Null when inference failed. */
  related_entity: string | null;
  /** Tuple slot the related/member entity id occupies. */
  member_slot: number;
  /** Tuple slot the primary entity id occupies. */
  primary_slot: number;
  /** Whether any aggregator in the IR actually reads this relation. */
  used: boolean;
  /** Judgment rules referenced inside aggregators over this relation — the
   *  checks that decide whether a member counts (e.g. ctc_qualifying_child). */
  gate_judgments?: string[];
  /** The rules that count members over this relation through gates, one
   *  entry per rule (eitc_child_count through eitc_qualifying_child): a trace
   *  edge from that rule to one of its gates is a count of members. */
  aggregations?: CatalogAggregation[];
}

interface CatalogAggregation {
  rule: string;
  /** Gate judgments read inside the rule's aggregators over the relation. */
  gates: string[];
  /** Gates the rule reads exclusionary (`count(where: gate) == 0`, or under a
   *  `not`): no member holding one is the expected case. */
  exclusionary_gates?: string[];
  /** Gates the rule counts as a number of members (multiplied, subtracted,
   *  capped, or the rule's own value) rather than testing the count
   *  (`> 0`, `== 0`, all-of `count(where) == count()`): counting none of
   *  them gives the rule a different value, not a failed test. */
  quantity_gates?: string[];
  /** With quantity_gates: the rules that read this rule's value as a number,
   *  directly or through other rules that do (eitc_maximum, through
   *  eitc_capped_child_count). A rule that only compares it
   *  (eitc_demographic_eligible: `eitc_child_count > 0`) isn't one. */
  quantity_readers?: string[];
}

interface CatalogProgram {
  slug: string;
  jurisdiction: string;
  program_id: string;
  period: string;
  /** Default period for evaluation — differs from `period` when parameter
   *  coverage starts later than the certified period. */
  evaluation_period: string;
  display_name: string;
  description: string;
  spec_path: string;
  primary_entity: string;
  member_entity: string | null;
  entities: string[];
  relations: CatalogRelation[];
  certified_outputs: string[];
  acknowledged_incomplete: string[];
  primary_output: string;
  outputs: CatalogOutput[];
  /** Input slots grouped by entity scope. */
  inputs: Record<string, CatalogInputSlot[]>;
  counts: { derived: number; parameters: number; relations: number };
  /** Annually reissued parameters, grouped by when their next version is due. */
  annual_updates?: CatalogAnnualUpdate[];
}

// ---------------------------------------------------------------------------
// Display metadata — jurisdiction-level only, never per-program.
// ---------------------------------------------------------------------------

const STATE_NAMES: Record<string, string> = {
  us: "Federal", "us-ak": "Alaska", "us-al": "Alabama", "us-ar": "Arkansas",
  "us-az": "Arizona", "us-ca": "California", "us-co": "Colorado",
  "us-ct": "Connecticut", "us-dc": "District of Columbia", "us-de": "Delaware",
  "us-fl": "Florida", "us-ga": "Georgia", "us-hi": "Hawaii", "us-ia": "Iowa",
  "us-id": "Idaho", "us-il": "Illinois", "us-in": "Indiana", "us-ks": "Kansas",
  "us-ky": "Kentucky", "us-la": "Louisiana", "us-ma": "Massachusetts",
  "us-md": "Maryland", "us-me": "Maine", "us-mi": "Michigan",
  "us-mn": "Minnesota", "us-mo": "Missouri", "us-ms": "Mississippi",
  "us-mt": "Montana", "us-nc": "North Carolina", "us-nd": "North Dakota",
  "us-ne": "Nebraska", "us-nh": "New Hampshire", "us-nj": "New Jersey",
  "us-nm": "New Mexico", "us-nv": "Nevada", "us-ny": "New York",
  "us-oh": "Ohio", "us-ok": "Oklahoma", "us-or": "Oregon",
  "us-pa": "Pennsylvania", "us-ri": "Rhode Island", "us-sc": "South Carolina",
  "us-sd": "South Dakota", "us-tn": "Tennessee", "us-tx": "Texas",
  "us-ut": "Utah", "us-va": "Virginia", "us-vt": "Vermont",
  "us-wa": "Washington", "us-wi": "Wisconsin", "us-wv": "West Virginia",
  "us-wy": "Wyoming",
};

const PROGRAM_NAMES: Record<string, string> = {
  snap: "SNAP",
  tanf: "TANF",
  tca: "TCA (Temporary Cash Assistance)",
  fiit: "Individual Income Tax",
  "income-tax": "Income Tax",
  "oasdi-wage-tax": "OASDI Wage Tax",
  scretd: "Senior Citizens Real Estate Tax Deferral",
  "us-tariff-duty": "Tariff Duty",
};

function programDisplayName(jurisdiction: string, programId: string): string {
  const state = STATE_NAMES[jurisdiction] ?? jurisdiction;
  const program =
    PROGRAM_NAMES[programId] ?? programId.replace(/-/g, " ").toUpperCase();
  return `${state} ${program}`;
}

// ---------------------------------------------------------------------------
// IR walk
// ---------------------------------------------------------------------------

type IRNode = Record<string, unknown>;

const AGGREGATOR_INNER_KEYS = ["where", "value", "expr"] as const;

function isAggregator(node: IRNode): boolean {
  return typeof node.relation === "string" && typeof node.kind === "string";
}

/** Yield every node in the IR with its parent and current entity scope.
 *  `relationEntity` maps relation name → related entity; descending into an
 *  aggregator's inner expression flips scope to that entity. */
function* walkRefs(
  node: unknown,
  parent: IRNode | null,
  scope: string,
  relationEntity: Map<string, string>
): Generator<{ node: IRNode; parent: IRNode | null; scope: string }> {
  if (Array.isArray(node)) {
    for (const child of node) yield* walkRefs(child, parent, scope, relationEntity);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const n = node as IRNode;
  yield { node: n, parent, scope };
  if (isAggregator(n)) {
    const inner = relationEntity.get(n.relation as string) ?? scope;
    for (const key of AGGREGATOR_INNER_KEYS) {
      if (key in n) yield* walkRefs(n[key], n, inner, relationEntity);
    }
    return;
  }
  for (const value of Object.values(n)) {
    yield* walkRefs(value, n, scope, relationEntity);
  }
}

// ---------------------------------------------------------------------------
// Dtype inference — port of the Python infer_dtype ranking.
// ---------------------------------------------------------------------------

const NUMERIC_PARENT_KINDS = new Set([
  "add", "sub", "mul", "div", "min", "max", "floor", "ceil", "ratio",
  "currency", "abs", "round", "sum", "sum_related", "parameter_lookup",
]);
const BOOL_EXPR_KINDS = new Set(["and", "or", "not", "comparison", "any_where", "all_where"]);
const DATE_PARENT_KINDS = new Set([
  "date_add_days", "days_between", "period_start", "period_end",
]);
const DTYPE_RANK: Record<string, number> = {
  integer: 5, decimal: 4, date: 3, text: 2, bool: 1,
};

/** Static result dtype of an expression, where determinable. Used to type
 *  inputs that sit in `if` branches: the sibling branch's type is the best
 *  signal (e.g. `if itemizes then salt+misc else input(standard_deduction)` —
 *  standard_deduction must be numeric or the engine's branch-type check
 *  rejects the whole rule). */
function staticDtypeOf(
  node: unknown,
  ruleDtypes: Map<string, string | null | undefined>,
  depth = 0
): CatalogInputSlot["dtype"] | null {
  if (depth > 6 || node === null || typeof node !== "object" || Array.isArray(node)) return null;
  const n = node as IRNode;
  const kind = n.kind as string | undefined;
  if (!kind) return null;
  if (kind === "literal") {
    const sub = (n.value as IRNode | undefined)?.kind as string | undefined;
    if (sub === "integer" || sub === "decimal" || sub === "bool" || sub === "text" || sub === "date") return sub;
    return null;
  }
  if (kind === "count_related") return "integer";
  if (NUMERIC_PARENT_KINDS.has(kind)) return "decimal";
  if (BOOL_EXPR_KINDS.has(kind)) return "bool";
  if (kind === "if") {
    return (
      staticDtypeOf(n.then_expr, ruleDtypes, depth + 1) ??
      staticDtypeOf(n.else_expr, ruleDtypes, depth + 1)
    );
  }
  if (kind === "derived") {
    const dtype = ruleDtypes.get(n.name as string);
    if (dtype === "integer" || dtype === "decimal" || dtype === "date" || dtype === "text") return dtype;
    if (dtype === "judgment" || dtype === "bool") return "bool";
    return null;
  }
  return null;
}

function inferDtype(
  parent: IRNode | null,
  inputNode: IRNode,
  ruleDtypes: Map<string, string | null | undefined>
): CatalogInputSlot["dtype"] {
  const kind = parent?.kind as string | undefined;
  if (kind === "and" || kind === "or" || kind === "not") return "bool";
  if (kind && DATE_PARENT_KINDS.has(kind)) return "date";
  if (kind === "if" && parent) {
    if (parent.condition === inputNode) return "bool";
    // Type the branch from its sibling — the engine requires both branches to
    // share a dtype.
    const sibling = parent.then_expr === inputNode ? parent.else_expr : parent.then_expr;
    const siblingType = staticDtypeOf(sibling, ruleDtypes);
    if (siblingType) return siblingType;
  }
  if (kind === "comparison" && parent) {
    // Read the literal type of the *other* operand, e.g. `member_age >= 60`.
    for (const side of ["left", "right"]) {
      const operand = parent[side];
      if (operand === inputNode || typeof operand !== "object" || operand === null) continue;
      const sibling = operand as IRNode;
      if (sibling.kind === "literal") {
        const inner = (sibling.value ?? {}) as IRNode;
        const sub = inner.kind as string;
        if (sub === "integer" || sub === "decimal" || sub === "bool" || sub === "text" || sub === "date") {
          return sub;
        }
      }
    }
    // Non-literal siblings: use the sibling expression's static type, then
    // fall back to "ordering comparisons are numeric"
    // (`member_weekly_work_hours >= param(...)`).
    for (const side of ["left", "right"]) {
      const operand = parent[side];
      if (operand === inputNode) continue;
      const siblingType = staticDtypeOf(operand, ruleDtypes);
      if (siblingType) return siblingType;
    }
    const op = parent.op as string | undefined;
    if (op === "gt" || op === "gte" || op === "lt" || op === "lte") return "decimal";
  }
  if (kind && NUMERIC_PARENT_KINDS.has(kind)) return "decimal";
  return "bool";
}

function defaultFor(dtype: CatalogInputSlot["dtype"], periodStart: string): boolean | number | string {
  switch (dtype) {
    case "bool": return false;
    case "integer": return 0;
    case "decimal": return 0;
    case "date": return periodStart;
    case "text": return "";
  }
}

// ---------------------------------------------------------------------------
// Corpus checkout (tarball at the pinned sha)
// ---------------------------------------------------------------------------

function ensureCorpusCheckout(
  lock: Pick<ArtifactLock, "repo" | "corpus_sha" | "corpus_tree_sha256">
): string {
  const repoName = lock.repo.split("/")[1];
  const expectedTopDir = `${repoName}-${lock.corpus_sha}`;
  const dir = path.join(CACHE_DIR, expectedTopDir);
  if (existsSync(dir)) {
    verifyDirectoryTreeSha256(dir, lock.corpus_tree_sha256, `cached corpus checkout ${dir}`);
    return dir;
  }
  console.log(`==> downloading corpus tarball @ ${lock.corpus_sha.slice(0, 12)}`);
  mkdirSync(CACHE_DIR, { recursive: true });
  const staging = mkdtempSync(path.join(CACHE_DIR, ".corpus-staging-"));
  try {
    const tarPath = path.join(staging, `${expectedTopDir}.tar.gz`);
    execFileSync("curl", [
      "-sSfL",
      `https://codeload.github.com/${lock.repo}/tar.gz/${lock.corpus_sha}`,
      "-o", tarPath,
    ]);
    const extractDir = path.join(staging, "extract");
    mkdirSync(extractDir, { recursive: true });
    execFileSync("tar", ["-xzf", tarPath, "-C", extractDir]);
    const extractedEntries = readdirSync(extractDir);
    if (extractedEntries.length !== 1 || extractedEntries[0] !== expectedTopDir) {
      throw new Error(
        `unexpected tarball top-level entries: ${JSON.stringify(extractedEntries)}`
      );
    }
    const stagedDir = path.join(extractDir, expectedTopDir);
    verifyDirectoryTreeSha256(stagedDir, lock.corpus_tree_sha256, `extracted corpus checkout ${dir}`);
    renameSync(stagedDir, dir);
    return dir;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** One amount from a rule file at the pinned commit, by its legal id. */
function ruleAmount(corpusDir: string, id: string): { value: number; from: string; to?: string } {
  const [source, name] = id.split("#");
  const file = resolveContainedPath(corpusDir, `${source.replace(":", "/")}.yaml`, "corpus checkout");
  const { rules = [] } = YAML.parse(readFileSync(file, "utf8")) as {
    rules?: Array<{ name?: string; versions?: Array<{ effective_from?: string; effective_to?: string; formula?: unknown }> }>;
  };
  const version = rules.find((rule) => rule.name === name)?.versions?.at(-1);
  const formula = String(version?.formula ?? "").trim();
  if (!version?.effective_from || !/^\d+(\.\d+)?$/.test(formula)) throw new Error(`${id} doesn't hold one amount`);
  return { value: Number(formula), from: version.effective_from, ...(version.effective_to && { to: version.effective_to }) };
}

/** Walk every rulespec YAML in the corpus and map legal-id prefixes
 *  (`us-co:regulations/10-ccr-2506-1/4.207.3`) onto declared
 *  corpus_citation_path values. Regex extraction — the fields are simple
 *  scalars and full YAML parsing of ~10k files is needlessly slow. */
function collectCorpusPaths(corpusDir: string): Record<string, string> {
  const corpusPaths: Record<string, string> = {};
  const jurisdictions = readdirSync(corpusDir).sort().filter((name) =>
    /^us(-[a-z]{2})?$/.test(name) && statSync(path.join(corpusDir, name)).isDirectory()
  );
  const walk = (dir: string, visit: (file: string) => void) => {
    // Directory order differs across filesystems. Keep the citation map's
    // serialization stable so catalog freshness checks work on macOS/Linux.
    const entries = readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p, visit);
      else if (entry.name.endsWith(".yaml") && !entry.name.endsWith(".test.yaml")) visit(p);
    }
  };
  for (const jurisdiction of jurisdictions) {
    const root = path.join(corpusDir, jurisdiction);
    walk(root, (file) => {
      const text = readFileSync(file, "utf8");
      if (!/^format:\s*rulespec\/v1/m.test(text)) return;
      let match = text.match(/^\s*corpus_citation_path:\s*["']?([^\s"'#]+)/m);
      if (!match) {
        // corpus_citation_paths: [a, b] or a dash list — take the first entry.
        const listMatch = text.match(
          /^\s*corpus_citation_paths:\s*(?:\[\s*["']?([^\s,\]"']+)|\n\s*-\s*["']?([^\s"'#]+))/m
        );
        if (listMatch) match = [listMatch[0], listMatch[1] ?? listMatch[2]];
      }
      if (!match) return;
      const rel = path.relative(root, file).replace(/\.yaml$/, "");
      corpusPaths[`${jurisdiction}:${rel}`] = match[1];
    });
  }
  return corpusPaths;
}

/** Mine dtypes + defaults from a composition test fixture's first case.
 *  Returns {local_input_name: {dtype, default}}. */
function mineFixture(fixturePath: string): Map<string, { dtype: CatalogInputSlot["dtype"]; default: boolean | number | string }> {
  const mined = new Map<string, { dtype: CatalogInputSlot["dtype"]; default: boolean | number | string }>();
  const doc = YAML.parse(readFileSync(fixturePath, "utf8"));
  const firstCase = Array.isArray(doc) ? doc[0] : doc;
  if (!firstCase || typeof firstCase !== "object") return mined;

  const jsDtype = (v: unknown): CatalogInputSlot["dtype"] => {
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return Number.isInteger(v) ? "integer" : "decimal";
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return "date";
    return "text";
  };
  const collect = (scope: Record<string, unknown>) => {
    for (const [fullId, value] of Object.entries(scope)) {
      if (fullId.includes("#input.")) {
        const local = fullId.split("#input.")[1];
        if (!mined.has(local) && (typeof value === "boolean" || typeof value === "number" || typeof value === "string")) {
          mined.set(local, { dtype: jsDtype(value), default: value });
        }
      } else if (fullId.includes("#relation.") && Array.isArray(value)) {
        for (const member of value) {
          if (member && typeof member === "object") collect(member as Record<string, unknown>);
        }
      }
    }
  };
  const input = (firstCase as Record<string, unknown>).input;
  if (input && typeof input === "object") collect(input as Record<string, unknown>);
  return mined;
}

// ---------------------------------------------------------------------------
// Per-program analysis
// ---------------------------------------------------------------------------

interface DerivedRule {
  id: string | null;
  name: string;
  entity?: string;
  dtype?: string | null;
  unit?: string | null;
  period?: string | null;
  source?: string | null;
  semantics?: string;
  expr?: unknown;
  versions?: Array<{ expr?: unknown; effective_from?: string | null; effective_to?: string | null }>;
}

/** `expr` is the latest formula; older periods can read different facts and
 *  parameters. Catalog discovery must cover the union of all formulas. */
function ruleExpressions(rule: DerivedRule): unknown[] {
  return [rule.expr, ...(rule.versions ?? []).map((version) => version.expr)];
}

const PRIMARY_OUTPUT_SUFFIX =
  /(^|_)(benefit|allotment|award|payment|tax|credit|grant|amount)$/;

function analyzeProgram(
  manifestProgram: ManifestProgram,
  corpusDir: string,
  warnings: string[]
): CatalogProgram {
  const slug = manifestProgram.artifact.replace(/\.compiled\.json$/, "");
  const artifact = JSON.parse(
    readVerifiedFileSync(
      path.join(ARTIFACTS_DIR, manifestProgram.artifact),
      manifestProgram.artifact_sha256,
      manifestProgram.artifact
    ).toString("utf8")
  );
  const program = artifact.program as {
    module?: { summary?: string };
    relations: Array<{ name: string; arity: number }>;
    parameters: unknown[];
    derived: DerivedRule[];
  };
  const rules = program.derived;
  const ruleByName = new Map(rules.map((r) => [r.name, r]));
  const overlay = CATALOG_OVERLAY[slug] ?? {};
  const warn = (msg: string) => warnings.push(`${slug}: ${msg}`);

  // -- Certified outputs -----------------------------------------------------
  const certified = new Set(manifestProgram.outputs);
  for (const name of certified) {
    if (!ruleByName.has(name)) warn(`certified output ${name} not found among derived rules`);
  }

  // -- acknowledged_incomplete + fixtures from the program spec ---------------
  const specFile = resolveContainedPath(corpusDir, manifestProgram.spec_path, "corpus checkout");
  const specRaw = readVerifiedFileSync(
    specFile,
    manifestProgram.spec_sha256,
    manifestProgram.spec_path
  ).toString("utf8");
  const spec = YAML.parse(specRaw) as {
    acknowledged_incomplete?: string[];
    scope?: Record<string, string[]>;
  };
  const acknowledgedIncomplete = spec.acknowledged_incomplete ?? [];
  const fixtureCandidates: string[] = [];
  // Composition-style fixtures (full coherent scenarios) sit beside scope
  // entries that look like fiscal-year compositions, in the jurisdiction dir.
  for (const entries of Object.values(spec.scope ?? {})) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry !== "string" || !/fy-\d{4}/.test(entry)) continue;
      const fixture = resolveContainedPath(
        corpusDir,
        path.join(manifestProgram.jurisdiction, `${entry}.test.yaml`),
        "corpus checkout"
      );
      if (existsSync(fixture)) fixtureCandidates.push(fixture);
    }
  }

  // -- Relation related-entity inference (3-signal vote) ---------------------
  // Signal 1: derived refs inside aggregator bodies → their rule's entity.
  // Signal 2: inputs inside aggregator bodies that also appear directly in
  //           rules of some other entity → that entity.
  // Signal 3 (fallback, warned): most common non-primary entity in the program.
  const directInputEntities = new Map<string, Set<string>>(); // input name → entities whose rules use it directly
  for (const rule of rules) {
    const entity = rule.entity ?? "Household";
    for (const { node, scope } of walkRefs(ruleExpressions(rule), null, entity, new Map())) {
      // walkRefs without relation entities keeps aggregator-inner scope at the
      // outer entity — filter those out by skipping nodes under aggregators is
      // complex; instead only record refs whose scope equals the rule entity
      // AND that aren't inside an aggregator. Simplification: aggregator-inner
      // refs are few; the vote tolerates the noise.
      if (node.kind === "input" && scope === entity) {
        const name = node.name as string;
        if (!directInputEntities.has(name)) directInputEntities.set(name, new Set());
        directInputEntities.get(name)!.add(entity);
      }
    }
  }

  const relationVotes = new Map<string, Map<string, number>>();
  const relationSlots = new Map<string, { member_slot: number; primary_slot: number }>();
  const relationOuterEntities = new Map<string, Set<string>>();
  const relationBodyInputs = new Map<string, Set<string>>();
  const relationGateJudgments = new Map<string, Set<string>>();
  /** Per relation, the rules aggregating over it through gates: which gates
   *  each reads exclusionary (a member holding the gate pushes the rule
   *  toward failing: `count(where: gate) == 0`, or a `not` around the gate or
   *  the count) and which it counts as a quantity. */
  const relationAggregations = new Map<
    string,
    Map<string, { gates: Set<string>; exclusionary: Set<string>; quantity: Set<string> }>
  >();
  const literal = (n: unknown): unknown =>
    (n as IRNode | null)?.kind === "literal" ? ((n as IRNode).value as IRNode | undefined)?.value : undefined;
  /** A numeric literal's value; decimal literals carry theirs as a string. */
  const numeric = (n: unknown): number | undefined => {
    const value = literal(n);
    if (typeof value === "number") return value;
    return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined;
  };
  /** Whether `child` reads opposite to `parent`'s own polarity: a `not`'s
   *  operand, what a `sub` subtracts, a side compared `== false`/`!= true`. */
  const flips = (parent: IRNode, child: unknown): boolean => {
    if (parent.kind === "not") return true;
    if (parent.kind === "sub") return child === parent.right;
    if (parent.kind !== "comparison" || (child !== parent.left && child !== parent.right)) return false;
    const other = literal(child === parent.left ? parent.right : parent.left);
    return (parent.op === "eq" && other === false) || (parent.op === "ne" && other === true);
  };
  const visitPolarity = (
    n: unknown,
    negated: boolean,
    onNode: (node: IRNode, negated: boolean, parent: IRNode | null) => boolean,
    parent: IRNode | null = null
  ) => {
    if (Array.isArray(n)) { n.forEach((item) => visitPolarity(item, negated, onNode, parent)); return; }
    if (n === null || typeof n !== "object") return;
    const obj = n as IRNode;
    if (!onNode(obj, negated, parent)) return;
    for (const value of Object.values(obj)) visitPolarity(value, flips(obj, value) ? !negated : negated, onNode, obj);
  };
  /** Aggregator nodes of one rule read exclusionary: flipped an odd number
   *  of times on the way down, or the count side of a test for zero. */
  const exclusionaryAggregators = (exprs: unknown[]): Set<IRNode> => {
    const found = new Set<IRNode>();
    const zeroTest = (cmp: IRNode | null, count: IRNode): boolean => {
      if (cmp?.kind !== "comparison") return false;
      const op = cmp.op as string;
      if (cmp.left === count) {
        return (numeric(cmp.right) === 0 && (op === "eq" || op === "lte")) || (numeric(cmp.right) === 1 && op === "lt");
      }
      if (cmp.right === count) {
        return (numeric(cmp.left) === 0 && (op === "eq" || op === "gte")) || (numeric(cmp.left) === 1 && op === "gt");
      }
      return false;
    };
    visitPolarity(exprs, false, (node, negated, parent) => {
      if (!isAggregator(node)) return true;
      if (negated !== zeroTest(parent, node)) found.add(node);
      return false;
    });
    return found;
  };
  const isJudgmentRule = (rule: DerivedRule | undefined) => rule?.semantics === "judgment" || rule?.dtype === "judgment";
  /** Whether a comparison reads `side` as a number. It tests it instead when
   *  the other side is a zero or a one in a test for zero or for any
   *  (`count > 0`, `count == 0`, `count >= 1`), or is another aggregator
   *  (all-of `count(where) == count()`). Any other literal or value reads it
   *  as a number: eitc_maximum picks its amount by
   *  `eitc_capped_child_count == 1`, `== 2`. So does a side nested in
   *  arithmetic. */
  const comparisonReadsAsNumber = (cmp: IRNode, side: unknown): boolean => {
    if (side !== cmp.left && side !== cmp.right) return true;
    const onLeft = side === cmp.left;
    const other = onLeft ? cmp.right : cmp.left;
    const value = numeric(other);
    if (value !== undefined) {
      const op = cmp.op as string;
      const zeroOps = onLeft ? ["eq", "ne", "lte", "gt"] : ["eq", "ne", "gte", "lt"];
      const oneOps = onLeft ? ["lt", "gte"] : ["gt", "lte"];
      return !((value === 0 && zeroOps.includes(op)) || (value === 1 && oneOps.includes(op)));
    }
    return !isAggregator(other as IRNode);
  };
  /** Walk `n` with the nearest comparison above each node, calling `onRead`
   *  for each derived ref and aggregator with whether that read is a number. */
  const visitReads = (
    n: unknown,
    cmp: IRNode | null,
    onRead: (node: IRNode, asNumber: boolean) => void
  ) => {
    if (Array.isArray(n)) { n.forEach((item) => visitReads(item, cmp, onRead)); return; }
    if (n === null || typeof n !== "object") return;
    const obj = n as IRNode;
    const aggregator = isAggregator(obj);
    if (aggregator || (obj.kind === "derived" && typeof obj.name === "string")) {
      onRead(obj, cmp === null || comparisonReadsAsNumber(cmp, obj));
      if (aggregator) return;
    }
    for (const value of Object.values(obj)) visitReads(value, obj.kind === "comparison" ? obj : cmp, onRead);
  };
  // Rule name → the scalar rules that read its value as a number. A
  // judgment's value is holds or not, never a number of members.
  // eitc_capped_child_count reads eitc_child_count as a number;
  // eitc_demographic_eligible only tests it.
  const valueReaders = new Map<string, Set<string>>();
  for (const rule of rules) {
    if (isJudgmentRule(rule)) continue;
    visitReads(ruleExpressions(rule), null, (node, asNumber) => {
      if (node.kind !== "derived" || !asNumber) return;
      const name = node.name as string;
      if (!valueReaders.has(name)) valueReaders.set(name, new Set());
      valueReaders.get(name)!.add(rule.name);
    });
  }
  /** The rules that read `name`'s value as a number, directly or through
   *  other rules that do. */
  const numericReaders = (name: string): string[] => {
    const reached = new Set<string>();
    const queue = [name];
    while (queue.length) {
      for (const reader of valueReaders.get(queue.shift()!) ?? []) {
        if (reader === name || reached.has(reader)) continue;
        reached.add(reader);
        queue.push(reader);
      }
    }
    return [...reached].sort();
  };
  /** Aggregator nodes of one scalar rule that its value uses as a number of
   *  members: the rule's whole value, multiplied, subtracted, capped, or
   *  compared other than as a test (see comparisonReadsAsNumber). Whether
   *  an output uses that number in turn is the aggregation's
   *  `quantity_readers`. */
  const quantityAggregators = (rule: DerivedRule): Set<IRNode> => {
    const found = new Set<IRNode>();
    if (isJudgmentRule(rule)) return found;
    visitReads(ruleExpressions(rule), null, (node, asNumber) => {
      if (isAggregator(node) && asNumber) found.add(node);
    });
    return found;
  };
  const aggregatorRefs = (node: unknown): Array<{ kind: string; name: string; negated: boolean }> => {
    const refs: Array<{ kind: string; name: string; negated: boolean }> = [];
    visitPolarity(node, false, (obj, negated) => {
      if ((obj.kind === "input" || obj.kind === "derived") && typeof obj.name === "string") {
        refs.push({ kind: obj.kind as string, name: obj.name, negated });
      }
      return true;
    });
    return refs;
  };

  for (const rule of rules) {
    const outerEntity = rule.entity ?? "Household";
    const exclusionary = exclusionaryAggregators(ruleExpressions(rule));
    const quantity = quantityAggregators(rule);
    for (const { node } of walkRefs(ruleExpressions(rule), null, outerEntity, new Map())) {
      if (!isAggregator(node)) continue;
      const relation = node.relation as string;
      if (!relationSlots.has(relation)) {
        relationSlots.set(relation, {
          member_slot: (node.related_slot as number) ?? 0,
          primary_slot: (node.current_slot as number) ?? 1,
        });
      }
      if (!relationVotes.has(relation)) relationVotes.set(relation, new Map());
      if (!relationOuterEntities.has(relation)) relationOuterEntities.set(relation, new Set());
      relationOuterEntities.get(relation)!.add(outerEntity);
      if (!relationBodyInputs.has(relation)) relationBodyInputs.set(relation, new Set());
      const votes = relationVotes.get(relation)!;
      if (!relationGateJudgments.has(relation)) relationGateJudgments.set(relation, new Set());
      if (!relationAggregations.has(relation)) relationAggregations.set(relation, new Map());
      const aggregations = relationAggregations.get(relation)!;
      for (const key of AGGREGATOR_INNER_KEYS) {
        if (!(key in node)) continue;
        for (const ref of aggregatorRefs(node[key])) {
          if (ref.kind === "input") relationBodyInputs.get(relation)!.add(ref.name);
          if (ref.kind === "derived") {
            const target = ruleByName.get(ref.name);
            if (isJudgmentRule(target)) {
              relationGateJudgments.get(relation)!.add(ref.name);
              if (!aggregations.has(rule.name)) {
                aggregations.set(rule.name, { gates: new Set(), exclusionary: new Set(), quantity: new Set() });
              }
              const aggregation = aggregations.get(rule.name)!;
              aggregation.gates.add(ref.name);
              if (ref.negated !== exclusionary.has(node)) aggregation.exclusionary.add(ref.name);
              if (quantity.has(node)) aggregation.quantity.add(ref.name);
            }
          }
          if (ref.kind === "derived") {
            const target = ruleByName.get(ref.name);
            const entity = target?.entity;
            if (entity && entity !== outerEntity) {
              votes.set(entity, (votes.get(entity) ?? 0) + 2); // strong signal
            }
          } else {
            for (const entity of directInputEntities.get(ref.name) ?? []) {
              if (entity !== outerEntity) votes.set(entity, (votes.get(entity) ?? 0) + 1);
            }
          }
        }
      }
    }
  }

  // Entity frequency across rules — used for fallback votes and primary entity.
  const entityFrequency = new Map<string, number>();
  for (const rule of rules) {
    const entity = rule.entity ?? "Household";
    entityFrequency.set(entity, (entityFrequency.get(entity) ?? 0) + 1);
  }

  // -- Primary output + entity ----------------------------------------------
  const certifiedList = manifestProgram.outputs;
  let primaryOutput = overlay.primary_output;
  if (primaryOutput && !ruleByName.has(primaryOutput)) {
    warn(`overlay primary_output ${primaryOutput} not found; falling back to heuristic`);
    primaryOutput = undefined;
  }
  if (!primaryOutput) {
    const exact = certifiedList.find(
      (name) => name === manifestProgram.program_id.replace(/-/g, "_")
    );
    const suffixMatch = [...certifiedList]
      .reverse()
      .find((name) => PRIMARY_OUTPUT_SUFFIX.test(name) && ruleByName.get(name)?.semantics !== "judgment");
    primaryOutput = exact ?? suffixMatch ?? certifiedList[certifiedList.length - 1];
  }
  const primaryRule = ruleByName.get(primaryOutput);
  const primaryEntity =
    primaryRule?.entity ??
    [...entityFrequency.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ??
    "Household";

  const mostCommonNonPrimary = [...entityFrequency.entries()]
    .filter(([entity]) => entity !== primaryEntity)
    .sort((a, b) => b[1] - a[1])[0]?.[0];

  // Relations declared under different legal ids frequently share a short
  // name (e.g. `us:statutes/7/2012/j#relation.member_of_household` and
  // `us:policies/usda/snap/state-plan-composition#relation.member_of_household`)
  // and connect the same entity pair — pool their votes.
  const shortName = (name: string) => name.split("#").pop()!.replace(/^relation\./, "");
  const pooledVotes = new Map<string, Map<string, number>>();
  for (const [relation, votes] of relationVotes) {
    const key = shortName(relation);
    if (!pooledVotes.has(key)) pooledVotes.set(key, new Map());
    const pool = pooledVotes.get(key)!;
    for (const [entity, count] of votes) pool.set(entity, (pool.get(entity) ?? 0) + count);
  }

  const relations: CatalogRelation[] = program.relations.map((rel) => {
    const votes = pooledVotes.get(shortName(rel.name));
    const used = relationSlots.has(rel.name);
    let relatedEntity: string | null = null;
    const outerEntities = relationOuterEntities.get(rel.name) ?? new Set<string>();
    if (votes && votes.size > 0) {
      relatedEntity = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    } else if (used) {
      // Entity-prefix signal: aggregated input names conventionally start
      // with a token of the related entity's name, e.g. `pay_amount` under a
      // relation to Payment records.
      const bodyInputs = relationBodyInputs.get(rel.name) ?? new Set<string>();
      const prefixHit = [...entityFrequency.keys()].find((entity) => {
        if (outerEntities.has(entity)) return false;
        const lower = entity.toLowerCase();
        return [...bodyInputs].some((input) => {
          const firstToken = input.split("_")[0];
          return firstToken.length >= 3 && lower.startsWith(firstToken);
        });
      });
      // Name-convention signal: corpus relations that enumerate people use
      // member/person/child/dependent naming. Guarded so a Person-side
      // aggregation over its own records (`pays_received_to_date_by_person`)
      // doesn't self-match. Warned either way so pin bumps get a human look.
      if (prefixHit) {
        relatedEntity = prefixHit;
        warn(`relation ${rel.name}: related entity by input-prefix → ${relatedEntity}`);
      } else if (
        /member|person|individual|child|dependent/.test(shortName(rel.name)) &&
        entityFrequency.has("Person") &&
        !outerEntities.has("Person")
      ) {
        relatedEntity = "Person";
        warn(`relation ${rel.name}: related entity by name convention → Person`);
      } else if (mostCommonNonPrimary) {
        relatedEntity = mostCommonNonPrimary;
        warn(`relation ${rel.name}: related entity by fallback vote → ${relatedEntity}`);
      }
    }
    const slots = relationSlots.get(rel.name) ?? { member_slot: 0, primary_slot: 1 };
    const gates = [...(relationGateJudgments.get(rel.name) ?? [])].sort();
    const sorted = (set: Set<string>) => [...set].sort();
    const aggregations: CatalogAggregation[] = [...(relationAggregations.get(rel.name) ?? new Map())]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rule, { gates: read, exclusionary, quantity }]) => ({
        rule,
        gates: sorted(read),
        ...(exclusionary.size > 0 && { exclusionary_gates: sorted(exclusionary) }),
        ...(quantity.size > 0 && { quantity_gates: sorted(quantity), quantity_readers: numericReaders(rule) }),
      }));
    return {
      name: rel.name,
      related_entity: relatedEntity,
      used,
      ...slots,
      ...(gates.length > 0 && { gate_judgments: gates }),
      ...(aggregations.length > 0 && { aggregations }),
    };
  });

  const memberEntity =
    relations.filter((r) => r.used && r.related_entity)
      .map((r) => r.related_entity!)
      .sort(
        (a, b) =>
          relations.filter((r) => r.related_entity === b && r.used).length -
          relations.filter((r) => r.related_entity === a && r.used).length
      )[0] ?? null;
  const relationEntityMap = new Map<string, string>();
  for (const rel of relations) {
    if (rel.related_entity) relationEntityMap.set(rel.name, rel.related_entity);
  }

  // -- Input slots by entity scope -------------------------------------------
  const ruleDtypes = new Map<string, string | null | undefined>(
    rules.map((r) => [r.name, r.dtype ?? (r.semantics === "judgment" ? "judgment" : null)])
  );
  const dtypeCandidates = new Map<string, CatalogInputSlot["dtype"][]>();
  const inputsByEntity = new Map<string, Set<string>>();
  for (const rule of rules) {
    const outerEntity = rule.entity ?? "Household";
    for (const { node, parent, scope } of walkRefs(ruleExpressions(rule), null, outerEntity, relationEntityMap)) {
      if (node.kind !== "input") continue;
      const name = node.name as string;
      if (!dtypeCandidates.has(name)) dtypeCandidates.set(name, []);
      // An input that IS the rule body (no parent expression) inherits the
      // rule's declared dtype — e.g. `snap_total_allowable_shelter_expenses`
      // is a bare passthrough of a decimal input.
      if (parent === null) {
        const declared = rule.dtype;
        dtypeCandidates.get(name)!.push(
          declared === "integer" || declared === "decimal" || declared === "date" || declared === "text"
            ? declared
            : declared === "judgment"
              ? "bool"
              : "decimal"
        );
      } else {
        dtypeCandidates.get(name)!.push(inferDtype(parent, node, ruleDtypes));
      }
      if (!inputsByEntity.has(scope)) inputsByEntity.set(scope, new Set());
      inputsByEntity.get(scope)!.add(name);
    }
  }

  const periodStart = manifestProgram.period.length === 7
    ? `${manifestProgram.period}-01`
    : `${manifestProgram.period}-01-01`;

  // -- Decision-point mining --------------------------------------------------
  // The IR encodes several classes of "decision point" that defaults and the
  // LLM otherwise can't see. Mine them structurally for every program:
  //   1. enum-coded inputs — integer/text inputs used ONLY in equality
  //      comparisons against literals; each code labeled by the parameter or
  //      rule the matching branch selects;
  //   2. equality gates — non-bool inputs some rule compares against a
  //      literal the default doesn't satisfy (taxable_year_months == 12);
  //   3. variant switches — bool inputs whose if-branches select different
  //      rules/parameters (law-regime selectors, not household facts).
  const eqLiterals = new Map<string, Set<number | string>>();
  const nonEqUsage = new Set<string>();
  const enumLabels = new Map<string, Map<number | string, Map<string, number>>>();
  const variantSwitches = new Set<string>();

  const firstSelectorName = (node: unknown, depth = 0): string | null => {
    if (depth > 4 || node === null || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = firstSelectorName(child, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const n = node as IRNode;
    if (n.kind === "parameter_lookup" && typeof n.parameter === "string") return n.parameter;
    if (n.kind === "derived" && typeof n.name === "string") return n.name;
    for (const value of Object.values(n)) {
      const hit = firstSelectorName(value, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const hasSelector = (node: unknown): boolean => firstSelectorName(node) !== null;

  const comparisonInputLiteral = (
    cmp: IRNode
  ): { input: string; literal: { kind: string; value: unknown } } | null => {
    if (cmp.kind !== "comparison") return null;
    for (const [a, b] of [["left", "right"], ["right", "left"]] as const) {
      const inputNode = cmp[a] as IRNode | undefined;
      const litNode = cmp[b] as IRNode | undefined;
      if (
        inputNode?.kind === "input" &&
        typeof inputNode.name === "string" &&
        litNode?.kind === "literal"
      ) {
        const inner = litNode.value as { kind: string; value: unknown };
        return { input: inputNode.name, literal: inner };
      }
    }
    return null;
  };

  const mineDecisionPoints = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(mineDecisionPoints); return; }
    if (node === null || typeof node !== "object") return;
    const n = node as IRNode;
    if (n.kind === "comparison") {
      const hit = comparisonInputLiteral(n);
      if (hit) {
        const op = n.op as string;
        if (op === "eq" || op === "ne") {
          if (hit.literal.kind === "integer" || hit.literal.kind === "text") {
            if (!eqLiterals.has(hit.input)) eqLiterals.set(hit.input, new Set());
            eqLiterals.get(hit.input)!.add(hit.literal.value as number | string);
          }
        } else {
          nonEqUsage.add(hit.input);
        }
      } else {
        // Comparison against non-literal — ordering/derived usage disqualifies
        // enum interpretation for any input operand.
        for (const side of ["left", "right"]) {
          const operand = n[side] as IRNode | undefined;
          if (operand?.kind === "input" && typeof operand.name === "string") {
            if ((n.op as string) !== "eq" && (n.op as string) !== "ne") nonEqUsage.add(operand.name);
          }
        }
      }
    }
    if (NUMERIC_PARENT_KINDS.has(n.kind as string)) {
      for (const value of Object.values(n)) {
        const visitOperand = (m: unknown) => {
          if (Array.isArray(m)) { m.forEach(visitOperand); return; }
          if (m && typeof m === "object" && (m as IRNode).kind === "input") {
            nonEqUsage.add((m as IRNode).name as string);
          }
        };
        visitOperand(value);
      }
    }
    if (n.kind === "if") {
      const condition = n.condition as IRNode | undefined;
      // Bare-input conditions (`if flag then … else …`) behave like `== true`.
      if (
        condition?.kind === "input" &&
        typeof condition.name === "string" &&
        hasSelector(n.then_expr) &&
        hasSelector(n.else_expr)
      ) {
        variantSwitches.add(condition.name as string);
      }
      const hit = condition ? comparisonInputLiteral(condition) : null;
      if (hit && (condition!.op === "eq")) {
        // Enum labels: which selector does this code's branch pick?
        if (hit.literal.kind === "integer" || hit.literal.kind === "text") {
          const label = firstSelectorName(n.then_expr);
          if (label) {
            if (!enumLabels.has(hit.input)) enumLabels.set(hit.input, new Map());
            const byValue = enumLabels.get(hit.input)!;
            const value = hit.literal.value as number | string;
            if (!byValue.has(value)) byValue.set(value, new Map());
            const counts = byValue.get(value)!;
            counts.set(label, (counts.get(label) ?? 0) + 1);
          }
        }
        // Variant switches: bool flag with substantive branches on both sides.
        if (hit.literal.kind === "bool" && hasSelector(n.then_expr) && hasSelector(n.else_expr)) {
          variantSwitches.add(hit.input);
        }
      }
    }
    for (const value of Object.values(n)) mineDecisionPoints(value);
  };
  for (const rule of rules) mineDecisionPoints(ruleExpressions(rule));

  // -- Table-index default inference ----------------------------------------
  // Parameter tables are keyed 1..N (household size, day of month, …); an
  // input that feeds a lookup index but defaults to 0 makes the engine throw
  // "no value for key 0". Trace each lookup index back to the inputs it can
  // reach (through derived-rule chains) and default those to the table's
  // minimum key. Skipped when the index derives from a broad expression
  // (> 3 reachable inputs, e.g. income-banded tables) — bumping income
  // defaults would distort scenarios more than it fixes.
  const paramMinKey = new Map<string, number>();
  for (const param of (program as unknown as { parameters: Array<Record<string, unknown>> }).parameters) {
    const versions = param.versions as Array<{ values?: Record<string, unknown> }> | undefined;
    if (!versions) continue;
    let min = Infinity;
    for (const version of versions) {
      for (const key of Object.keys(version.values ?? {})) {
        const n = Number(key);
        if (Number.isFinite(n)) min = Math.min(min, n);
      }
    }
    if (Number.isFinite(min)) paramMinKey.set(param.name as string, min);
  }

  const ruleDirectInputs = new Map<string, Set<string>>();
  const ruleDirectDerived = new Map<string, Set<string>>();
  const collectDirect = (name: string, expr: unknown) => {
    const inputsSet = new Set<string>();
    const derivedSet = new Set<string>();
    const visit = (n: unknown) => {
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n === null || typeof n !== "object") return;
      const obj = n as IRNode;
      if (obj.kind === "input" && typeof obj.name === "string") inputsSet.add(obj.name);
      if (obj.kind === "derived" && typeof obj.name === "string") derivedSet.add(obj.name);
      Object.values(obj).forEach(visit);
    };
    visit(expr);
    ruleDirectInputs.set(name, inputsSet);
    ruleDirectDerived.set(name, derivedSet);
  };
  for (const rule of rules) collectDirect(rule.name, ruleExpressions(rule));

  const reachableMemo = new Map<string, Set<string>>();
  const reachableInputs = (ruleName: string, seen = new Set<string>()): Set<string> => {
    const memo = reachableMemo.get(ruleName);
    if (memo) return memo;
    if (seen.has(ruleName)) return new Set();
    seen.add(ruleName);
    const result = new Set(ruleDirectInputs.get(ruleName) ?? []);
    for (const dep of ruleDirectDerived.get(ruleName) ?? []) {
      for (const input of reachableInputs(dep, seen)) result.add(input);
    }
    reachableMemo.set(ruleName, result);
    return result;
  };

  // -- Evaluation period ------------------------------------------------------
  // Some programs certify a period before every parameter table takes effect
  // (e.g. an FPL table effective 2026-03 in a program certified 2026-01).
  // Derive the earliest month where every parameter reachable from the
  // certified outputs has a covering version, and surface it as the default
  // evaluation period.
  const ruleDirectParams = new Map<string, Set<string>>();
  for (const rule of rules) {
    const params = new Set<string>();
    const visit = (n: unknown) => {
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n === null || typeof n !== "object") return;
      const obj = n as IRNode;
      if (obj.kind === "parameter_lookup" && typeof obj.parameter === "string") params.add(obj.parameter);
      Object.values(obj).forEach(visit);
    };
    visit(ruleExpressions(rule));
    ruleDirectParams.set(rule.name, params);
  }
  const paramVersions = new Map<string, Array<{ effective_from?: string; effective_to?: string }>>();
  for (const param of (program as unknown as { parameters: Array<Record<string, unknown>> }).parameters) {
    const versions = param.versions as Array<{ effective_from?: string; effective_to?: string }> | undefined;
    if (versions) paramVersions.set(param.name as string, versions);
  }
  const reachableParamsMemo = new Map<string, Set<string>>();
  const reachableParams = (ruleName: string, seen = new Set<string>()): Set<string> => {
    const memo = reachableParamsMemo.get(ruleName);
    if (memo) return memo;
    if (seen.has(ruleName)) return new Set();
    seen.add(ruleName);
    const result = new Set(ruleDirectParams.get(ruleName) ?? []);
    for (const dep of ruleDirectDerived.get(ruleName) ?? []) {
      for (const param of reachableParams(dep, seen)) result.add(param);
    }
    reachableParamsMemo.set(ruleName, result);
    return result;
  };
  let evaluationStart = periodStart;
  {
    const certifiedParams = new Set<string>();
    for (const output of manifestProgram.outputs) {
      for (const param of reachableParams(output)) certifiedParams.add(param);
    }
    for (const param of certifiedParams) {
      const versions = paramVersions.get(param);
      if (!versions || versions.length === 0) continue;
      const covered = versions.some(
        (v) =>
          (!v.effective_from || v.effective_from <= evaluationStart) &&
          (!v.effective_to || v.effective_to > evaluationStart)
      );
      if (!covered) {
        const earliest = versions
          .map((v) => v.effective_from)
          .filter((d): d is string => !!d)
          .sort()[0];
        if (earliest && earliest > evaluationStart) evaluationStart = earliest;
      }
    }
  }
  const evaluationPeriod =
    manifestProgram.period.length === 7 ? evaluationStart.slice(0, 7) : evaluationStart.slice(0, 4);
  if (evaluationPeriod !== manifestProgram.period) {
    warn(
      `certified period ${manifestProgram.period} predates parameter coverage; defaulting evaluation to ${evaluationPeriod}`
    );
  }

  // -- Annual updates ---------------------------------------------------------
  // Parameters reissued every year (SNAP's October 1 cost-of-living
  // adjustment, Maine's TANF grant table). Record when each one's next
  // version falls due, so the runtime can flag a period past that date
  // instead of silently evaluating last year's values with this year's label.
  const annualParams = new Map<string, AnnualParameter>();
  for (const param of program.parameters as Array<{
    name: string;
    id?: string | null;
    versions?: Array<{ effective_from?: string | null }>;
  }>) {
    const annual = classifyAnnualParameter(param);
    if (annual) annualParams.set(param.name, annual);
  }
  const annualUpdateDue = (ruleName: string): string | undefined => {
    let due: string | undefined;
    for (const param of reachableParams(ruleName)) {
      const annual = annualParams.get(param);
      if (annual && (!due || annual.due < due)) due = annual.due;
    }
    return due;
  };
  const usedAnnualParams = new Set<string>();
  for (const params of ruleDirectParams.values()) {
    for (const param of params) if (annualParams.has(param)) usedAnnualParams.add(param);
  }
  const annualUpdates = groupAnnualUpdates(
    [...usedAnnualParams].map((name) => ({ name, ...annualParams.get(name)! }))
  );
  const today = new Date().toISOString().slice(0, 10);
  for (const update of annualUpdates) {
    if (update.due <= today) {
      warn(
        `${update.parameters.length} annually reissued parameter(s) were due ${update.due} (latest version ${update.last_effective_from}) — the pinned release doesn't carry the new values; computes from ${update.due} disclose it`
      );
    }
  }

  const minKeyDefaults = new Map<string, number>();
  const visitLookups = (n: unknown) => {
    if (Array.isArray(n)) { n.forEach(visitLookups); return; }
    if (n === null || typeof n !== "object") return;
    const obj = n as IRNode;
    if (obj.kind === "parameter_lookup" && typeof obj.parameter === "string") {
      const minKey = paramMinKey.get(obj.parameter);
      if (minKey !== undefined && minKey > 0) {
        const indexInputs = new Set<string>();
        const visitIndex = (m: unknown) => {
          if (Array.isArray(m)) { m.forEach(visitIndex); return; }
          if (m === null || typeof m !== "object") return;
          const inner = m as IRNode;
          if (inner.kind === "input" && typeof inner.name === "string") indexInputs.add(inner.name);
          if (inner.kind === "derived" && typeof inner.name === "string") {
            for (const input of reachableInputs(inner.name)) indexInputs.add(input);
          }
          Object.values(inner).forEach(visitIndex);
        };
        visitIndex(obj.index);
        if (indexInputs.size > 0 && indexInputs.size <= 3) {
          for (const input of indexInputs) {
            minKeyDefaults.set(input, Math.max(minKeyDefaults.get(input) ?? 0, minKey));
          }
        }
      }
    }
    Object.values(obj).forEach(visitLookups);
  };
  for (const rule of rules) visitLookups(ruleExpressions(rule));

  const mined = new Map<string, { dtype: CatalogInputSlot["dtype"]; default: boolean | number | string }>();
  for (const fixture of fixtureCandidates) {
    try {
      for (const [name, value] of mineFixture(fixture)) {
        if (!mined.has(name)) mined.set(name, value);
      }
    } catch (err) {
      warn(`fixture mining failed for ${fixture}: ${(err as Error).message}`);
    }
  }

  // Household money-quantity slots (income, expenses, costs) whose
  // fixture-mined values would silently bake a specific scenario into every
  // computation (e.g. AZ's fixture earns $1,003/mo). Parameter-like inputs
  // (allowances, allotments, standards, plans, limits) keep fixture values —
  // those ARE reference data, not scenario facts.
  // Inputs reachable from the certified outputs — everything else is an
  // auxiliary chain whose slots cannot move the headline numbers.
  const certifiedPathInputs = new Set<string>();
  for (const outputName of manifestProgram.outputs) {
    for (const input of reachableInputs(outputName)) certifiedPathInputs.add(input);
  }

  // Allowances added to an input slot: a certified-path `add` (nested adds
  // flattened) that sums an input with a computed rule named *allowance*.
  // us-az-snap shelter_costs = household_shelter_costs_incurred +
  // az_applied_utility_allowance: the allowance stands in for utility costs,
  // so the slot must hold shelter costs without them. Programs whose shelter
  // sum is the slot alone (us-fl-snap) get nothing. Scalars only; a judgment
  // is a condition, not an amount.
  const certifiedRules = new Set<string>();
  const visitRule = (name: string) => {
    if (certifiedRules.has(name) || !ruleByName.has(name)) return;
    certifiedRules.add(name);
    for (const dep of ruleDirectDerived.get(name) ?? []) visitRule(dep);
  };
  for (const outputName of manifestProgram.outputs) visitRule(outputName);
  const addedAllowances = new Map<string, Set<string>>();
  const addTerms = (node: IRNode): unknown[] =>
    (node.items as unknown[]).flatMap((item) =>
      item !== null && typeof item === "object" && (item as IRNode).kind === "add" ? addTerms(item as IRNode) : [item]
    );
  for (const name of certifiedRules) {
    for (const { node } of walkRefs(ruleExpressions(ruleByName.get(name)!), null, "", new Map())) {
      if (node.kind !== "add" || !Array.isArray(node.items)) continue;
      const terms = addTerms(node) as IRNode[];
      const allowances = terms
        .filter((t) => t?.kind === "derived" && /allowance/.test(t.name as string))
        .map((t) => t.name as string)
        .filter((rule) => {
          const target = ruleByName.get(rule);
          return !!target && target.semantics !== "judgment" && target.dtype !== "judgment";
        });
      if (allowances.length === 0) continue;
      for (const t of terms) {
        if (t?.kind !== "input") continue;
        const set = addedAllowances.get(t.name as string) ?? new Set<string>();
        for (const rule of allowances) set.add(rule);
        addedAllowances.set(t.name as string, set);
      }
    }
  }

  const SCENARIO_QUANTITY =
    /(earned|unearned|gross|countable)_.*income|_income$|income_received|wages|earnings|_expenses?$|_expenses?_|_costs?$|costs?_incurred|payments?_(received|for)|_payments$/;
  // A person's age is a scenario fact too. The CA/CO/NY SNAP fixtures' 60
  // gave every member with no stated age the 7 CFR 271.2 elderly age and the
  // 273.7(b)(1)(i) "60 years of age or older" work exemption, and the model
  // reported "the default age of 60". Age limits stay (PARAMETER_LIKE).
  const SCENARIO_AGE = /(^|_)age(_|$)/;
  const PARAMETER_LIKE =
    /allowance|allotment|standard|minimum|maximum|plan|limit|threshold|rate$/;
  const suppressedFixtureDefaults: string[] = [];
  const suppressedClaimDefaults: string[] = [];

  const slotFor = (name: string): CatalogInputSlot => {
    const slot: CatalogInputSlot = { name, dtype: "bool", default: false };

    const candidates = dtypeCandidates.get(name) ?? [];
    const inferredDtype = candidates.length
      ? candidates.reduce((best, c) => ((DTYPE_RANK[c] ?? 0) > (DTYPE_RANK[best] ?? 0) ? c : best))
      : "bool";

    const fromFixture = mined.get(name);
    if (fromFixture) {
      slot.dtype = fromFixture.dtype;
      const isQuantity =
        (fromFixture.dtype === "integer" || fromFixture.dtype === "decimal") &&
        typeof fromFixture.default === "number" &&
        fromFixture.default !== 0 &&
        (SCENARIO_QUANTITY.test(name) || SCENARIO_AGE.test(name)) &&
        !PARAMETER_LIKE.test(name);
      if (isQuantity) {
        suppressedFixtureDefaults.push(`${name}=${fromFixture.default}`);
        slot.default = 0;
      } else {
        slot.default = fromFixture.default;
        slot.default_source = "fixture";
      }
    } else {
      slot.dtype = inferredDtype;
      const minKey = minKeyDefaults.get(name);
      if ((inferredDtype === "integer" || inferredDtype === "decimal") && minKey !== undefined) {
        slot.default = minKey;
        slot.default_source = "table_min";
      } else {
        slot.default = defaultFor(inferredDtype, periodStart);
      }
    }

    // Overlay defaults win over everything — curated law-variant/administrative
    // facts, disclosed via default_source. Global entries apply to any program
    // carrying the slot; per-program entries win over global.
    const override = overlay.default_overrides?.[name] ?? GLOBAL_DEFAULT_OVERRIDES[name];
    if (override !== undefined) {
      slot.default = typeof override === "object" ? override.value : override;
      slot.default_source = "overlay";
      if (typeof override === "object") {
        slot.default_by_period = { before: override.before, otherwise: override.otherwise };
      }
      if (GLOBAL_DEFAULT_OVERRIDES[name] !== undefined) matchedGlobalOverrides.add(name);
    }

    // Decision-point annotations.
    if (
      (slot.dtype === "integer" || slot.dtype === "text") &&
      !nonEqUsage.has(name) &&
      (eqLiterals.get(name)?.size ?? 0) >= 2
    ) {
      const labels = enumLabels.get(name);
      const entries: Record<string, string> = {};
      for (const value of [...eqLiterals.get(name)!].sort()) {
        const counts = labels?.get(value);
        const best = counts ? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;
        entries[String(value)] = best ?? "";
      }
      slot.enum = entries;
    } else if (slot.dtype !== "bool") {
      const unsatisfied = [...(eqLiterals.get(name) ?? [])].filter((v) => v !== slot.default);
      if (unsatisfied.length > 0 && unsatisfied.length <= 4) {
        slot.eq_hints = unsatisfied.sort();
      }
    }
    if (slot.dtype === "bool" && variantSwitches.has(name)) {
      slot.variant_switch = true;
    }
    if (certifiedPathInputs.size > 0 && !certifiedPathInputs.has(name)) {
      slot.aux = true;
    }
    if (ASSUMED_SLOTS.has(name)) {
      slot.read_by = rules.map((r) => r.name).filter((rule) => reachableInputs(rule).has(name)).sort();
    }
    return slot;
  };

  const inputs: Record<string, CatalogInputSlot[]> = {};
  for (const [entity, names] of [...inputsByEntity.entries()].sort()) {
    inputs[entity] = [...names].sort().map(slotFor);
  }
  // After every slot is typed: an allowance's flags are the on-path bool
  // slots its chain reads (us-az-snap: billed separately, obligated,
  // verified, heating or cooling, LIHEAP, …).
  const onPathBool = new Set(
    Object.values(inputs).flatMap((slots) => slots.filter((s) => s.dtype === "bool" && !s.aux).map((s) => s.name))
  );
  for (const slots of Object.values(inputs)) {
    for (const slot of slots) {
      const rules = addedAllowances.get(slot.name);
      if (!rules || slot.aux) continue;
      slot.added_allowances = [...rules].sort().map((rule) => ({
        rule,
        flags: [...reachableInputs(rule)].filter((name) => onPathBool.has(name)).sort(),
      }));
    }
  }

  // Claim flags: an allowance flag that reaches the certified outputs only
  // through the added allowances states the household fact the allowance
  // stands for — a utility obligation. 7 CFR 273.9(d)(6)(iii) gives the
  // heating/cooling standard to households that "incur heating or cooling
  // expenses separately from their rent or mortgage"; a fixture's true value
  // is its scenario, not a default, and claimed the SUA for every household
  // that said nothing about utilities (us-az-snap $323 from four flags,
  // us-co-snap and us-ny-snap from the heating flag). Like the scenario
  // quantities above, those defaults become false. Flags that other rules
  // read too (elderly or disabled status) and branch selectors (New York
  // City) keep theirs.
  const allowanceRules = new Set([...addedAllowances.values()].flatMap((rules) => [...rules]));
  const readOutsideAllowances = new Set<string>();
  const visitedOutside = new Set<string>();
  const visitOutside = (name: string) => {
    if (visitedOutside.has(name) || allowanceRules.has(name)) return;
    visitedOutside.add(name);
    for (const input of ruleDirectInputs.get(name) ?? []) readOutsideAllowances.add(input);
    for (const dep of ruleDirectDerived.get(name) ?? []) visitOutside(dep);
  };
  for (const outputName of manifestProgram.outputs) visitOutside(outputName);
  const slotByName = new Map(Object.values(inputs).flat().map((s) => [s.name, s]));
  for (const slot of slotByName.values()) {
    if (!slot.added_allowances) continue;
    const claims = [...new Set(slot.added_allowances.flatMap((a) => a.flags))].filter((name) => {
      const flag = slotByName.get(name)!;
      return (
        flag.default_source === "fixture" &&
        flag.default === true &&
        !flag.variant_switch &&
        !readOutsideAllowances.has(name)
      );
    });
    if (claims.length === 0) continue;
    for (const name of claims) {
      const flag = slotByName.get(name)!;
      flag.default = false;
      delete flag.default_source;
    }
    slot.allowance_claims = claims.sort();
    suppressedClaimDefaults.push(...claims);
  }
  if (suppressedFixtureDefaults.length) {
    warn(`fixture scenario-quantity defaults suppressed to 0: ${suppressedFixtureDefaults.join(", ")}`);
  }
  if (suppressedClaimDefaults.length) {
    warn(`fixture allowance-claim defaults suppressed to false: ${suppressedClaimDefaults.join(", ")}`);
  }
  for (const name of Object.keys(overlay.default_overrides ?? {})) {
    if (![...slotsSeen(inputs)].includes(name)) {
      warn(`overlay default_overrides names unknown slot: ${name}`);
    }
  }
  function* slotsSeen(byEntity: Record<string, CatalogInputSlot[]>) {
    for (const slots of Object.values(byEntity)) for (const s of slots) yield s.name;
  }

  // -- Judgment requirements mining ------------------------------------------
  // For each judgment rule, collect the input facts in its *unconditional
  // conjunction chain* (descending `and` nodes and derived refs, but never
  // `or`/`not`/`if` — those are disjunctive or conditional). These are the
  // facts that must hold for the judgment to hold, i.e. exactly what the LLM
  // must set to make a member qualify. An ordering test of an input against a
  // fixed threshold (`age >= senior_deduction_age_threshold`, or `abode
  // fraction > abode_fraction_threshold` where that rule is `1 / 2`) is kept
  // as `{slot, op, value}`: without it the model can't see which slot the
  // rule reads, sets a lookalike, and the input sits at its 0 default.
  //
  // An `or` in that chain becomes one `requires_any` entry instead: its
  // alternatives in disjunctive normal form, each group a conjunction of
  // `requires`-shaped entries that is enough on its own. 26 USC 152(c)(3)
  // `age_requirements_met` is `disabled OR (younger_than_taxpayer AND (age <
  // 19 OR (student AND age < 24)))`; without it nothing names
  // `individual_is_younger_than_taxpayer`, which defaults to false and fails
  // every EITC qualifying child. An `or` is listed whole or not at all:
  // dropping a branch it can't express could steer the model off a default
  // that already holds (the tiebreaker's `NOT claimable by two taxpayers`).
  const REQUIRES_DEPTH = 5;
  const REQUIRES_CAP = 12;
  const ANY_CAP = 6; // `or` entries per judgment
  const ANY_GROUPS_CAP = 4; // alternatives per `or`
  const ANY_GROUP_CAP = 6; // entries per alternative
  type Requirement = { slot: string; value: boolean | number | string; op?: OrderingOp; computed?: true };
  type OrderingOp = "gt" | "gte" | "lt" | "lte";
  const FLIPPED: Record<OrderingOp, OrderingOp> = { gt: "lt", gte: "lte", lt: "gt", lte: "gte" };
  const isOrderingOp = (op: unknown): op is OrderingOp => typeof op === "string" && op in FLIPPED;
  const numericLiteral = (lit: unknown): number | null => {
    const { kind, value } = (lit ?? {}) as { kind?: string; value?: unknown };
    if (kind !== "integer" && kind !== "decimal") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const paramByName = new Map(
    (program.parameters as Array<{ name: string; versions?: Array<{ values?: Record<string, unknown> }> }>)
      .map((p) => [p.name, p])
  );
  // A literal, a scalar parameter with one value in every version, or
  // arithmetic over those — through derived rules, so 26 USC 152(c)
  // `abode_fraction_threshold` (`1 / 2`) is 0.5. A threshold that changes
  // by period or reads a fact has no single value to show — skipped.
  const constantRules = new Map<string, number | null>();
  const fixedThreshold = (node: IRNode | undefined): number | null => {
    const operands = (...items: unknown[]) => {
      const values = items.map((item) => fixedThreshold(item as IRNode | undefined));
      return values.every((v): v is number => v !== null) ? values : null;
    };
    const finite = (n: number) => (Number.isFinite(n) ? n : null);
    switch (node?.kind) {
      case "literal":
        return numericLiteral(node.value);
      case "parameter_lookup": {
        if (typeof node.parameter !== "string") return null;
        const index = node.index as IRNode | undefined;
        if (index?.kind !== "literal") return null;
        const key = String((index.value as { value?: unknown } | undefined)?.value);
        const values = new Set(
          (paramByName.get(node.parameter)?.versions ?? []).map((v) => numericLiteral(v.values?.[key]))
        );
        const [only] = values;
        return values.size === 1 && only !== null ? only : null;
      }
      case "derived": {
        if (typeof node.name !== "string") return null;
        if (!constantRules.has(node.name)) {
          constantRules.set(node.name, null); // a cycle folds to nothing
          const rule = ruleByName.get(node.name);
          // Every version must fold to the same value.
          const values = new Set(rule ? ruleExpressions(rule).map((e) => fixedThreshold(e as IRNode)) : [null]);
          const [only] = values;
          constantRules.set(node.name, values.size === 1 ? only : null);
        }
        return constantRules.get(node.name)!;
      }
      case "add": case "min": case "max": {
        const items = operands(...((node.items as unknown[] | undefined) ?? []));
        if (!items?.length) return null;
        if (node.kind === "add") return finite(items.reduce((a, b) => a + b, 0));
        return node.kind === "min" ? Math.min(...items) : Math.max(...items);
      }
      case "sub": case "mul": case "div": {
        const pair = operands(node.left, node.right);
        if (!pair) return null;
        const [a, b] = pair;
        if (node.kind === "sub") return finite(a - b);
        if (node.kind === "mul") return finite(a * b);
        return b === 0 ? null : finite(a / b);
      }
      case "floor": case "ceil": {
        const [value] = operands(node.value) ?? [null];
        if (value === null) return null;
        return node.kind === "floor" ? Math.floor(value) : Math.ceil(value);
      }
      default:
        return null;
    }
  };
  const orderingRequirement = (cmp: IRNode): Requirement | null => {
    if (!isOrderingOp(cmp.op)) return null;
    for (const [inputSide, thresholdSide, flip] of [["left", "right", false], ["right", "left", true]] as const) {
      const input = cmp[inputSide] as IRNode | undefined;
      if (input?.kind !== "input" || typeof input.name !== "string") continue;
      const value = fixedThreshold(cmp[thresholdSide] as IRNode | undefined);
      if (value === null) return null;
      return { slot: input.name, op: flip ? FLIPPED[cmp.op] : cmp.op, value };
    }
    return null;
  };
  // A computed value against a fixed threshold (`eitc_child_count > 0`),
  // marked `computed`: it names a value the engine derives, not a fact to set.
  const computedRequirement = (cmp: IRNode): Requirement | null => {
    if (!isOrderingOp(cmp.op)) return null;
    for (const [valueSide, thresholdSide, flip] of [["left", "right", false], ["right", "left", true]] as const) {
      const derived = cmp[valueSide] as IRNode | undefined;
      if (derived?.kind !== "derived" || typeof derived.name !== "string") continue;
      if (ruleByName.get(derived.name)?.semantics === "judgment" || fixedThreshold(derived) !== null) continue;
      const value = fixedThreshold(cmp[thresholdSide] as IRNode | undefined);
      if (value !== null) return { slot: derived.name, op: flip ? FLIPPED[cmp.op] : cmp.op, value, computed: true };
    }
    return null;
  };
  const requirementKey = (r: Requirement) => (r.op ? `${r.slot} ${r.op}` : r.slot);
  // One fact test: `input eq literal`, an ordering test, or (inside an
  // alternative only) `NOT input eq bool`. An ordering test of a computed
  // value is kept too: the childless EITC's `or` is `eitc_child_count > 0` or
  // the childless abode and age facts, and dropping the whole `or` for the
  // branch nothing can set left those facts named nowhere.
  const simpleRequirement = (node: IRNode, negated = false): Requirement | null => {
    if (node.kind === "not") {
      const inner = node.item as IRNode | undefined;
      return !negated && inner?.kind === "comparison" && inner.op === "eq" ? simpleRequirement(inner, true) : null;
    }
    if (node.kind !== "comparison") return null;
    if (node.op === "eq") {
      const hit = comparisonInputLiteral(node);
      const kind = hit?.literal.kind;
      const expressible = kind === "bool" || (!negated && (kind === "integer" || kind === "text"));
      if (!hit || !expressible) return null;
      const value = hit.literal.value as boolean | number | string;
      return { slot: hit.input, value: negated ? !value : value };
    }
    return negated ? null : orderingRequirement(node) ?? computedRequirement(node);
  };
  // Conjoin two groups; null when they contradict (`x = true` and `x = false`).
  // Two bounds on one slot keep the tighter (`age < 19` over `age < 24`).
  const conjoin = (a: Requirement[], b: Requirement[]): Requirement[] | null => {
    const out = new Map(a.map((r) => [requirementKey(r), r]));
    for (const r of b) {
      const key = requirementKey(r);
      const prior = out.get(key);
      if (!prior || prior.value === r.value) { out.set(key, r); continue; }
      if (!r.op) return null;
      const upper = r.op === "lt" || r.op === "lte";
      if (((r.value as number) < (prior.value as number)) === upper) out.set(key, r);
    }
    return [...out.values()];
  };
  const alternativesMemo = new Map<string, Requirement[][] | null>();
  // Disjunctive normal form of `n`, or null when some part can't be written
  // as requirements or the form outgrows the caps.
  const alternatives = (n: unknown, depth: number): Requirement[][] | null => {
    if (n === null || typeof n !== "object" || depth > REQUIRES_DEPTH) return null;
    const node = n as IRNode;
    if (node.kind === "or" || node.kind === "and") {
      let groups: Requirement[][] = node.kind === "or" ? [] : [[]];
      for (const item of (node.items as unknown[] | undefined) ?? []) {
        const sub = alternatives(item, depth);
        if (!sub) return null;
        groups = node.kind === "or"
          ? [...groups, ...sub]
          : groups.flatMap((g) => sub.map((s) => conjoin(g, s)).filter((c): c is Requirement[] => c !== null));
        if (groups.length > ANY_GROUPS_CAP || groups.some((g) => g.length > ANY_GROUP_CAP)) return null;
      }
      return groups.length > 0 ? groups : null;
    }
    if (node.kind === "derived" && typeof node.name === "string") {
      // Keyed by depth too: a visit near the depth cap gives up where a
      // shallower one wouldn't.
      const key = `${node.name}@${depth}`;
      if (!alternativesMemo.has(key)) {
        const rule = ruleByName.get(node.name);
        alternativesMemo.set(key, rule ? alternatives(rule.expr, depth + 1) : null);
      }
      return alternativesMemo.get(key)!;
    }
    const req = simpleRequirement(node);
    return req ? [[req]] : null;
  };
  type Alternatives = NonNullable<CatalogOutput["requires_any"]>[number];
  type Mined = { reqs: Map<string, Requirement>; anyOf: Map<string, Alternatives>; partial: boolean };
  const requiresMemo = new Map<string, Mined>();
  const conjunctiveRequirements = (ruleName: string, seen = new Set<string>()): Mined => {
    const memo = requiresMemo.get(ruleName);
    if (memo) return memo;
    if (seen.has(ruleName) || seen.size > REQUIRES_DEPTH) return { reqs: new Map(), anyOf: new Map(), partial: true };
    const rule = ruleByName.get(ruleName);
    if (!rule) return { reqs: new Map(), anyOf: new Map(), partial: true };
    seen.add(ruleName);
    const reqs = new Map<string, Requirement>();
    const anyOf = new Map<string, Alternatives>();
    let partial = false;
    const visit = (n: unknown) => {
      if (Array.isArray(n)) { n.forEach(visit); return; }
      if (n === null || typeof n !== "object") return;
      const node = n as IRNode;
      if (node.kind === "and") {
        for (const value of Object.values(node)) visit(value);
        return;
      }
      if (node.kind === "comparison" && node.op === "eq") {
        const hit = comparisonInputLiteral(node);
        if (hit && (hit.literal.kind === "bool" || hit.literal.kind === "integer" || hit.literal.kind === "text")) {
          reqs.set(hit.input, { slot: hit.input, value: hit.literal.value as boolean | number | string });
          return;
        }
        partial = true;
        return;
      }
      if (node.kind === "comparison") {
        const req = orderingRequirement(node);
        if (req) {
          reqs.set(requirementKey(req), req);
          return;
        }
        partial = true;
        return;
      }
      if (node.kind === "or") {
        const groups = alternatives(node, seen.size);
        if (!groups) { partial = true; return; }
        const entry = { rule: ruleName, any_of: groups };
        anyOf.set(JSON.stringify(entry), entry);
        return;
      }
      if (node.kind === "derived" && typeof node.name === "string") {
        const sub = conjunctiveRequirements(node.name, new Set(seen));
        for (const [key, req] of sub.reqs) reqs.set(key, req);
        for (const [key, entry] of sub.anyOf) anyOf.set(key, entry);
        if (sub.partial) partial = true;
        return;
      }
      // Anything else (not/if/aggregators/arithmetic) is not an
      // unconditional requirement — mark and stop descending.
      if (node.kind) partial = true;
    };
    visit(rule.expr);
    const result = { reqs, anyOf, partial };
    requiresMemo.set(ruleName, result);
    return result;
  };

  // -- Zero gates --------------------------------------------------------------
  // A scalar written `if J then X else 0` is 0 whenever judgment J fails:
  // us-fiit `eitc` is `if eitc_allowed then eitc_before_eligibility else 0`.
  // J is no relation's member gate and no published output, so a $0 EITC from
  // an unset taxpayer SSN fact (eitc_allowed ← eitc_identification_
  // requirements_satisfied) used to carry no failed check at all. Each
  // judgment conjunct of the condition counts. The `then` branch and a bare
  // derived ref are followed: the rule equals them while its gates hold. A
  // gate must hold in every formula version, or it may only select a branch
  // in the period evaluated.
  const zeroUnlessMemo = new Map<string, string[]>();
  const zeroUnlessActive = new Set<string>();
  const isZeroLiteral = (node: unknown) => {
    const n = node as IRNode | undefined;
    return n?.kind === "literal" && numericLiteral(n.value) === 0;
  };
  const conditionJudgments = (node: unknown): string[] => {
    const n = node as IRNode | undefined;
    if (n?.kind === "and") return ((n.items as unknown[] | undefined) ?? []).flatMap(conditionJudgments);
    if (n?.kind === "derived" && typeof n.name === "string" && ruleByName.get(n.name)?.semantics === "judgment") {
      return [n.name];
    }
    return [];
  };
  const zeroUnless = (ruleName: string): string[] => {
    const memo = zeroUnlessMemo.get(ruleName);
    if (memo) return memo;
    const rule = ruleByName.get(ruleName);
    if (!rule || rule.semantics === "judgment" || zeroUnlessActive.has(ruleName)) return [];
    zeroUnlessActive.add(ruleName);
    const gatesOf = (expr: unknown): string[] => {
      const gates: string[] = [];
      let node = expr as IRNode | undefined;
      while (node?.kind === "if" && isZeroLiteral(node.else_expr)) {
        gates.push(...conditionJudgments(node.condition));
        node = node.then_expr as IRNode | undefined;
      }
      if (node?.kind === "derived" && typeof node.name === "string") gates.push(...zeroUnless(node.name));
      return gates;
    };
    const [latest, ...older] = ruleExpressions(rule).filter((expr) => expr !== undefined).map(gatesOf);
    const gates = [...new Set(latest ?? [])].filter((gate) => older.every((v) => v.includes(gate)));
    zeroUnlessActive.delete(ruleName);
    zeroUnlessMemo.set(ruleName, gates);
    return gates;
  };

  // -- Negated sub-judgments -------------------------------------------------
  // `failed_because` follows a failed judgment's not_holds sub-judgments down
  // the trace. One read under `not` or as an `if` condition explains nothing
  // when it fails: eitc_identification_requirements_satisfied is `taxpayer SSN
  // AND (NOT married OR spouse SSN)`, so an unmarried filer missing the SSN
  // fact shows taxpayer_married_under_general_rule as its only not_holds
  // dependency. A sub-judgment read both ways stays followed.
  const negatedJudgments = (rule: DerivedRule): string[] => {
    const followed = new Set<string>();
    const negated = new Set<string>();
    // 1 = read as is, -1 = under an odd number of `not`s, 0 = in a condition.
    const visit = (n: unknown, polarity: 1 | -1 | 0): void => {
      if (Array.isArray(n)) {
        for (const item of n) visit(item, polarity);
        return;
      }
      if (n === null || typeof n !== "object") return;
      const node = n as IRNode;
      if (node.kind === "derived" && typeof node.name === "string") {
        if (ruleByName.get(node.name)?.semantics === "judgment") (polarity === 1 ? followed : negated).add(node.name);
        return;
      }
      if (node.kind === "not") {
        visit(node.item, polarity === 0 ? 0 : polarity === 1 ? -1 : 1);
        return;
      }
      if (node.kind === "if") {
        visit(node.condition, 0);
        visit(node.then_expr, polarity);
        visit(node.else_expr, polarity);
        return;
      }
      for (const value of Object.values(node)) visit(value, polarity);
    };
    for (const expr of ruleExpressions(rule)) visit(expr, 1);
    return [...negated].filter((name) => !followed.has(name));
  };

  // -- Age tests -------------------------------------------------------------
  // An age nobody stated is 0 (SCENARIO_AGE above), and 0 passes every
  // "younger than N" test. In us-ca/co/ny-snap two of them are work-rule
  // exemptions: snap_member_general_work_requirement_exempt (younger than 16,
  // 7 CFR 273.7(b)(1)(i)) and snap_member_abawd_exception_applies (under 18,
  // 7 USC 2015(o)(3)(A)). A single adult with 4 countable ABAWD months got
  // $298, where an adult aged 18 to 59 gets $0. Each rule's own tests of a
  // member's age slot against a fixed threshold are listed, so the request
  // builder can tell when an unstated age decided the answer
  // (src/lib/unstated-ages.ts). Only tests reached through `and`/`or` are
  // listed; one under a `not` or an `if`, or against a threshold that
  // changes by period, is a warning.
  const ageSlots = new Set(
    (memberEntity ? inputs[memberEntity] ?? [] : [])
      .filter((s) => !s.aux && (s.dtype === "integer" || s.dtype === "decimal") && SCENARIO_AGE.test(s.name))
      .map((s) => s.name)
  );
  type AgeTest = NonNullable<CatalogOutput["age_tests"]>[number];
  const ageTests = (rule: DerivedRule): AgeTest[] => {
    const tests = new Map<string, AgeTest>();
    const visit = (n: unknown, plain: boolean): void => {
      if (Array.isArray(n)) {
        for (const item of n) visit(item, plain);
        return;
      }
      if (n === null || typeof n !== "object") return;
      const node = n as IRNode;
      if (node.kind === "comparison") {
        const sides = [node.left, node.right] as Array<IRNode | undefined>;
        const slot = sides.find((s) => s?.kind === "input" && ageSlots.has(s.name as string))?.name as string | undefined;
        if (!slot) return;
        const req = orderingRequirement(node);
        if (req?.op && plain) tests.set(`${req.slot} ${req.op} ${req.value}`, { slot: req.slot, op: req.op, value: req.value as number });
        else warn(`${rule.name}: test of ${slot} not listed in age_tests (${req ? "under not/if" : "no fixed threshold"})`);
        return;
      }
      const plainHere = plain && (node.kind === "and" || node.kind === "or");
      for (const value of Object.values(node)) visit(value, plainHere);
    };
    for (const expr of ruleExpressions(rule)) visit(expr, true);
    return [...tests.values()];
  };

  // -- Outputs ---------------------------------------------------------------
  // SNAP keeps its amounts past their year: its answer names the year.
  const ends = manifestProgram.program_id === "snap"
    ? new Map<string, string>()
    : ruleEnds(rules, program.parameters as Parameters<typeof ruleEnds>[1], evaluationStart);
  const outputs: CatalogOutput[] = rules.map((rule) => {
    const output: CatalogOutput = {
      name: rule.name,
      id: rule.id ?? null,
      entity: rule.entity ?? "Household",
      semantics: rule.semantics ?? "scalar",
      dtype: rule.dtype ?? null,
      unit: rule.unit ?? null,
      period: rule.period ?? null,
      source: rule.source ?? null,
      certified: certified.has(rule.name),
      acknowledged_incomplete: acknowledgedIncomplete.includes(rule.name),
    };
    if ((rule.semantics ?? "scalar") === "judgment") {
      const { reqs, anyOf, partial } = conjunctiveRequirements(rule.name);
      if (reqs.size > 0 && reqs.size <= REQUIRES_CAP) output.requires = [...reqs.values()];
      if (anyOf.size > 0) output.requires_any = [...anyOf.values()].slice(0, ANY_CAP);
      const truncated = reqs.size > REQUIRES_CAP || anyOf.size > ANY_CAP;
      if ((output.requires || output.requires_any) && (partial || truncated)) output.requires_partial = true;
      const negated = negatedJudgments(rule);
      if (negated.length > 0) output.negated_judgments = negated;
      const ages = ageTests(rule);
      if (ages.length > 0) output.age_tests = ages;
    } else {
      const gates = zeroUnless(rule.name);
      if (gates.length > 0) output.zero_unless = gates;
    }
    const due = annualUpdateDue(rule.name);
    if (due) output.annual_update_due = due;
    const end = ends.get(rule.name);
    if (end) output.amounts_end = end;
    const versions = (rule.versions ?? []).flatMap((v) =>
      v.effective_from ? [{ effective_from: v.effective_from, ...(v.effective_to && { effective_to: v.effective_to }) }] : []
    );
    if (versions.length > 0) output.versions = versions;
    return output;
  });

  const entities = [...new Set([
    ...entityFrequency.keys(),
    ...Object.keys(inputs),
  ])].sort();

  return {
    slug,
    jurisdiction: manifestProgram.jurisdiction,
    program_id: manifestProgram.program_id,
    period: manifestProgram.period,
    evaluation_period: evaluationPeriod,
    display_name: overlay.display_name ?? programDisplayName(manifestProgram.jurisdiction, manifestProgram.program_id),
    description: overlay.description ?? program.module?.summary ?? "",
    spec_path: manifestProgram.spec_path,
    primary_entity: primaryEntity,
    member_entity: memberEntity,
    entities,
    relations,
    certified_outputs: certifiedList,
    acknowledged_incomplete: acknowledgedIncomplete,
    primary_output: primaryOutput,
    outputs,
    inputs,
    counts: manifestProgram.counts,
    ...(annualUpdates.length > 0 && { annual_updates: annualUpdates }),
  };
}

// ---------------------------------------------------------------------------

async function main() {
  const lock = JSON.parse(readFileSync(path.join(ROOT, "artifacts.lock.json"), "utf8")) as ArtifactLock;
  const manifest = loadVerifiedManifestSync(ARTIFACTS_DIR, lock);

  const corpusDir = ensureCorpusCheckout(lock);
  const warnings: string[] = [];

  const selectedPrograms = manifest.programs.filter((mp) =>
    CATALOG_PROGRAM_SLUGS.has(mp.artifact.replace(/\.compiled\.json$/, ""))
  );
  const availableSlugs = new Set(selectedPrograms.map((mp) => mp.artifact.replace(/\.compiled\.json$/, "")));
  const missingSlugs = [...CATALOG_PROGRAM_SLUGS].filter((slug) => !availableSlugs.has(slug));
  if (missingSlugs.length) {
    throw new Error(`release is missing configured catalog programs: ${missingSlugs.join(", ")}`);
  }

  console.log(`==> generating catalog for ${selectedPrograms.length} of ${manifest.programs.length} release programs`);
  const programs = selectedPrograms
    .map((mp) => analyzeProgram(mp, corpusDir, warnings))
    .sort((a, b) => a.slug.localeCompare(b.slug));

  // A global default whose slot no longer exists anywhere is a silent no-op
  // waiting to reintroduce a fail-closed bug (an artifact bump can rename a
  // slot out from under the overlay). Surface it as a warning every run.
  for (const key of Object.keys(GLOBAL_DEFAULT_OVERRIDES)) {
    if (!matchedGlobalOverrides.has(key)) {
      warnings.push(`GLOBAL_DEFAULT_OVERRIDES["${key}"] matched no slot in any program — renamed or removed by the artifact pin?`);
    }
  }

  const corpusPaths = collectCorpusPaths(corpusDir);
  const amounts = Object.fromEntries(
    STOPS.flatMap(({ over }) => (over ? [over.perChild, over.rate, over.above] : [])).map((id) => [id, ruleAmount(corpusDir, id)])
  );

  const catalog = {
    release_tag: lock.release_tag,
    corpus_sha: lock.corpus_sha,
    repo: lock.repo,
    amounts,
    programs,
    corpus_paths: corpusPaths,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(catalog, null, 1) + "\n");

  // -- Coverage report -------------------------------------------------------
  console.log("\nslug                    entity        outputs certified incomplete inputs(entity:count)         relations");
  for (const p of programs) {
    const inputSummary = Object.entries(p.inputs)
      .map(([entity, slots]) => `${entity}:${slots.length}`)
      .join(" ");
    const relationSummary = p.relations
      .filter((r) => r.used)
      .map((r) => `${r.name.split("#").pop()?.replace("relation.", "")}→${r.related_entity ?? "?"}`)
      .join(" ");
    console.log(
      `${p.slug.padEnd(24)}${p.primary_entity.padEnd(14)}${String(p.outputs.length).padEnd(8)}${String(p.certified_outputs.length).padEnd(10)}${String(p.acknowledged_incomplete.length).padEnd(11)}${inputSummary.padEnd(29)}${relationSummary}`
    );
  }
  console.log("\ndecision points (enum-coded / eq-gated / variant-switch / overlay-defaulted slots):");
  for (const p of programs) {
    const slots = Object.values(p.inputs).flat();
    const enums = slots.filter((s) => s.enum);
    const eqGated = slots.filter((s) => s.eq_hints);
    const variants = slots.filter((s) => s.variant_switch);
    const overlaid = slots.filter((s) => s.default_source === "overlay");
    if (enums.length || eqGated.length || variants.length || overlaid.length) {
      console.log(
        `  ${p.slug.padEnd(20)} enum:[${enums.map((s) => s.name).join(", ")}] eq:[${eqGated
          .map((s) => `${s.name}=${s.eq_hints!.join("|")}`)
          .join(", ")}] variant:[${variants.map((s) => s.name).slice(0, 6).join(", ")}${variants.length > 6 ? ` +${variants.length - 6}` : ""}] overlay:[${overlaid.map((s) => s.name).join(", ")}]`
      );
    }
  }

  console.log("\nannual updates (annually reissued parameters → next version due):");
  for (const p of programs) {
    for (const u of p.annual_updates ?? []) {
      console.log(
        `  ${p.slug.padEnd(20)} due ${u.due} (latest ${u.last_effective_from}${u.fiscal_year ? `, FY${u.fiscal_year}` : ""}) ${u.basis} · ${u.parameters.length} parameter(s)`
      );
    }
  }

  console.log("\nage tests (an unstated age is 0, which meets every lt/lte test):");
  for (const p of programs) {
    const tests = p.outputs.filter((o) => o.age_tests);
    if (tests.length === 0) continue;
    console.log(`  ${p.slug.padEnd(20)} ${tests.map((o) => `${o.name}[${o.age_tests!.map((t) => `${t.slot} ${t.op} ${t.value}`).join(", ")}]`).join(" ")}`);
  }

  console.log(`\ncorpus citation paths: ${Object.keys(corpusPaths).length}`);
  if (warnings.length) {
    console.log(`\nwarnings (${warnings.length}):`);
    for (const w of warnings) console.log(`  - ${w}`);
  } else {
    console.log("\nno warnings");
  }
  const bytes = (await fs.stat(OUTPUT_PATH)).size;
  console.log(`\nwrote ${path.relative(ROOT, OUTPUT_PATH)} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
