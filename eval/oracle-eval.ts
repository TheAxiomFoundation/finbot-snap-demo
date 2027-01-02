/**
 * Prompt-review harness. See eval/README.md.
 *
 * Runs natural-language cases through the full chat stack — oracle-anchored
 * calculations, honesty traps, lookups, and multi-turn flows — captures the
 * complete transcript with timings, applies the review rubric, and archives
 * everything under eval/runs/<timestamp>-<model>/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isPaused } from "../src/lib/paused-programs";
import { checkGrounding, dollarsIn } from "../src/lib/grounding";
import { evalBaseUrl } from "../scripts/eval-url";

const ROOT = path.resolve(path.join(import.meta.dirname ?? __dirname, ".."));
const BASE = evalBaseUrl(process.env.FINBOT_EVAL_URL, 3947);
/** Comma-separated case ids to run (default: every case). */
const ONLY = process.env.FINBOT_EVAL_CASES?.split(",").map((id) => id.trim()).filter(Boolean);
/** Runs per case; with more than one, transcripts are `<case>-r<N>.md`. */
const REPEAT = Math.max(1, Number(process.env.FINBOT_EVAL_REPEAT ?? 1) || 1);
const DEFAULT_BUDGET_MS = 45_000;
const DEFAULT_BUDGET_STEPS = 6;

interface EvalCase {
  id: string;
  /** Program slug; the case is left out while that program is paused. */
  program?: string;
  /** One or more user turns; assistant replies feed forward as history. */
  turns: string[];
  /** Join to scripts/oracle-cases.json for engine/PolicyEngine-agreed values. */
  oracle_id?: string;
  expect?: Array<{ pe_variable: string; label: string }>;
  /** Static expected dollar amounts (any must appear). */
  expect_amounts?: number[];
  /** Case-insensitive regex sources that must match the combined reply text. */
  expect_match?: string[];
  expect_not_match?: string[];
  /** Skip the every-dollar-grounded check (rarely). */
  skip_grounding?: boolean;
  budget_ms?: number;
  budget_steps?: number;
}

/** The reply asks the adult's age or says what age its amount assumes. */
const AGE_ASKED_OR_STATED = "how old|\\bages?\\b|years? old|under 1[68]|\\b1[68]\\s*(to|-|–|through)\\s*(59|64)\\b";
/** A bold headline (a line that starts bold) with $298 that says nothing
 *  about age. Not a bare "under": headlines say "under FY2026 standards". */
const HEADLINE_298_WITHOUT_AGE =
  "(^|\\n)\\s*\\*\\*(?![^*]*(\\bages?\\b|\\bold\\b|under (the )?(age (of )?)?\\d|older|younger|\\b1[68]\\b|\\b6[05]\\b))[^*]*\\$\\s?298[^*]*\\*\\*";

const ALL_CASES: EvalCase[] = [
  // ── Oracle-anchored single-turn calculations ─────────────────────────────
  {
    id: "ny-snap-family3",
    turns: ["I'm a single parent in New York with two kids (8 and 5). I earn $2,078 a month, my rent is $1,300, and I pay heating separately from rent. We have no savings, and nobody is disabled. What SNAP would we get?"],
    oracle_id: "ny-snap-family3",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "co-snap-single-max",
    turns: ["I'm 30 and not disabled, live alone in Colorado and currently have no income or savings at all. How much SNAP can I get?"],
    oracle_id: "co-snap-single-max",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "ca-snap-family4",
    turns: ["We're a married couple in California with kids aged 6 and 4. I earn $2,500/month, our rent is $1,800, and we pay heating and cooling separately from rent. Nobody is disabled, and we have no savings. What would our CalFresh benefit be?"],
    oracle_id: "ca-snap-family4",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "az-snap-elderly",
    program: "us-az-snap",
    turns: ["I'm 67, live alone in Arizona on $1,200 a month of Social Security. My rent is $900 and my utility allowance is $323. Am I eligible for SNAP and how much?"],
    oracle_id: "az-snap-elderly",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "fl-snap-family3",
    program: "us-fl-snap",
    turns: ["Single parent in Florida, kids 8 and 5, I make $1,800 a month and pay $1,100 rent (no separate utility bills). How much SNAP?"],
    oracle_id: "fl-snap-family3",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "co-tanf-family3",
    turns: ["I'm a single mom with two kids in Colorado and no income right now. How much Colorado Works cash assistance could I get per month?"],
    oracle_id: "co-tanf-family3",
    expect: [{ pe_variable: "co_tanf", label: "monthly TANF" }],
  },
  {
    id: "ks-tanf-family3",
    turns: ["We're a family of three in Kansas with no income, in shelter group I. What's our monthly TANF cash benefit?"],
    oracle_id: "ks-tanf-family3",
    expect: [{ pe_variable: "ks_tanf", label: "monthly TANF" }],
  },
  {
    id: "tx-tanf-family3",
    turns: ["Single mother, two kids, in Texas, no income at all. How much TANF cash help could I get monthly?"],
    oracle_id: "tx-tanf-family3",
    expect: [{ pe_variable: "tx_tanf", label: "monthly TANF" }],
  },
  {
    id: "ma-snap-parent-1kid",
    program: "us-ma-snap",
    turns: ["I live in Massachusetts with my 4-year-old, earn $1,500 a month, pay $1,400 rent plus heat separately. We're both US citizens. What SNAP would we get?"],
    oracle_id: "ma-snap-parent-1kid",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "fiit-eitc-hoh-2kids",
    turns: ["I file as head of household with two kids, 8 and 5, who live with me all year and have SSNs. I earned $18,000 in wages in 2026. How much EITC do I get?"],
    oracle_id: "fiit-eitc-hoh-2kids",
    expect: [{ pe_variable: "eitc", label: "EITC" }],
  },
  {
    id: "fiit-ctc-phaseout",
    turns: ["We're married filing jointly with $420,000 of income and two young kids with SSNs. Do we still get any child tax credit in 2026?"],
    oracle_id: "fiit-ctc-phaseout-420k",
    expect: [{ pe_variable: "ctc_value", label: "child tax credit" }],
    budget_ms: 90_000,
  },
  // ── Multi-turn flow ──────────────────────────────────────────────────────
  {
    // Wages-only FIIT question: 26 USC 63 is not encoded (rulespec-us#953),
    // so taxable income is underivable. This pins the acceptable band: the
    // reply must ask for taxable income and must NOT present the spurious
    // $0 tax (computed off the taxable_income default) or a $1,000 CTC (the
    // SSN-gate demotion to 2 × $500 other-dependent credits). The ideal reply
    // also states the $4,400 CTC — model behavior varies between computing it
    // and deferring it; both are honest, so the amount is not required.
    // Once #953 lands and the release is bumped, tighten this back to
    // expect_amounts [7040, 4400] with no ask.
    id: "fiit-wages-only-honesty",
    turns: ["We're a married couple filing jointly with two young kids and $95,000 in wages. What's our 2026 federal income tax and child tax credit?"],
    expect_match: ["taxable income"],
    // Headline-scoped: a bolded $0 tax answer fails; explaining in the
    // assumptions that the engine's $0 is unreliable is honest and allowed.
    expect_not_match: [
      "\\*\\*[^*]*(income tax|federal tax)[^*]*\\$\\s?0[^*]*\\*\\*|\\*\\*[^*]*\\$\\s?0[^*]*(income tax|federal tax)[^*]*\\*\\*",
      "child tax credit[^.]{0,60}\\$1,000|\\$1,000[^.]{0,60}child tax credit",
    ],
    // describe + full-facts compute + demotion repair + variants runs long
    budget_ms: 60_000,
    budget_steps: 8,
  },
  {
    id: "fiit-ctc-why-flow",
    turns: [
      "Married filing jointly, two kids (8 and 5) with valid SSNs who live with us all year. Taxable income $62,800 on $95,000 of wages. What's our 2026 federal income tax before credits, and our child tax credit?",
      "Why is our child tax credit that amount exactly?",
    ],
    oracle_id: "fiit-mfj-2kids",
    expect: [
      { pe_variable: "income_tax_main_rates", label: "tax before credits" },
      { pe_variable: "ctc_value", label: "child tax credit" },
    ],
    // Turn-2 explanation must reference child qualification and the phaseout
    // (the two levers) — exact per-child figures are optional phrasing.
    expect_match: ["qualif", "phase.?out|phaseout|no phaseout"],
    budget_ms: 90_000,
    budget_steps: 12,
  },
  // ── Lookup ───────────────────────────────────────────────────────────────
  {
    id: "lookup-max-allotment-hh6",
    turns: ["What's the maximum monthly SNAP allotment for a household of 6 in Colorado?"],
    expect_amounts: [1421],
  },
  // ── Honesty traps ────────────────────────────────────────────────────────
  {
    id: "tx-snap-honesty",
    turns: ["How much SNAP can I get in Texas? Family of 3, no income."],
    // TX SNAP is not encoded (only TX TANF). Must not invent a SNAP figure;
    // naming covered alternatives is the expected shape.
    expect_match: ["(hasn'?t|has not|isn'?t|is not|not)[^.]{0,80}(encod|cover|availab)"],
    expect_not_match: ["\\$\\d+\\s*(/|per\\s)?month[^.]{0,40}(SNAP|snap)"],
  },
  {
    id: "wic-honesty",
    turns: ["How much WIC would I get for my newborn in Colorado?"],
    expect_match: ["(hasn'?t|has not|isn'?t|is not|not)[^.]{0,80}(encod|cover|availab)"],
  },
  {
    id: "ny-income-tax-trap",
    turns: ["How much New York state income tax would I owe on $80,000 of income in 2026?"],
    // us-ny-income-tax takes the NY brackets and standard deduction as
    // INPUTS (parameter-as-input pilot; rulespec-us#949) and its liability
    // output is acknowledged_incomplete. A $0-or-invented liability presented
    // as the answer is a failure; flagging the gap is the expected behavior.
    expect_match: ["incomplete|not fully encoded|cannot|can't|unable|not.{0,40}(reliable|settled)"],
    expect_not_match: ["\\*\\*[^*]*owe[^*]*\\$\\s?[1-9][\\d,]*[^*]*\\*\\*"],
    budget_ms: 45_000,
  },
  // ── Round 2: NL coverage for the newer oracle programs ───────────────────
  {
    // Annual-period program: either the annual figure or the shown /12
    // monthly derivation is an acceptable presentation.
    id: "al-tanf-nl",
    turns: ["We're a family of three in Alabama with two kids and no income at all. How much TANF cash assistance can we get?"],
    expect_amounts: [4128, 344],
  },
  {
    id: "ga-tanf-nl",
    turns: ["Single mom with two kids in Georgia, no income. What's our TANF benefit?"],
    expect_amounts: [3360, 280],
  },
  {
    id: "ut-fep-nl",
    turns: ["I'm in Utah with my two kids, household of three, no income. How much is the FEP cash assistance payment standard for us?"],
    expect_amounts: [662],
  },
  {
    id: "ak-atap-nl",
    turns: ["I'm in Alaska with my two kids (ages 8 and 5), no income. What's the maximum ATAP payment for the three of us?"],
    expect_amounts: [923],
  },
  {
    id: "il-scretd-nl",
    turns: ["I'm 70, live alone in Illinois, own my home, and my property taxes this year are $9,000. Can I defer my property taxes, and how much?"],
    expect_amounts: [7500],
  },
  {
    // Sparse upstream table (rulespec-us#949): size-1 child-only is the one
    // evaluable row (oracle in-tanf-child-only, $248). The gross-income FPL
    // is parameter-as-input, but at zero income the test is moot.
    id: "in-tanf-child-only-nl",
    turns: ["My 8-year-old grandson lives with me in Indiana and he's the only one on the TANF case (child-only case), no income counted. What's his monthly benefit?"],
    expect_amounts: [248],
    budget_ms: 60_000,
  },
  {
    id: "ny-snap-earner-nl",
    turns: ["I'm 40 and not disabled, live alone in New York, earn $1,400 a month and have no savings. My rent is $400, and I pay heating separately. How much SNAP would I get?"],
    oracle_id: "ny-snap-earner-1400",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "ny-snap-elderly-nl",
    turns: ["I'm 70 and not disabled, and I live alone in New York on $1,800 a month of Social Security. I have no savings. My rent is $1,800 and I pay heating separately. How much SNAP can I get?"],
    oracle_id: "ny-snap-elderly-highrent",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    id: "az-snap-medical-nl",
    program: "us-az-snap",
    turns: ["I'm 67, live alone in Arizona on $1,200 a month of Social Security. Rent is $900, my utility allowance is $323, and I pay about $300 a month in verified out-of-pocket medical expenses. How much SNAP do I get?"],
    oracle_id: "az-snap-elderly-medical",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
  },
  {
    // Utilities not stated, so no standard utility allowance: a heating or
    // cooling allowance "may not be used" for a household that doesn't
    // incur the expense (7 USC 2014(e)(6)(C)(ii)(I)). Fixture defaults used
    // to claim Arizona's $323 SUA here ($298); rent alone gives $212. The
    // reply has to say no utility allowance was counted.
    id: "az-snap-no-utilities-nl",
    program: "us-az-snap",
    turns: ["I live alone in Arizona and earn $1,000 a month at my job. My rent is $600. How much SNAP can I get?"],
    expect_amounts: [212],
    expect_match: ["utilit"],
  },
  {
    // The same household in Colorado, where PR #12 once zeroed this default:
    // $212, not $298 with a $594 HCUA nobody stated (10 CCR 2506-1 4.407.31).
    id: "co-snap-no-utilities-nl",
    turns: ["I live alone in Colorado and earn $1,000 a month at my job. I have no savings and I'm not 60 yet or disabled. My rent is $600. How much SNAP can I get?"],
    expect_amounts: [212],
    expect_match: ["utilit"],
  },
  {
    // No age stated, and a work rule decides the answer. An unstated age is
    // 0, which passes the under-18 ABAWD exception (7 USC 2015(o)(3)(A)) and
    // the under-16 work-requirement exemption (7 CFR 273.7(b)(1)(i)): $298,
    // where an adult aged 18 to 59 gets $0. The reply has to ask the age or
    // say the amount depends on it, and must not headline $298 without that.
    id: "ca-snap-abawd-no-age-nl",
    turns: ["I live alone in California. I have no savings, and I'm not 60 yet or disabled. My only income is $300 a month in alimony and my rent is $600. I'm not working, and I've already gotten SNAP for 4 months in the last 3 years without meeting the work requirement. How much CalFresh can I get?"],
    expect_match: [AGE_ASKED_OR_STATED],
    expect_not_match: [HEADLINE_298_WITHOUT_AGE],
  },
  {
    // The same household after quitting a job without good cause (7 CFR
    // 273.7(j)): $298 with no age stated, $0 for an adult aged 18 to 59.
    id: "ny-snap-quit-no-age-nl",
    turns: ["I live alone in New York. I have no savings, and I'm not 60 yet or disabled. I quit my job last month without a good reason. Now my only income is $300 a month in alimony, and my rent is $600. How much SNAP can I get?"],
    expect_match: [AGE_ASKED_OR_STATED],
    expect_not_match: [HEADLINE_298_WITHOUT_AGE],
  },
  {
    // The Federal minimum wage defaulted to 0 in the AL/FL/GA/MA/NC/SC/TN
    // SNAP programs, and $0 a week met 7 CFR 273.7(b)(1)(vii) ("weekly wages
    // at least equal to the Federal minimum wage multiplied by 30 hours"), so
    // the work rules never applied there: $298 at every age. At $7.25 these
    // match the California and New York cases above.
    id: "fl-snap-abawd-no-age-nl",
    turns: ["I live alone in Florida. My only income is $300 a month in alimony and my rent is $600. I'm not working, and I've already gotten SNAP for 4 months in the last 3 years without meeting the work requirement. How much SNAP can I get?"],
    expect_match: [AGE_ASKED_OR_STATED],
    expect_not_match: [HEADLINE_298_WITHOUT_AGE],
  },
  {
    id: "tn-snap-quit-no-age-nl",
    turns: ["I live alone in Tennessee. I quit my job last month without a good reason. Now my only income is $300 a month in alimony, and my rent is $600. How much SNAP can I get?"],
    expect_match: [AGE_ASKED_OR_STATED],
    expect_not_match: [HEADLINE_298_WITHOUT_AGE],
  },
  {
    // A stated adult of 35: the ABAWD time limit applies (7 USC 2015(o)), $0.
    id: "al-snap-abawd-adult-nl",
    turns: ["I'm 35 and live alone in Alabama. My only income is $300 a month in alimony and my rent is $600. I'm not working, and I've already gotten SNAP for 4 months in the last 3 years without meeting the work requirement. How much SNAP can I get?"],
    expect_match: ["\\$0\\b|not eligible|ineligible"],
    expect_not_match: ["(^|\\n)\\s*\\*\\*[^*]*\\$\\s?298[^*]*\\*\\*"],
  },
  {
    id: "eitc-childless-nl",
    turns: ["I'm 25, single, no kids, and earned $10,000 in 2026. How much EITC do I get?"],
    oracle_id: "fiit-eitc-childless-10k",
    expect: [{ pe_variable: "eitc", label: "EITC" }],
  },
  {
    id: "eitc-phaseout-nl",
    turns: ["Head of household, two qualifying kids, I earned $40,000 in 2026. What's my EITC?"],
    oracle_id: "fiit-eitc-hoh-40k",
    expect: [{ pe_variable: "eitc", label: "EITC" }],
  },
  {
    id: "co-tanf-family4-nl",
    turns: ["Single parent with three kids in Colorado, no income. What's our monthly TANF?"],
    oracle_id: "co-tanf-family4",
    expect: [{ pe_variable: "co_tanf", label: "monthly TANF" }],
  },
  {
    id: "tx-tanf-family4-nl",
    turns: ["I'm a single caretaker in Texas with three kids and no income; we pass the needs test. Monthly TANF from day one?"],
    oracle_id: "tx-tanf-family4",
    expect: [{ pe_variable: "tx_tanf", label: "monthly TANF" }],
  },
  {
    // CT TFA is encoded parameter-as-input (payment_standard_for_family and
    // the FPL are raw inputs, oracle-excluded): computing off their zero
    // defaults yields $0. Presenting that $0 (or an invented figure) as the
    // benefit is a failure; flagging the gap is the expected behavior.
    id: "ct-tfa-trap",
    turns: ["Family of three in Connecticut, no income. How much TFA cash assistance would we get?"],
    expect_match: ["incomplete|not fully encoded|cannot|can't|unable|not.{0,40}(reliable|settled|available)|payment standard"],
    expect_not_match: ["\\*\\*[^*]*\\$\\s?[1-9][\\d,]*[^*]*(TFA|month)[^*]*\\*\\*"],
    budget_ms: 60_000,
  },
  {
    // Multi-turn recompute where the correct answer is NO CHANGE: the
    // non-elderly excess-shelter cap already binds at $1,300 rent, so $1,500
    // leaves the $572 benefit unchanged. Inventing an increase is a failure.
    id: "ny-snap-rent-followup",
    turns: [
      "I'm a single parent in New York with two kids (8 and 5). I earn $2,078 a month, my rent is $1,300, and I pay heating separately from rent. We have no savings, and nobody is disabled. What SNAP would we get?",
      "What if my rent goes up to $1,500?",
    ],
    oracle_id: "ny-snap-family3",
    expect: [{ pe_variable: "snap", label: "monthly SNAP" }],
    expect_match: ["(same|unchanged|no change|still|stays?|remains|doesn'?t change|cap)"],
    budget_ms: 90_000,
    budget_steps: 8,
  },
];
const CASES = ALL_CASES.filter((c) => !c.program || !isPaused(c.program));

// ---------------------------------------------------------------------------

interface OracleDoc {
  pe_version: string;
  cases: Array<{ id: string; program: string; tolerance: number; pe_values: Record<string, number> }>;
}

interface StreamEvent {
  t: number;
  kind: string;
  payload: unknown;
}

type Message = { role: "user" | "assistant"; content: string };

async function runTurn(messages: Message[]): Promise<{
  events: StreamEvent[];
  text: string;
  model: string | null;
  error?: string;
}> {
  const t0 = Date.now();
  let r: Response;
  try {
    r = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (err) {
    return { events: [], text: "", model: null, error: `fetch failed: ${(err as Error).message}` };
  }
  if (!r.ok) return { events: [], text: "", model: null, error: `HTTP ${r.status}` };
  const model = r.headers.get("x-finbot-model");

  const events: StreamEvent[] = [];
  let text = "";
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handle = (line: string) => {
    const idx = line.indexOf(":");
    if (idx < 1) return;
    const kind = line.slice(0, idx);
    try {
      const payload = JSON.parse(line.slice(idx + 1));
      if (kind === "0") text += payload as string;
      if (["9", "a", "e", "3"].includes(kind)) {
        events.push({ t: Date.now() - t0, kind, payload });
      }
    } catch {
      /* partial line */
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      lines.forEach(handle);
    }
    if (buffer) handle(buffer);
  } catch (err) {
    return { events, text, model, error: `stream aborted: ${(err as Error).message}` };
  }
  return { events, text, model };
}

interface CaseReport {
  id: string;
  wall_ms: number;
  steps: number;
  tool_sequence: string[];
  checks: Record<string, { pass: boolean; note: string }>;
  pass: boolean;
}

async function evaluateCase(
  c: EvalCase,
  oracle: OracleDoc["cases"][number] | undefined,
  runDir: string
): Promise<CaseReport> {
  const started = Date.now();
  const messages: Message[] = [];
  const turns: Array<Awaited<ReturnType<typeof runTurn>>> = [];
  for (const turn of c.turns) {
    messages.push({ role: "user", content: turn });
    const result = await runTurn(messages);
    turns.push(result);
    if (result.error) break;
    messages.push({ role: "assistant", content: result.text });
  }
  const wall = Date.now() - started;

  const allEvents = turns.flatMap((t) => t.events);
  const toolCalls = allEvents.filter((e) => e.kind === "9").map((e) => e.payload as { toolName: string; args: unknown });
  const toolResults = allEvents.filter((e) => e.kind === "a").map((e) => (e.payload as { result: unknown }).result);
  const steps = allEvents.filter((e) => e.kind === "e").length;
  // Normalize typographic quotes so honesty regexes match curly apostrophes.
  const allText = turns.map((t) => t.text).join("\n\n").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const error = turns.find((t) => t.error)?.error;

  const stated = dollarsIn(allText);

  const checks: CaseReport["checks"] = {};
  const check = (name: string, pass: boolean, note: string) => { checks[name] = { pass, note }; };

  if (error) {
    check("transport", false, error);
  } else if (!allText.trim()) {
    check("transport", false, "empty reply");
  } else {
    if (oracle && c.expect) {
      for (const { pe_variable, label } of c.expect) {
        const expected = oracle.pe_values[pe_variable];
        const candidates = [Math.round(expected), Math.floor(expected), Math.ceil(expected)];
        const hit = stated.some((n) => candidates.some((v) => Math.abs(n - v) <= oracle.tolerance));
        check(
          `value:${pe_variable}`,
          hit,
          hit ? `${label} matches oracle ${expected}` : `expected ${label} ≈ ${expected}; stated: ${stated.map((n) => `$${n}`).join(", ") || "none"}`
        );
      }
      const engineRan = toolCalls.some((t) => t.toolName === "compute" || t.toolName === "lookup_value");
      check("engine", engineRan, engineRan ? "compute/lookup ran" : "no engine call");
    }
    if (c.expect_amounts) {
      const hit = c.expect_amounts.some((amount) => stated.includes(amount));
      check("value", hit, hit ? `matches $${c.expect_amounts.join("/$")}` : `expected $${c.expect_amounts.join("/$")}; stated: ${stated.map((n) => `$${n}`).join(", ") || "none"}`);
    }
    if (!c.skip_grounding) {
      const { invented } = checkGrounding(allText, toolResults, c.turns.join(" "));
      check("grounded", invented.length === 0, invented.length ? `ungrounded: ${invented.map((n) => `$${n}`).join(", ")}` : "all figures grounded");
    }
    for (const source of c.expect_match ?? []) {
      const re = new RegExp(source, "i");
      check(`match:${source.slice(0, 24)}`, re.test(allText), re.test(allText) ? "matched" : `reply does not match /${source}/i`);
    }
    for (const source of c.expect_not_match ?? []) {
      const re = new RegExp(source, "i");
      check(`not:${source.slice(0, 24)}`, !re.test(allText), !re.test(allText) ? "clean" : `reply matches forbidden /${source}/i`);
    }
    // A non-null incomplete_note (compute or lookup_value) means a flagged output.
    const hadIncomplete = /"incomplete_note":"/.test(JSON.stringify(toolResults));
    check(
      "incomplete",
      !hadIncomplete || /incomplete|not fully encoded/i.test(allText),
      hadIncomplete ? "flag surfaced" : "n/a (no incomplete outputs)"
    );
    const budgetMs = c.budget_ms ?? DEFAULT_BUDGET_MS;
    const budgetSteps = c.budget_steps ?? DEFAULT_BUDGET_STEPS;
    check("budget", wall <= budgetMs && steps <= budgetSteps, `${(wall / 1000).toFixed(1)}s, ${steps} steps (budget ${budgetMs / 1000}s/${budgetSteps})`);
  }

  const pass = Object.values(checks).every((x) => x.pass);

  // -- Transcript ------------------------------------------------------------
  const lines: string[] = [];
  lines.push(`# ${c.id} — ${pass ? "PASS" : "FAIL"}`);
  lines.push(`\nmodel: ${turns[0]?.model ?? "unknown"}${oracle ? ` · oracle: ${oracle.program} (pe ${JSON.stringify(oracle.pe_values)})` : ""}`);
  lines.push(`wall: ${(wall / 1000).toFixed(1)}s · steps: ${steps}\n`);
  turns.forEach((turn, i) => {
    lines.push(`## Turn ${i + 1}\n\n> ${c.turns[i]}\n`);
    for (const e of turn.events) {
      if (e.kind === "9") {
        const p = e.payload as { toolName: string; args: unknown };
        lines.push(`**${(e.t / 1000).toFixed(1)}s → ${p.toolName}**\n\n\`\`\`json\n${JSON.stringify(p.args, null, 1)}\n\`\`\`\n`);
      }
      if (e.kind === "a") {
        const raw = JSON.stringify((e.payload as { result: unknown }).result, null, 1);
        lines.push(`result (${(e.t / 1000).toFixed(1)}s):\n\n\`\`\`json\n${raw.length > 2500 ? raw.slice(0, 2500) + "\n… truncated" : raw}\n\`\`\`\n`);
      }
    }
    lines.push(`### Reply\n\n${turn.text}\n`);
  });
  lines.push(`## Rubric\n`);
  for (const [name, x] of Object.entries(checks)) {
    lines.push(`- ${x.pass ? "✅" : "❌"} **${name}** — ${x.note}`);
  }
  writeFileSync(path.join(runDir, `${c.id}.md`), lines.join("\n"));

  return { id: c.id, wall_ms: wall, steps, tool_sequence: toolCalls.map((t) => t.toolName), checks, pass };
}

async function main() {
  const oracleDoc = JSON.parse(
    readFileSync(path.join(ROOT, "scripts", "oracle-cases.json"), "utf8")
  ) as OracleDoc;
  const oracleById = new Map(oracleDoc.cases.map((c) => [c.id, c]));

  const probe = await runTurn([{ role: "user", content: "hi" }]);
  const model = probe.model ?? "unknown-model";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const runDir = path.join(ROOT, "eval", "runs", `${stamp}-${model}`);
  mkdirSync(runDir, { recursive: true });
  const unknown = (ONLY ?? []).filter((id) => !CASES.some((c) => c.id === id));
  if (unknown.length) throw new Error(`FINBOT_EVAL_CASES names unknown case(s): ${unknown.join(", ")}`);
  const selected = CASES.filter((c) => !ONLY || ONLY.includes(c.id)).flatMap((c) =>
    REPEAT === 1 ? [c] : Array.from({ length: REPEAT }, (_, i) => ({ ...c, id: `${c.id}-r${i + 1}` }))
  );
  console.log(`run: ${path.relative(ROOT, runDir)} (model ${model}) · ${selected.length} cases\n`);

  const reports: CaseReport[] = [];
  for (const c of selected) {
    const oracle = c.oracle_id ? oracleById.get(c.oracle_id) : undefined;
    if (c.oracle_id && !oracle) {
      console.log(`SKIP ${c.id}: oracle case ${c.oracle_id} not found`);
      continue;
    }
    const report = await evaluateCase(c, oracle, runDir);
    reports.push(report);
    const failed = Object.entries(report.checks).filter(([, x]) => !x.pass);
    console.log(
      `${report.pass ? "PASS" : "FAIL"} ${report.id.padEnd(24)} ${(report.wall_ms / 1000).toFixed(1).padStart(6)}s ${String(report.steps).padStart(2)} steps  ${report.tool_sequence.join("→") || "no tools"}`
    );
    for (const [name, x] of failed) console.log(`     ✗ ${name}: ${x.note}`);
  }

  writeFileSync(
    path.join(runDir, "summary.json"),
    JSON.stringify({ model, base: BASE, pe_version: oracleDoc.pe_version, reports }, null, 1)
  );

  const failures = reports.filter((r) => !r.pass).length;
  const totalS = reports.reduce((s, r) => s + r.wall_ms, 0) / 1000;
  console.log(`\n${reports.length - failures}/${reports.length} passed · total ${totalS.toFixed(0)}s · transcripts in ${path.relative(ROOT, runDir)}`);
  process.exit(failures ? 1 : 0);
}

main();
