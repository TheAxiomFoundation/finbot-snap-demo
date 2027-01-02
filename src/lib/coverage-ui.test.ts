import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import type { ToolInvocation } from "ai";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { getCatalog, getProgram } from "./catalog";
import { programDisclosures } from "./catalog-overlay";
import * as coverage from "./coverage";
import { programCoverageStatuses, summarizeCoverage } from "./coverage";
import { legalIdToUrl } from "./legal-links";
import { MODEL_PROVIDER } from "./model-label";
import { PIN_AS_OF_LINE } from "./pin-stamp";
import { formatValue } from "./money";

function loadComponent<T>(filename: string, modules: Record<string, unknown>): T {
  const file = path.resolve(__dirname, "../components", filename);
  const exports = {};
  runInNewContext(ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    exports,
    require(name: string) {
      if (!(name in modules)) throw new Error(`Unmocked dependency: ${name}`);
      return modules[name];
    },
  });
  return exports as T;
}

describe("catalog coverage in tool cards", () => {
  const statuses = programCoverageStatuses(getCatalog().programs);
  const cards = loadComponent<{ ToolCallCard: (props: { invocation: ToolInvocation; programCoverage: typeof statuses }) => React.ReactElement }>("ToolCallCard.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "@/lib/legal-links": { legalIdToUrl }, "@/lib/money": { formatValue },
  });
  const { ToolCallCard } = cards;
  const { AssistantTurn } = loadComponent<{ AssistantTurn: (props: { toolInvocations: ToolInvocation[]; programCoverage: typeof statuses }) => React.ReactElement }>("AssistantTurn.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "react": { useState: () => [true, () => undefined] },
    "./ActivityTrail": {}, "./MarkdownText": {}, "./RunningPill": {}, "./ToolCallCard": cards,
  });

  it("shows program status in compute, describe and lookup cards", () => {
    for (const toolName of ["compute", "describe_program", "lookup_value"]) {
      const invocation: ToolInvocation = {
        state: "result", toolCallId: toolName, toolName,
        args: { program: "us-co-snap" }, result: { program: "us-co-snap", outputs: [], inputs: {}, applied: {} },
      };
      const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
      expect(html).toContain(statuses["us-co-snap"]);
      expect(html).toContain("snap_eligible");
    }
  });

  it("shows status for each program in the catalog list", () => {
    const invocation: ToolInvocation = {
      state: "result", toolCallId: "list", toolName: "list_programs", args: {},
      result: { programs: getCatalog().programs },
    };
    const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
    for (const status of Object.values(statuses)) expect(html).toContain(status);
  });

  it("says of a law without its text only what is known", () => {
    const card = (resolution: string) => renderToStaticMarkup(ToolCallCard({
      invocation: {
        state: "result", toolCallId: "law", toolName: "fetch_citation", args: {},
        result: { legal_id: "us:statutes/7/2011", url: "https://example.com/us/statute/7/2011", heading: null, body_excerpt: null, resolution },
      },
      programCoverage: statuses,
    }));
    expect(card("not_fetched")).toContain("No excerpt is available here.");
    expect(card("not_fetched")).toContain('href="https://example.com/us/statute/7/2011"');
    expect(card("not_fetched")).not.toContain("corpus");
    expect(card("not_found")).toContain("The Axiom corpus has no text for this legal id yet.");
    expect(card("unavailable")).toContain("The text isn’t available right now.");
    expect(card("unavailable")).not.toContain("corpus");
    // The line about the step says the same whatever came of it.
    const { ActivityTrail } = loadComponent<{ ActivityTrail: (props: { invocations: ToolInvocation[] }) => React.ReactElement }>("ActivityTrail.tsx", { "react/jsx-runtime": jsxRuntime });
    const step = { toolCallId: "law", toolName: "fetch_citation", args: { legal_id: "us:statutes/7/2011" } };
    const line = (invocation: ToolInvocation) => renderToStaticMarkup(ActivityTrail({ invocations: [invocation] }));
    expect(line({ ...step, state: "call" })).toContain("looking up us:statutes/7/2011");
    for (const resolution of ["not_fetched", "unavailable", "not_found", "structural_fallback"]) {
      expect(line({ ...step, state: "result", result: { resolution } }), resolution).toContain("looked up us:statutes/7/2011");
    }
  });

  it("shows the failed gate behind a $0 output", () => {
    const gate = {
      name: "eitc_allowed",
      value: "not_holds",
      legal_id: "us:statutes/26/32#eitc_allowed",
      requires: [{ slot: "taxpayer_includes_required_social_security_number_on_return", value: true }],
      requires_any: [{ rule: "eitc_demographic_eligible", any_of: [[{ slot: "eitc_child_count", op: "gt", value: 0, computed: true }]] }],
    };
    const invocation: ToolInvocation = {
      state: "result", toolCallId: "compute", toolName: "compute", args: { program: "us-fiit" },
      result: {
        primary_output: "income_tax_before_refundable_credits", applied: {},
        outputs: [
          { name: "income_tax_before_refundable_credits", label: "Income tax", value: 1585, unit: "USD", semantics: "scalar" },
          { name: "eitc", label: "Eitc", value: 0, unit: "USD", semantics: "scalar", zero_because: [gate] },
        ],
      },
    };
    const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
    expect(html).toContain("0 because Eitc allowed ✗ does not hold");
    expect(html).toContain("requires: taxpayer_includes_required_social_security_number_on_return=true");
    expect(html).toContain("eitc_child_count&gt;0 (computed)");
  });

  it("shows each request disclosure once and escapes text", () => {
    const note = "SNAP figures use FY2026 standards.";
    const invocation: ToolInvocation = {
      state: "result", toolCallId: "compute", toolName: "compute", args: { program: "us-ca-snap" },
      result: { applied: { disclosures: [note, note, "<script>alert(1)</script>"], notes: ["Set snap_x_for_household_size=3 to match members[]"] }, outputs: [] },
    };
    const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
    expect(html.split(note)).toHaveLength(2);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    // Model-facing instructions in applied.notes never reach the card.
    expect(html).not.toContain("to match members[]");
  });

  it("shows a repeated program disclosure once per assistant turn, retaining changed assumptions", () => {
    const note = "SNAP figures use FY2026 standards.";
    const invocations: ToolInvocation[] = [1, 2].map((n) => ({
      state: "result", toolCallId: `compute-${n}`, toolName: "compute", args: { program: "us-ny-snap" },
      result: { applied: { disclosures: [note, ...(n === 1 ? [note] : []), `Earned income assumption ${n}`] }, outputs: [] },
    }));
    const html = renderToStaticMarkup(AssistantTurn({ toolInvocations: invocations, programCoverage: statuses }));
    expect(html.split(note)).toHaveLength(2);
    expect(html).toContain("Earned income assumption 1");
    expect(html).toContain("Earned income assumption 2");
  });

  it("says for the Illinois application requirements what the collector may accept, and nothing of the deferral amount", () => {
    const [freeze, ...others] = programDisclosures(getProgram("us-il-scretd")!);
    expect(freeze).toContain("When checking the application requirements, Axiom takes eligibility for the senior assessment freeze as proof");
    expect(freeze).toContain("you'll be 65 by June 1");
    expect(freeze).toContain("you've owned and lived in an Illinois home for the last three years. Ask your county collector whether they accept it.");
    expect(others).toEqual([]);
  });

  it.each<[string, string, number]>([["us-oasdi-wage-tax", "1989", 2], ["us-il-scretd", "2011", 1]])("shows the notes of %s on the first result after a call that failed (%s)", (slug, year, count) => {
    const notes = programDisclosures(getProgram(slug)!);
    expect(notes).toHaveLength(count);
    const error = `Axiom has no rule in force for ${year}.`;
    const call = (id: string, result: unknown): ToolInvocation => ({ state: "result", toolCallId: id, toolName: "compute", args: { program: slug }, result });
    const failed = call("failed", { error, kind: "no_formula_version", applied: { disclosures: [...notes, error] } });
    const good = (id: string) => call(id, { applied: { disclosures: notes }, period: "2026", outputs: [] });
    const html = renderToStaticMarkup(AssistantTurn({ toolInvocations: [failed, good("first"), good("second")], programCoverage: statuses }));
    const [before, first, second] = html.split('class="tool-card"').slice(1);
    expect(before).toContain(error);
    for (const note of notes.map((text) => renderToStaticMarkup(jsxRuntime.jsx("i", { children: text })).slice(3, -4))) {
      expect([before, first, second].map((card) => card.split(note).length - 1)).toEqual([0, 1, 0]);
    }
  });

  it("shows the amended statute a compute's failed check applied, in the card and in Sources", () => {
    // The shape computeProgram returns for the Florida refugee starter.
    const statute = "https://app.axiom-foundation.org/us/statute/7/2015/f";
    const amended = {
      legal_id: "us:statutes/7/2015/f", citation: "7 U.S.C. 2015(f)", enacted_by: "P.L. 119-21, §10108",
      effective: "2025-07-04", applies_from: "2025-08-01", url: statute, note: "…",
    };
    const failed = () => [{
      name: "snap_member_citizenship_or_alien_status_eligible", source: "7 CFR 273.4(a), 7 CFR 273.4(b)(2)",
      legal_id: "us:regulations/7-cfr/273/4#snap_member_citizenship_or_alien_status_eligible", amended_by: amended,
    }];
    const compute = (member_checks?: unknown[]): ToolInvocation => ({
      state: "result", toolCallId: "compute", toolName: "compute", args: { program: "us-fl-snap" },
      result: {
        program: "us-fl-snap", primary_output: "snap_benefit", applied: {}, member_count: 2,
        outputs: [
          { name: "snap_benefit", label: "Snap benefit", value: 0, unit: "USD", semantics: "scalar" },
          { name: "snap_eligible", label: "Snap eligible", value: "not_holds", semantics: "judgment", failed_because: failed() },
          { name: "snap_eligible_core", label: "Snap eligible core", value: "not_holds", semantics: "judgment", failed_because: failed() },
        ],
        ...(member_checks && { member_checks }),
        citations: [{ id: "us:statutes/7/2015/f", url: statute }],
      },
    });
    const line = "Snap member citizenship or alien status eligible applies";
    const invocation = compute([
      { member: 1, checks: [{ name: "snap_member_eligible", value: "not_holds", failed_because: failed() }] },
      { member: 2, checks: [{ name: "snap_member_eligible", value: "not_holds", failed_because: failed() }] },
    ]);
    const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
    expect(html).toContain(`href="${statute}"`);
    expect(html).toContain("as amended by P.L. 119-21, §10108 (effective 2025-07-04; encoded for periods from 2025-08-01)");
    // Once per member: the member rows carry it, so the household line,
    // which would repeat them, is left out.
    expect(html.split(line)).toHaveLength(3);
    // It names the law applied, never an outcome of the amendment.
    expect(html).not.toMatch(/changed this|same result|earlier formula/);

    // With no member check carrying it, the household shows it once.
    const household = renderToStaticMarkup(ToolCallCard({ invocation: compute(), programCoverage: statuses }));
    expect(household.split(line)).toHaveLength(2);

    // AZ, CA, CO and NY gate members on the check itself, which carries
    // its own amended_by; all but CO also on snap_member_eligible, which fails
    // because of it. Still one line per member, and none for the household.
    const gate = { name: "snap_member_citizenship_or_alien_status_eligible", value: "not_holds", amended_by: amended };
    const gated = renderToStaticMarkup(ToolCallCard({
      invocation: compute([
        { member: 1, checks: [gate, { name: "snap_member_eligible", value: "not_holds", failed_because: failed() }] },
        { member: 2, checks: [gate] },
      ]),
      programCoverage: statuses,
    }));
    expect(gated.split(line)).toHaveLength(3);

    const turn = renderToStaticMarkup(AssistantTurn({ toolInvocations: [invocation], programCoverage: statuses }));
    expect(turn.split("Sources:")[1]).toContain(`href="${statute}"`);
  });

  it("shows the amended statute a lookup applied", () => {
    const invocation: ToolInvocation = {
      state: "result", toolCallId: "lookup", toolName: "lookup_value", args: { program: "us-fl-snap" },
      result: {
        program: "us-fl-snap", name: "snap_member_citizenship_or_alien_status_eligible", value: "not_holds", entity: "Person",
        legal_id: "us:regulations/7-cfr/273/4#snap_member_citizenship_or_alien_status_eligible",
        url: "https://app.axiom-foundation.org/us/regulation/7/273/4", applied: {},
        amended_by: {
          legal_id: "us:statutes/7/2015/f", citation: "7 U.S.C. 2015(f)", enacted_by: "P.L. 119-21, §10108",
          applies_from: "2025-08-01", url: "https://app.axiom-foundation.org/us/statute/7/2015/f",
        },
      },
    };
    const html = renderToStaticMarkup(ToolCallCard({ invocation, programCoverage: statuses }));
    expect(html).toContain("Applies <a");
    expect(html).toContain("as amended by P.L. 119-21, §10108 (encoded for periods from 2025-08-01)</div>");
  });
});

describe("the activity trail", () => {
  const { ActivityTrail } = loadComponent<{ ActivityTrail: (props: { invocations: ToolInvocation[] }) => React.ReactElement }>("ActivityTrail.tsx", { "react/jsx-runtime": jsxRuntime });

  it("says of a calculation whether it gave its headline, other results or none", () => {
    const call = { toolCallId: "a", toolName: "compute", args: { program: "us-ct-tanf" } };
    const trail = (invocation: ToolInvocation) => renderToStaticMarkup(ActivityTrail({ invocations: [invocation] }));
    const result = (value: number | null, other: string | null = "holds") => ({ primary_output: "ct_tfa", outputs: [{ name: "ct_tfa", value }, { name: "ct_tfa_resources_eligible", value: other }] });
    expect(trail({ ...call, state: "call" })).toContain("running us-ct-tanf in the rules engine");
    expect(trail({ ...call, state: "result", result: result(0) })).toContain("computed us-ct-tanf in the rules engine");
    const part = trail({ ...call, state: "result", result: result(null) });
    expect(part).toContain("computed us-ct-tanf, amount not available");
    expect(part).not.toContain("no result");
    for (const without of [result(null, null), { error: "calculation failed", hint: "" }]) {
      const text = trail({ ...call, state: "result", result: without });
      expect(text).toContain("no result for us-ct-tanf");
      expect(text).not.toContain("computed");
    }
  });
});

describe("compact session notice", () => {
  const { SessionNotice } = loadComponent<{ SessionNotice: (props: { modelLabel: string; coverage: ReturnType<typeof summarizeCoverage>; pinAsOf: string }) => React.ReactElement }>("SessionNotice.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "next/link": { default: ({ href, children }: { href: string; children: React.ReactNode }) => jsxRuntime.jsx("a", { href, children }) },
    "@/lib/coverage": coverage, "@/lib/model-label": { MODEL_PROVIDER },
  });

  it("keeps the AI and estimate disclosure visible and analytics details collapsed", () => {
    const html = renderToStaticMarkup(SessionNotice({ modelLabel: "GPT-6 Luna", coverage: summarizeCoverage(getCatalog().programs), pinAsOf: PIN_AS_OF_LINE }));
    const visible = html.split("<details")[0];
    expect(visible).toContain("Replies come from an AI (OpenAI");
    expect(visible).toContain("not a person or a government agency");
    expect(visible).toContain("Answers are estimates from encoded rules that may be incomplete");
    // The personal-data warning stays outside the collapsed details.
    expect(visible).toContain("Social Security numbers");
    expect(html).toContain("may keep them for a time");
    expect(html).toContain("parent&rsquo;s or guardian&rsquo;s permission".replace(/&rsquo;/g, "’"));
    expect(html).toContain("<summary>Details</summary>");
    expect(html).not.toContain("<details open");
    expect(html).toContain("Google Analytics measures page views, scrolling");
    expect(html).toContain("chat errors masked");
    expect(html).toContain("console recording is disabled");
    // True only as long as chat-privacy.test.ts holds.
    expect(html).toContain("the facts used in a calculation go to Axiom’s engine on Modal; if a calculation takes too long, an error there can name the program. Our own code on this website writes nothing about your question or the answer to the server log.");
    // layout.tsx sends link.href with the outbound_click event.
    expect(html).toContain("When you click a link to another website, Google Analytics gets the link’s full address, also if the assistant wrote the link.");
    expect(html).toContain("If you open a link that already contains a question, its address can appear in our hosting company’s logs.");
    expect(html).toContain(PIN_AS_OF_LINE);
  });
});
