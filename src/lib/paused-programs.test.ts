/**
 * What a paused program must do everywhere a visitor or the model meets it.
 * One test names the States, so that none comes back by accident; every other
 * expectation reads the list, and once a State's line is gone the tests of the
 * tools cover it again.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { answers } from "../../scripts/snap-scenarios";
import * as annualUpdates from "./annual-updates";
import * as catalog from "./catalog";
import * as overlay from "./catalog-overlay";
import * as citations from "./citations";
import * as copy from "./copy";
import * as coverage from "./coverage";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import * as model from "./model";
import * as modelLabel from "./model-label";
import * as pausedPrograms from "./paused-programs";
import { isPaused, isSnapSlug, PAUSED_PROGRAMS, pausedNotice, pausedReply, pausedSnapOf, pausedStatesIn } from "./paused-programs";
import * as pinStamp from "./pin-stamp";
import { detectProgramSlugs, prefetchSection } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import * as requestBuilder from "./request-builder";
import { STATE_QUESTION } from "./snap-household";
import { STARTERS } from "./starters";
import { createTools } from "./tools";
import * as withheldResults from "./withheld-results";

// No engine: a paused program must not reach it, and the others only have to.
vi.mock("./engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./engine")>()),
  runCompiled: vi.fn((await import("../../scripts/mock-engine")).mockRun()),
}));

const programs = catalog.getCatalog().programs;
const paused = Object.keys(PAUSED_PROGRAMS);
const snap = paused.filter(isSnapSlug);
const cash = paused.filter(pausedPrograms.isCashSlug);
const available = programs.filter((p) => !isPaused(p.slug));
const onProvenance = vi.fn();
const tools = createTools(onProvenance);

/** A tool's result as the model reads it, without the timing. */
async function call(tool: { execute?: unknown }, args: object): Promise<Record<string, unknown>> {
  const result = await (tool.execute as (args: object, options: object) => Promise<Record<string, unknown>>)(args, {});
  const { _ms, ...rest } = result;
  expect(typeof _ms).toBe("number");
  return rest;
}

beforeEach(() => {
  vi.mocked(runCompiled).mockClear();
  onProvenance.mockClear();
});

describe("the list of paused programs", () => {
  it("is SNAP in these eight States, and cash assistance in these seventeen", () => {
    expect([...snap].sort()).toEqual([
      "us-al-snap", "us-az-snap", "us-fl-snap", "us-ga-snap", "us-ma-snap", "us-nc-snap", "us-sc-snap", "us-tn-snap",
    ]);
    expect([...cash].sort()).toEqual([
      "us-ak-tanf", "us-al-tanf", "us-ar-tanf", "us-az-tanf", "us-ca-tanf", "us-co-tanf", "us-ct-tanf", "us-de-tanf", "us-fl-tca",
      "us-ga-tanf", "us-in-tanf", "us-ks-tanf", "us-md-tca", "us-me-tanf", "us-ny-tanf", "us-tx-tanf", "us-ut-tanf",
    ]);
  });

  it("holds every cash assistance program of the catalog, a new one too", () => {
    // Once a State comes back, except it here.
    const summary = coverage.summarizeCoverage(programs).groups.find((group) => group.key === "cash")!;
    expect(cash).toHaveLength(summary.count);
    for (const program of programs.filter((p) => /tanf|tca|cash/i.test(`${p.program_id} ${p.display_name}`))) expect(cash).toContain(program.slug);
  });

  it("names SNAP and cash assistance programs of the catalog by their State", () => {
    for (const slug of snap) {
      expect(catalog.getProgram(slug), slug).toMatchObject({ program_id: "snap", display_name: `${PAUSED_PROGRAMS[slug].state} SNAP` });
    }
    for (const slug of cash) {
      expect(catalog.getProgram(slug), slug).toMatchObject({ program_id: expect.stringMatching(/^(tanf|tca)$/), display_name: expect.stringMatching(new RegExp(`^${PAUSED_PROGRAMS[slug].state} (TANF|TCA)`)) });
    }
  });

  it("gives SNAP and cash assistance a plain reply with no figure", () => {
    for (const slug of [...snap, ...cash]) {
      const { state, gap } = PAUSED_PROGRAMS[slug];
      const office = slug === "us-ca-tanf" ? "Your county's CalWORKs office" : "Your State's cash assistance office";
      const reason = isSnapSlug(slug)
        ? `Axiom can't calculate SNAP for ${state} yet: its ${state} rules ${gap}, so an amount could be wrong. Your State's SNAP office can tell you whether you qualify and for how much.`
        : `Axiom can't calculate cash assistance for ${state} yet: its rules for it aren't complete, so an amount could be wrong. ${office} can tell you whether you qualify and for how much.`;
      expect(pausedReply(slug)).toBe(`${reason} I can still explain the law, or estimate other programs.`);
      expect(pausedNotice(slug)).toBe(`${reason} The chatbot can still explain the law, or estimate other programs.`);
      for (const text of [pausedReply(slug), pausedNotice(slug)]) {
        expect(text).not.toMatch(/[$\d_`]|\bus-|encod|engine|input|slug|spec\b|release|artifact|issue|github|rulespec|review/i);
      }
    }
  });

  it("gives the Illinois deferral limit and refers the homeowner to the collector", async () => {
    const program = "us-il-scretd";
    const reason = "Axiom can't calculate yet how much property tax you can defer in Illinois: that also depends on the money in a State fund. The law allows up to $7,500 a year. Your county collector can tell you how much you can defer.";
    expect(paused.filter((slug) => !snap.includes(slug) && !cash.includes(slug))).toEqual([program]);
    expect(pausedStatesIn("Illinois SNAP")).toEqual([]);
    expect(detectProgramSlugs(catalog.getProgram(program)!.display_name)).toEqual([]);
    expect(pausedNotice(program)).toContain(reason);
    const facts = { household_income: 45000, taxpayer_will_be_65_or_older_by_june_1_of_tax_deferral_year: true,
      taxpayer_equity_interest_in_property: 200000, real_estate_taxes_or_special_assessment_installments_payable_during_year: 4000 };
    for (const result of [await call(tools.compute, { program, facts }), await call(tools.lookup_value, { program, facts, output: "qualified_taxpayer" })]) {
      expect(result.error).toContain(reason);
      expect(result).not.toHaveProperty("outputs");
      expect(result).not.toHaveProperty("value");
    }
  });

  it("brings a State back when its line is deleted", async () => {
    for (const slug of paused) {
      const line = PAUSED_PROGRAMS[slug];
      delete PAUSED_PROGRAMS[slug];
      try {
        expect(await call(tools.describe_program, { program: slug })).toEqual(describeProgramPayload(catalog.getProgram(slug)!));
        const question = line.reason ? catalog.getProgram(slug)!.display_name : `How much ${isSnapSlug(slug) ? "SNAP" : "cash assistance"} would I get in ${line.state}?`;
        expect(detectProgramSlugs(question)).toEqual([slug]);
      } finally {
        PAUSED_PROGRAMS[slug] = line;
      }
    }
  });
});

describe("the tools", () => {
  it("refuse each paused program in describe, compute and lookup, before the engine", async () => {
    for (const slug of paused) {
      const household = { program: slug, period: "2026-09", facts: { household_size: 3 }, members: [{}, {}, {}] };
      const results = [
        await call(tools.describe_program, { program: slug }),
        await call(tools.describe_program, { program: slug, inputs_search: "income" }),
        await call(tools.compute, { program: slug }),
        await call(tools.compute, { ...household, extra_outputs: ["snap_maximum_allotment"] }),
        await call(tools.lookup_value, { program: slug, output: "snap_maximum_allotment" }),
        await call(tools.lookup_value, { ...household, output: "snap_eligible" }),
        await call(tools.lookup_value, { program: slug, output: catalog.getProgram(slug)!.primary_output }),
      ];
      for (const result of results) {
        expect(result).toEqual({ error: pausedReply(slug), kind: "program_paused", program: slug, hint: expect.any(String) });
        expect(JSON.stringify(result).replace(PAUSED_PROGRAMS[slug].reason ?? "", "")).not.toMatch(/[$\d]/);
      }
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(onProvenance).not.toHaveBeenCalled();
  });

  it("serve every other program as before", async () => {
    for (const program of available) {
      expect(await call(tools.describe_program, { program: program.slug }), program.slug).toEqual(describeProgramPayload(program));
      vi.mocked(runCompiled).mockClear();
      const computed = await call(tools.compute, { program: program.slug, ...answers(program.slug) });
      expect(computed, program.slug).toMatchObject({ program: program.slug, primary_output: program.primary_output });
      const looked = await call(tools.lookup_value, { program: program.slug, output: program.primary_output, ...answers(program.slug) });
      expect(looked, program.slug).toMatchObject({ program: program.slug, name: program.primary_output });
      const ran = vi.mocked(runCompiled).mock.calls.map(([slug]) => slug);
      expect(ran.length, program.slug).toBeGreaterThanOrEqual(2);
      expect(new Set(ran)).toEqual(new Set([program.slug]));
    }
  });

  it("still list a paused program and find its rules, for questions about the law", async () => {
    for (const slug of paused) {
      const { jurisdiction } = catalog.getProgram(slug)!;
      const search = isSnapSlug(slug) ? "snap resource eligible" : catalog.getProgram(slug)!.outputs.find((o) => o.id && !pausedSnapOf(catalog.getProgram(slug)!, o))!.name.replaceAll("_", " ");
      const listed = await call(tools.list_programs, { jurisdiction, search });
      expect(listed.programs).toContainEqual(expect.objectContaining({ slug, paused: true }));
      expect(listed.search_matches).toContainEqual(expect.objectContaining({ program: slug, legal_id: expect.any(String) }));
    }
    const all = (await call(tools.list_programs, {})).programs as Array<{ slug: string; paused?: true }>;
    expect(all.filter((p) => p.paused).map((p) => p.slug).sort()).toEqual([...paused].sort());
  });
});

describe("another program or another State's program", () => {
  const lookup = (args: object) => call(tools.lookup_value, args);

  it("gives no Florida food stamp value under the cash program", async () => {
    const tca = catalog.getProgram("us-fl-tca")!;
    const foodStamps = tca.outputs.filter((o) => pausedSnapOf(tca, o));
    // Manual 2600 pages 8 to 10 are the food stamp income tests, net income
    // and monthly benefit, most of them under names that don't say so.
    for (const page of ["page-8", "page-9-net-income-test", "page-10"]) {
      const onPage = tca.outputs.filter((o) => o.id?.split("#")[0].endsWith(`2600-calculation-of-benefits/${page}`));
      expect(onPage.length).toBeGreaterThan(8);
      for (const output of onPage) expect(foodStamps).toContain(output);
    }
    const refusal = { kind: "program_paused", program: "us-fl-snap", error: pausedReply("us-fl-snap") };
    for (const { name, id } of foodStamps) {
      for (const output of [name, id!]) expect(await lookup({ program: "us-fl-tca", output }), output).toMatchObject(refusal);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    expect(onProvenance).not.toHaveBeenCalled();

    const amount = "recurring_monthly_benefit_for_eligible_assistance_group";
    const line = PAUSED_PROGRAMS["us-fl-tca"];
    delete PAUSED_PROGRAMS["us-fl-tca"];
    try {
      // The same once the cash program is back.
      for (const { name } of foodStamps.slice(0, 3)) expect(await lookup({ program: "us-fl-tca", output: name }), name).toMatchObject(refusal);
      const computed = await call(tools.compute, { program: "us-fl-tca", extra_outputs: [amount, "tca_cash_benefit_to_issue"] });
      expect(computed).toMatchObject({ primary_output: "fl_tca", extra_outputs_errors: [{ name: amount, ...refusal }] });
      expect(JSON.stringify(vi.mocked(runCompiled).mock.calls)).not.toContain(amount);
    } finally {
      PAUSED_PROGRAMS["us-fl-tca"] = line;
    }

    for (const search of ["monthly benefit eligible assistance group", "food stamps income test", "net income test passed"]) {
      const { search_matches } = await call(tools.list_programs, { jurisdiction: "us-fl", search }) as { search_matches: Array<{ program: string; name: string }> };
      // Unfiltered, the search does find them.
      expect(catalog.searchOutputs(search, { jurisdiction: "us-fl" }).some((m) => m.program === "us-fl-tca" && foodStamps.includes(m.output)), search).toBe(true);
      for (const match of search_matches) {
        if (match.program === "us-fl-tca") expect(foodStamps.map((o) => o.name)).not.toContain(match.name);
      }
    }
  });

  it("keeps every cash and tax value, published or not", () => {
    for (const program of programs.filter((p) => p.program_id !== "snap")) {
      const hidden = program.outputs.filter((o) => pausedSnapOf(program, o));
      if (program.slug !== "us-fl-tca") expect(hidden, program.slug).toEqual([]);
      for (const output of hidden) {
        expect(output.certified, output.name).toBe(false);
        expect(output.name, output.name).not.toMatch(/^(fl_)?(tca|tanf|oss)_/);
      }
    }
  });

  it("calculates no other State's SNAP for a visitor who names a paused State before asking where they live", async () => {
    for (const slug of snap) {
      const asked = createTools(onProvenance, [{ role: "user", text: `I live in ${PAUSED_PROGRAMS[slug].state}. No savings, nobody is disabled. SNAP?` }]);
      for (const program of ["us-ca-snap", "us-co-snap", "us-ny-snap"]) {
        const args = { ...answers(program), program };
        for (const result of [
          await call(asked.compute, args),
          await call(asked.lookup_value, { ...args, output: "snap_benefit" }),
          await call(asked.lookup_value, { ...args, output: "snap_maximum_allotment" }),
        ]) expect(result, `${program} from ${slug}`).toMatchObject({ kind: "household_facts_missing", error: STATE_QUESTION });
      }
    }
    expect(runCompiled).not.toHaveBeenCalled();
  });
});

describe("the name of a paused State", () => {
  it("is read in full, as whole words, and nothing else is", () => {
    const only = (text: string, slug: string) => expect(pausedStatesIn(text), text).toEqual([slug]);
    for (const slug of snap) {
      only(`How much SNAP in ${PAUSED_PROGRAMS[slug].state}?`, slug);
      only(`how much snap in ${PAUSED_PROGRAMS[slug].state.toLowerCase()}`, slug);
    }
    // Where only the cash assistance is paused, the name says nothing about SNAP.
    for (const text of ["How much SNAP in California?", "SNAP and cash assistance in New York", "My ma gets SNAP in New York", "Al and I live in LA", "What does SNAP pay in Colorado?", "Atlanta, GA", "the Georgian language"]) {
      expect(pausedStatesIn(text), text).toEqual([]);
    }
  });
});

describe("what the model is told", () => {
  it("the pre-fetch leaves a paused program out, and only that one", () => {
    for (const slug of cash) {
      const { state } = PAUSED_PROGRAMS[slug];
      expect(detectProgramSlugs(`How much cash assistance would I get in ${state}?`), state).toEqual([]);
      const food = slug.replace(/-\w+$/, "-snap");
      expect(detectProgramSlugs(`How much SNAP would I get in ${state}?`), state).toEqual(available.some((p) => p.slug === food) ? [food] : []);
    }
    for (const slug of snap) {
      const { state } = PAUSED_PROGRAMS[slug];
      for (const question of [`How much SNAP would I get in ${state}?`, `I live in ${state}. Just estimate my food stamps.`]) {
        expect(prefetchSection(question), question).toBeNull();
      }
      // No other State's SNAP program either: the household may live here.
      for (const question of [
        `Would I get more SNAP in ${state} or in California?`,
        `I moved from New York to ${state}. How much SNAP would I get here?`,
      ]) expect(detectProgramSlugs(question), question).toEqual([]);
      const others = available.filter((p) => p.jurisdiction === catalog.getProgram(slug)!.jurisdiction).map((p) => p.slug);
      expect(detectProgramSlugs(`How much cash assistance and SNAP would I get in ${state}?`)).toEqual(others);
    }
  });

  it("the system prompt gives each paused program its reply and covers the rest", () => {
    const prompt = buildSystemPrompt();
    const digest = prompt.slice(prompt.indexOf("ENCODED COVERAGE"), prompt.indexOf("Tool sequence")).split("\n\nPAUSED")[0];
    expect(digest).toContain(`(${available.length} programs):`);
    for (const program of available) expect(digest).toContain(`\n- ${program.slug} — `);
    for (const slug of paused) {
      expect(digest).not.toContain(slug);
      expect(prompt).toContain(`: "${pausedReply(slug)}"\n`);
    }
    // Arizona's amounts used to be offered with a condition attached.
    expect(prompt).not.toContain("if eligible, $X");
  });

  it("no start question asks about a paused program or a withheld credit", () => {
    for (const starter of STARTERS.filter((s) => s.includes("SNAP"))) {
      for (const slug of snap) expect(starter).not.toContain(PAUSED_PROGRAMS[slug].state);
    }
    for (const text of [...STARTERS, copy.INPUT_PLACEHOLDER]) expect(text).not.toMatch(/tanf|cash a|welfare|credit|eitc/i);
  });
});

describe("the pages", () => {
  // The real page modules, with their @/ imports resolved here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function loadPage(file: string, modules: Record<string, unknown> = {}): any {
    const filename = path.resolve(__dirname, "../app", file);
    const exports: Record<string, unknown> = {};
    const known: Record<string, unknown> = {
      "react/jsx-runtime": jsxRuntime,
      "next/link": { default: ({ href, children }: { href: string; children: React.ReactNode }) => jsxRuntime.jsx("a", { href, children }) },
      "next/navigation": { notFound: () => { throw new Error("not found"); } },
      "@/lib/annual-updates": annualUpdates, "@/lib/catalog": catalog, "@/lib/catalog-overlay": overlay,
      "@/lib/citations": citations, "@/lib/copy": copy, "@/lib/coverage": coverage, "@/lib/model": model,
      "@/lib/model-label": modelLabel, "@/lib/paused-programs": pausedPrograms, "@/lib/pin-stamp": pinStamp,
      "@/lib/request-builder": requestBuilder, "@/lib/withheld-results": withheldResults,
      ...modules,
    };
    runInNewContext(ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, {
      exports,
      require(name: string) {
        if (!(name in known)) throw new Error(`Unmocked dependency: ${name}`);
        return known[name];
      },
    });
    return exports.default;
  }
  const html = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  /** The limitations a page shows for a program that isn't paused. */
  const limitations = (program: catalog.CatalogProgram) => [
    ...withheldResults.withheldReplies(program.slug),
    ...overlay.programDisclosures(program),
    ...annualUpdates.annualUpdateNoticesAt(program, annualUpdates.periodStartDate(requestBuilder.defaultPeriodFor(program))),
  ];

  it("the front page counts what the list leaves", () => {
    const Page = loadPage("page.tsx", { "@/components/FinBotPage": { FinBotPage: () => null } });
    const props = Page().props as { coverage: coverage.CoverageSummary; programCoverage: coverage.ProgramCoverageStatuses };
    const states = programs.filter((p) => p.program_id === "snap").length - snap.length;
    expect(props.coverage.total).toBe(programs.length - paused.length);
    expect(props.coverage.groups.find((g) => g.key === "snap")).toMatchObject({ count: states, phrase: `SNAP in ${states} states` });
    expect(coverage.coverageSentence(props.coverage)).toBe("SNAP in 3 states, federal income tax, 2 state income taxes, and 2 other programs");
    expect(Object.keys(props.programCoverage).sort()).toEqual(available.map((p) => p.slug).sort());
  });

  it("the program list shows the reason in place of a paused program's limitations", () => {
    const page = renderToStaticMarkup(loadPage("programs/page.tsx")());
    expect(page).toContain(`${programs.length} programs${paused.length ? ` (${paused.length} paused)` : ""} · `);
    const cards = page.split('class="card"').slice(1);
    expect(cards).toHaveLength(programs.length);
    for (const program of programs.map(withheldResults.shownProgram)) {
      const card = cards.find((c) => c.includes(`>${program.slug} · `))!;
      expect(card, program.slug).toBeDefined();
      const status = html(coverage.programCoverageStatus(program));
      if (isPaused(program.slug)) {
        expect(card).toContain(html(pausedNotice(program.slug)));
        expect(card).not.toContain(status);
        for (const note of limitations(program)) expect(card).not.toContain(html(note));
      } else {
        expect(card).toContain(status);
        expect(card).not.toContain("Paused");
        for (const note of limitations(program)) expect(card).toContain(html(note));
      }
    }
    expect(page).not.toContain("every household shows as eligible");
  });

  it("a program's own page shows the reason, and keeps its rules", async () => {
    const ProgramPage = loadPage("programs/[slug]/page.tsx");
    const render = async (slug: string) => renderToStaticMarkup(await ProgramPage({ params: Promise.resolve({ slug }) }));
    for (const slug of paused) {
      const program = catalog.getProgram(slug)!;
      const page = await render(slug);
      expect(page).toContain(html(pausedNotice(slug)));
      for (const note of limitations(program)) expect(page).not.toContain(html(note));
      expect(page).not.toContain("readable via lookup_value");
      for (const output of program.certified_outputs) expect(page).toContain(`>${output}</span>`);
    }
    const tax = await render("us-fiit");
    for (const note of limitations(withheldResults.shownProgram(catalog.getProgram("us-fiit")!))) expect(tax).toContain(html(note));
    for (const output of Object.values(withheldResults.WITHHELD_RESULTS["us-fiit"].reasons).flatMap((reason) => reason.outputs)) expect(tax).not.toContain(`>${output}</span>`);
    expect(tax).toContain(">regular_tax_before_credits</span>");
    const california = await render("us-ca-snap");
    expect(california).not.toContain("Paused");
    for (const note of limitations(catalog.getProgram("us-ca-snap")!)) expect(california).toContain(html(note));
  });
});
