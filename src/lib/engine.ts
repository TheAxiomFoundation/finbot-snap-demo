/**
 * Engine adapter — TypeScript wrapper around the axiom-rules-engine Rust binary.
 *
 * Spawns `axiom-rules-engine run-compiled` per request, writes a JSON request to stdin,
 * parses the JSON response from stdout. The compiled artifact is loaded fresh
 * each call; that costs ~80–150ms but keeps the surface trivial.
 *
 * The engine speaks legal-ID inputs (e.g. `us:statutes/7/2017/a#input.household_size`).
 * lib/request-builder.ts assembles those payloads from the generated catalog
 * so the chat layer never has to know legal IDs.
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";

import {
  type ArtifactLock,
  loadVerifiedManifest,
  readVerifiedFile,
} from "./artifact-integrity";

const ROOT = path.resolve(process.cwd());
const BINARY =
  process.env.AXIOM_RULES_ENGINE_BINARY ||
  path.join(ROOT, "engine/axiom-rules-engine/target/release/axiom-rules-engine");
const ARTIFACTS_DIR =
  process.env.AXIOM_ARTIFACTS_DIR || path.join(ROOT, "engine/artifacts");
const LOCK_PATH =
  process.env.AXIOM_ARTIFACTS_LOCK_PATH || path.join(ROOT, "artifacts.lock.json");

export type FactScalar = boolean | number | string;

export type FactValue =
  | { kind: "bool"; value: boolean }
  | { kind: "integer"; value: number }
  | { kind: "decimal"; value: string }
  | { kind: "text"; value: string }
  | { kind: "date"; value: string };

export interface Interval {
  start: string; // YYYY-MM-DD
  end: string;
}

export interface InputRecord {
  name: string; // legal ID
  entity: "Household" | "Person" | string;
  entity_id: string;
  interval: Interval;
  value: FactValue;
}

export interface RelationRecord {
  name: string;
  tuple: [string, string]; // [person, household] for member_of_household
  interval: Interval;
}

export interface QueryRequest {
  entity_id: string;
  period: {
    period_kind: "month" | "tax_year" | "benefit_week" | "custom";
    start: string;
    end: string;
    /** Required by the engine for custom periods. */
    name?: string;
  };
  outputs: string[]; // legal IDs or bare rule names for composition glue rules
}

export interface ExecutionRequest {
  mode: "fast" | "explain";
  dataset: { inputs: InputRecord[]; relations: RelationRecord[] };
  queries: QueryRequest[];
}

type Outcome = "holds" | "not_holds";

export type OutputValue =
  | { kind: "scalar"; name: string; id: string; dtype: string; unit?: string | null; value: { kind: string; value: string | number | boolean } }
  | { kind: "judgment"; name: string; id: string; unit?: string | null; outcome: Outcome };

/** One fired-rule node from `mode: "explain"` — keyed by the same public
 *  legal-id/name the corresponding entry in `outputs` uses. Present only for
 *  rules the engine actually evaluated (the fired closure, not the whole
 *  program) — `dependencies` may name keys absent from the trace when a
 *  sibling branch short-circuited before reaching them. */
export interface DerivedTraceNode {
  kind?: "scalar" | "judgment";
  name: string;
  id?: string;
  dtype?: string;
  unit?: string | null;
  value?: { kind: string; value: string | number | boolean };
  outcome?: Outcome;
  source?: string;
  source_url?: string;
  rounding?: string;
  pre_rounding_value?: unknown;
  dependencies: string[];
}

export interface ExecutionResponse {
  metadata: { requested_mode: string; actual_mode: string; fallback_reason: string | null };
  results: Array<{
    entity_id: string;
    period: { period_kind: string; start: string; end: string };
    outputs: Record<string, OutputValue>;
    trace?: Record<string, DerivedTraceNode>;
  }>;
}

/** Coerce a JS scalar into the discriminated FactValue the engine expects.
 *  When the slot's expected dtype is known, prefer the typed variant to avoid
 *  bulk-if branch mismatches; otherwise pick by JS type. */
export function fact(value: FactScalar, dtype?: "bool" | "integer" | "decimal" | "date" | "text"): FactValue {
  if (dtype === "bool") return { kind: "bool", value: Boolean(value) };
  if (dtype === "integer") return { kind: "integer", value: Math.round(Number(value)) };
  if (dtype === "decimal") return { kind: "decimal", value: String(Number(value)) };
  if (dtype === "date") return { kind: "date", value: String(value) };
  if (dtype === "text") return { kind: "text", value: String(value) };
  // No hint — pick by JS type.
  if (typeof value === "boolean") return { kind: "bool", value };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { kind: "integer", value };
    return { kind: "decimal", value: String(value) };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { kind: "date", value };
  return { kind: "text", value };
}

/** Whether a stated true/false fact says yes, reading 1 and "true" as `fact`
 *  does. "false" says no here, though `fact` sends any nonempty string as
 *  true. */
export function statesTrue(value: FactScalar): boolean {
  return typeof value === "string" ? /^(true|1)$/i.test(value.trim()) : Boolean(value);
}

/** Build a half-open calendar-year interval for "YYYY". The engine has no
 *  first-class calendar-year period kind, so this uses a named custom period —
 *  verified equivalent for Year-period rules. */
export function yearInterval(year: number): { interval: Interval; period: QueryRequest["period"] } {
  const start = `${year.toString().padStart(4, "0")}-01-01`;
  const end = `${(year + 1).toString().padStart(4, "0")}-01-01`;
  return { interval: { start, end }, period: { period_kind: "custom", name: `cy-${year}`, start, end } };
}

/** Build a half-open monthly interval for "YYYY-MM". */
export function monthInterval(period: string): { interval: Interval; period: { period_kind: "month"; start: string; end: string } } {
  const [yStr, mStr] = period.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const start = `${period}-01`;
  const endY = m === 12 ? y + 1 : y;
  const endM = m === 12 ? 1 : m + 1;
  const end = `${endY.toString().padStart(4, "0")}-${endM.toString().padStart(2, "0")}-01`;
  return { interval: { start, end }, period: { period_kind: "month", start, end } };
}

/** Where to send compute requests when running in production (Vercel).
 *  Points at the Modal-hosted axiom-engine service; see modal_app.py. When
 *  unset, the runtime falls back to spawning the binary locally — that's the
 *  development path on a machine where `bun run engine:setup` has run. */
const ENGINE_URL = process.env.AXIOM_ENGINE_URL?.replace(/\/$/, "");

/** A failure the rules engine reported: the local binary's non-zero exit or
 *  the hosted service's error status. Callers read engine diagnostics
 *  (a missing formula version or parameter value) only from this class, so
 *  text the caller supplied, such as a malformed input or output name in a
 *  builder error, can never pass for one. */
export class EngineError extends Error {
  readonly kind = "engine_error";
}

let cachedBinaryOk: boolean | null = null;

async function ensureBinary(): Promise<void> {
  if (cachedBinaryOk) return;
  try {
    await fs.access(BINARY, fs.constants.X_OK);
    cachedBinaryOk = true;
  } catch {
    cachedBinaryOk = false;
    throw new Error(
      `axiom-rules-engine binary not found at ${BINARY}. Run \`bun run engine:setup\` first, or set AXIOM_ENGINE_URL to a deployed engine.`
    );
  }
}

async function artifactPath(slug: string): Promise<string> {
  const filename = `${slug}.compiled.json`;
  const p = path.join(ARTIFACTS_DIR, filename);
  const lock = JSON.parse(await fs.readFile(LOCK_PATH, "utf8")) as ArtifactLock;
  const manifest = await loadVerifiedManifest(ARTIFACTS_DIR, lock);
  const program = manifest.programs.find((entry) => entry.artifact === filename);
  if (!program) {
    throw new Error(`compiled artifact ${filename} is not listed in verified manifest.json`);
  }
  try {
    await readVerifiedFile(p, program.artifact_sha256, filename);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") {
      throw new Error(`compiled artifact not found: ${p}. Run \`bun run artifacts:fetch\`.`);
    }
    throw err;
  }
  return p;
}

/** Run a compiled artifact against a built request. Throws on engine error.
 *
 *  Two transports, picked by env:
 *    - `AXIOM_ENGINE_URL` set → POST to {url}/run (production path).
 *    - unset → spawn the local binary against the local artifact (dev path).
 *
 *  Both transports share the same request/response shape so callers don't
 *  care which is in use.
 */
export async function runCompiled(
  slug: string,
  request: ExecutionRequest
): Promise<ExecutionResponse> {
  if (ENGINE_URL) return runViaHttp(slug, request);
  return runViaSubprocess(slug, request);
}

async function runViaHttp(slug: string, request: ExecutionRequest): Promise<ExecutionResponse> {
  const r = await fetch(`${ENGINE_URL}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ program: slug, request }),
  });
  if (!r.ok) {
    const body = await r.text();
    throw new EngineError(`axiom-engine ${r.status}: ${body.slice(0, 500)}`);
  }
  return (await r.json()) as ExecutionResponse;
}

async function runViaSubprocess(
  slug: string,
  request: ExecutionRequest
): Promise<ExecutionResponse> {
  await ensureBinary();
  const artifact = await artifactPath(slug);
  return new Promise((resolve, reject) => {
    const child = spawn(BINARY, ["run-compiled", "--artifact", artifact], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => (stdout += b.toString()));
    child.stderr.on("data", (b) => (stderr += b.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new EngineError(`axiom-rules-engine exited ${code}: ${stderr.trim()}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(`could not parse engine output: ${(err as Error).message}`));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

/** Pull a clean numeric/judgment value out of an OutputValue. */
export function readOutput(out: OutputValue): {
  kind: "scalar" | "judgment";
  numeric?: number;
  outcome?: Outcome;
} {
  if (out.kind === "judgment") return { kind: "judgment", outcome: out.outcome };
  const v = out.value.value;
  const n = typeof v === "number" ? v : Number(v);
  return { kind: "scalar", numeric: Number.isFinite(n) ? n : undefined };
}
