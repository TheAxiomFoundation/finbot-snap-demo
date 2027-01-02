/**
 * The claim verifier: every dollar figure a reply states must trace to a
 * number a tool actually returned, a number in the user's own prompt (with
 * obvious period conversions), or a simple arithmetic combination of those —
 * or be exactly zero. This is the eval harness's `grounded` check
 * (eval/oracle-eval.ts), promoted from a test-only predicate to a function
 * both the eval and the live route call, so the two never drift apart.
 */

export function dollarsIn(text: string): number[] {
  return [...text.matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, "")));
}

export function numbersInResults(results: unknown[]): Set<number> {
  const out = new Set<number>();
  const visit = (v: unknown) => {
    if (typeof v === "number") {
      out.add(v);
      out.add(Math.round(v));
      out.add(Math.floor(v));
      out.add(Math.ceil(v));
    } else if (typeof v === "string" && /^-?[\d.]+$/.test(v)) {
      out.add(Number(v));
      out.add(Math.round(Number(v)));
    } else if (Array.isArray(v)) {
      v.forEach(visit);
    } else if (v && typeof v === "object") {
      // The app prints these itself (snap-cases.ts, snap-allowance.ts).
      for (const [key, value] of Object.entries(v)) {
        if (["sentences", "not_asked", "error"].includes(key)) dollarsIn(String(value)).forEach(visit);
        else visit(value);
      }
    }
  };
  results.forEach(visit);
  return out;
}

/** Extend grounded numbers with simple shown-arithmetic combinations the
 *  reply may legitimately derive from them: pairwise sums/differences, the
 *  SNAP 30%-of-net figure, and per-unit divisions by small member counts
 *  ("$4,400 across 2 qualifying children" → $2,200). */
export function withDerivedCombinations(grounded: Set<number>): Set<number> {
  const out = new Set(grounded);
  const values = [...grounded].filter((n) => n >= 1 && n <= 1_000_000);
  const cap = 250; // avoid quadratic blowup on huge result sets
  const sample = values.slice(0, cap);
  for (const a of sample) {
    out.add(Math.round(a * 0.3));
    out.add(Math.ceil(a * 0.3));
    out.add(Math.floor(a * 0.3));
    for (const count of [2, 3, 4, 5, 6, 12]) out.add(Math.round(a / count));
    for (const b of sample) {
      out.add(Math.abs(Math.round(a - b)));
      out.add(Math.round(a + b));
    }
  }
  return out;
}

/** What a week's pay and pay every two weeks are multiplied by for a month, as each State prints it: 10 CCR 2506-1, 4.402,
 *  MPP 63-503.242 (QR) and section 11 of New York's SNAP Source Book. */
export const PAY_TO_MONTH: Record<string, readonly [week: string, twoWeeks: string]> = { "us-co-snap": ["4.3", "2.15"], "us-ca-snap": ["4.33", "2.167"], "us-ny-snap": ["4.333333", "2.166666"] };

const states = [
  [/\b(?:Colorado|CO)\b/i, "us-co-snap"],
  [/\b(?:California|CA|CalFresh)\b/i, "us-ca-snap"],
  [/\b(?:New York|NYC?)\b/i, "us-ny-snap"],
] as const;

function frequency(words: string) {
  if (/\b(?:bi[- ]?weekly|every (?:two|2|other) weeks?|fortnightly|per fortnight)\b/i.test(words)) return 1;
  if (/\b(?:weekly|(?:a|per|each|every) week)\b|\/\s*(?:wk|week)\b/i.test(words)) return 0;
  return undefined;
}

export function derivableFromPrompt(prompt: string, program?: string): Set<number> {
  const matches = [...prompt.matchAll(/\$?\d[\d,]*(?:\.\d+)?/g)];
  const numbers = matches.map(([text]) => Number(text.replace(/[$,]/g, "")));
  const allowed = new Set<number>(numbers);
  const rounded = (amount: number) => {
    allowed.add(Math.round(amount));
    allowed.add(Math.floor(amount));
    allowed.add(Math.ceil(amount));
  };
  // The existing products and annual conversions don't imply weekly pay.
  for (const a of numbers) {
    allowed.add(Math.round(a));
    for (const b of numbers) rounded(a * b);
    rounded(a * 12);
    rounded(a / 12);
  }
  const named = states.filter(([pattern]) => pattern.test(prompt));
  const slug = named.length === 1 ? named[0][1] : program;
  if (!slug || !PAY_TO_MONTH[slug] || /\b(?:partial month|only (?:one|1) (?:pay)?check|(?:start|end)(?:s|ed|ing)? (?:a |my )?(?:new )?job (?:mid|late))\b/i.test(prompt)) return allowed;
  for (const [i, match] of matches.entries()) {
    const before = prompt.slice(0, match.index).split(/[.,;!?\n$]|\band\b/i).at(-1)!;
    const after = prompt.slice(match.index! + match[0].length);
    const suffix = after.match(/^\s*(?:(?:in wages|before taxes|gross)\s*)?(?:bi[- ]?weekly|every (?:two|2|other) weeks?|fortnightly|per fortnight|weekly|(?:a|per|each|every) week|\/\s*(?:wk|week))\b/i);
    if (/^\s*(?:monthly|(?:a|per|each|every) month|\/\s*(?:mo|month))\b/i.test(after)) continue;
    const interval = suffix ? frequency(suffix[0]) : frequency(before);
    if (interval === undefined) continue;
    const monthly = numbers[i] * Number(PAY_TO_MONTH[slug][interval]);
    allowed.add(Math.round(monthly * 100) / 100);
    allowed.add(Math.round(monthly));
  }
  // An hourly wage times weekly hours is also a week's pay.
  const hourly = /\$?([\d.]+)\s*(?:\/|an? |per )\s*(?:hour|hr)\b/i.exec(prompt);
  const hours = /([\d.]+)\s*(?:hours?|hrs?)\s*(?:\/|a |per |each )\s*(?:week|wk)\b/i.exec(prompt);
  if (hourly && hours) {
    const pay = Number(hourly[1]) * Number(hours[1]) * Number(PAY_TO_MONTH[slug][0]);
    allowed.add(Math.round(pay * 100) / 100);
    allowed.add(Math.round(pay));
  }
  return allowed;
}

export interface GroundingCheck {
  stated: number[];
  invented: number[];
  grounded: boolean;
}

/** Every dollar figure in `text` must be traceable to `toolResults` or
 *  `promptText` (or a simple derived combination of either) — or be zero.
 *  Non-blocking by design: callers log/annotate `invented`, they don't use
 *  it to withhold the reply. */
export function checkGrounding(text: string, toolResults: unknown[], promptText: string): GroundingCheck {
  const stated = dollarsIn(text);
  const grounded = withDerivedCombinations(numbersInResults(toolResults));
  const programs = new Set(toolResults.flatMap((one) => {
    const slug = (one as { program?: string } | null)?.program;
    return slug && Object.hasOwn(PAY_TO_MONTH, slug) ? [slug] : [];
  }));
  const derivable = derivableFromPrompt(promptText, programs.size === 1 ? [...programs][0] : undefined);
  const invented = stated.filter((n) => !grounded.has(n) && !derivable.has(n) && n !== 0);
  return { stated, invented, grounded: invented.length === 0 };
}
