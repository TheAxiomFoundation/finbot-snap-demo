/** The federal credits and the alternative minimum tax, which the chatbot doesn't
 *  give: what the list holds, what the tools, the pages and the prompt show
 *  without them, and what the app writes itself. */
import type { CoreMessage } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { compiledRules, hostedOnly } from "../../scripts/missing-numbers";
import { engineAvailable } from "../../scripts/snap-scenarios";
import { withheldBy } from "../../scripts/withheld-results";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import { answerStream, pausedComparison, withoutPausedResults } from "./paused-answer";
import { pausedReply } from "./paused-programs";
import { detectProgramSlugs, prefetchSection } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import { computeProgram, type Facts, type MemberSpec, type ShapedResult } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { createTools, type ProvenanceAnnotation } from "./tools";
import {
  CREDITS_ANSWER, CREDITS_REPLY, creditsLine, MINIMUM_TAX_REPLY, REASONS, shownProgram, WITHHELD_RESULTS, withheldFor, withoutWithheld,
} from "./withheld-results";

// Counts the calls that reach the engine.
vi.mock("./engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine")>();
  return { ...actual, runCompiled: vi.fn(actual.runCompiled) };
});

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const [slug, headline] = ["us-fiit", "regular_tax_before_credits"];
const fiit = getProgram(slug)!;
const { reasons, inputs, headline_inputs } = WITHHELD_RESULTS[slug];
const withheld = Object.values(reasons).flatMap(({ outputs }) => outputs);
const LINE =
  "This is the tax at the ordinary rates, before credits. The tax at the lower rates on long-term capital gains and qualified dividends isn't in it, and neither is the alternative minimum tax. If your income includes such gains or dividends, your tax can be different. Credits for children and for people with lower wages can reduce it or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.";
const fieldsOf = (value: unknown) => value as Record<string, unknown>;
const plain = (text: string | null) => text?.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") ?? null;
/** The withheld results that a text names. */
const named = (value: unknown) => {
  const text = JSON.stringify(value);
  return withheld.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
};

type Result = Partial<ShapedResult> & { kind?: string; error?: string; value?: unknown; extra_outputs_errors?: Array<{ name: string; kind?: string; error?: string }> };
const sent: ProvenanceAnnotation[] = [];
const tools = createTools((event) => sent.push(event));
const call = async (tool: { execute?: unknown }, args: object) => (tool.execute as (args: object, options: object) => Promise<Result>)(args, { toolCallId: "t", messages: [] });
const compute = (facts: Facts, members?: MemberSpec[], extra_outputs?: string[]) => call(tools.compute, { program: slug, period: "2026", facts, members, extra_outputs });
const look = (output: string, facts: Facts = {}) => call(tools.lookup_value, { program: slug, period: "2026", output, facts });
const values = (result: Result) => (result.outputs ?? []).map((o) => [o.name, o.value]);

const SINGLE = { filing_status: 0, taxable_income: 43900, adjusted_gross_income: 60000, employee_compensation_includible_in_gross_income: 60000 };
const MOTHER = {
  filing_status: 3, taxable_income: 35850, adjusted_gross_income: 60000, employee_compensation_includible_in_gross_income: 60000,
  taxpayer_includes_required_social_security_number_on_return: true, taxpayer_or_spouse_ssn_included_on_return: true, taxpayer_or_spouse_ssn_is_valid_for_subsection_h: true,
};
const child = (age: number, more: Facts = {}): MemberSpec => ({
  facts: {
    age, individual_age_at_close_of_calendar_year: age, individual_is_child_of_taxpayer_or_descendant_of_such_child: true, individual_is_younger_than_taxpayer: true,
    individual_principal_place_of_abode_with_taxpayer_fraction: 1, qualifying_child_principal_place_of_abode_is_in_united_states: true, ctc_child_deduction_allowed: true,
    ctc_child_satisfies_dependency_rules: true, ctc_child_satisfies_subsection_c: true, qualifying_child_ssn_included_on_return: true, qualifying_child_ssn_is_valid_for_subsection_h: true, ...more,
  },
});

describe("the list", () => {
  it("names results and inputs that the program has, and not its headline", () => {
    expect(Object.keys(WITHHELD_RESULTS)).toEqual([slug]);
    expect(fiit.outputs.map((o) => o.name)).toEqual(expect.arrayContaining(withheld));
    expect(Object.values(fiit.inputs).flat().map((slot) => slot.name)).toEqual(expect.arrayContaining([...inputs, ...headline_inputs]));
    expect(Object.keys(reasons)).toEqual(Object.keys(REASONS));
    expect(reasons.credits.outputs).toEqual(expect.arrayContaining(["eitc", "ctc_after_advance_payments", "income_tax_before_refundable_credits"]));
    expect(reasons.minimum_tax.outputs).toEqual(expect.arrayContaining(["alternative_minimum_tax", "income_tax_before_credits"]));
    expect(new Set(withheld).size).toBe(withheld.length);
    expect(withheld).not.toContain(headline);
    expect(inputs.filter((name) => headline_inputs.includes(name))).toEqual([]);
    expect(fiit.primary_output).toBe(headline);
  });

  // Fails when a release adds a result that rests on one of these: `bun run withheld-results` rewrites the list.
  it.skipIf(!hasEngine || hostedOnly([slug]))("holds exactly what rests on them in the compiled rules", () => {
    expect(compiledRules(slug).length).toBeGreaterThan(100);
    expect(WITHHELD_RESULTS[slug]).toEqual(withheldBy(slug, WITHHELD_RESULTS[slug]));
  });

  it("leaves every other program as it is", () => {
    for (const program of getCatalog().programs.filter((p) => p.slug !== slug)) {
      const result = { outputs: [], applied: { notes: [] } } as unknown as ShapedResult;
      expect(shownProgram(program), program.slug).toBe(program);
      expect(withoutWithheld(program, result), program.slug).toBe(result);
      expect(creditsLine([{ toolName: "compute", args: { program: program.slug }, result }]), program.slug).toBeNull();
    }
  });
});

describe("the tools", () => {
  it("refuse every one of these results, by name and by id, before the engine", async () => {
    vi.mocked(runCompiled).mockClear();
    for (const { name, id } of fiit.outputs.filter((o) => withheld.includes(o.name))) {
      const reason = withheldFor(slug, name)!;
      for (const output of [name, id!]) expect(await look(output), output).toMatchObject({ kind: "result_withheld", program: slug, reason, error: REASONS[reason].reply });
    }
    expect(await look("eitc")).toMatchObject({ error: CREDITS_REPLY });
    expect(await look("alternative_minimum_tax")).toMatchObject({ error: MINIMUM_TAX_REPLY });
    expect(runCompiled).not.toHaveBeenCalled();
    // The counter counts: any other result does reach the engine, whether or not one is there.
    await look(headline, SINGLE).catch(() => null);
    expect(runCompiled).toHaveBeenCalledTimes(1);
  });

  it("describe the program, list it and find its rules without them", async () => {
    const described = describeProgramPayload(fiit);
    expect(described).toMatchObject({ not_available: [CREDITS_REPLY, MINIMUM_TAX_REPLY] });
    expect(named(described)).toEqual([]);
    for (const name of inputs) expect(JSON.stringify(described)).not.toMatch(new RegExp(`\\b${name}\\b`));
    const listed = (await call(tools.list_programs, { search: "earned income credit maximum" })) as { programs: Array<{ slug: string }>; search_matches: Array<{ program: string; name: string; not_available?: true }> };
    expect(named(listed.programs.find((p) => p.slug === slug))).toEqual([]);
    const matches = listed.search_matches.filter((m) => m.program === slug);
    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) expect(match.not_available === true, match.name).toBe(withheld.includes(match.name));
  });

  it("name none of them in the prompt or before a question", () => {
    const prompt = buildSystemPrompt();
    for (const { reply } of Object.values(REASONS)) expect(prompt).toContain(reply);
    // Only what the assistant looks up once, to be refused.
    expect(named(prompt).sort()).toEqual(["alternative_minimum_tax", "ctc_after_advance_payments", "eitc"]);
    expect(named(prefetchSection("What's my federal income tax on $60,000?"))).toEqual([]);
    expect(detectProgramSlugs("What's my federal income tax on $60,000?")).toEqual([slug]);
    for (const question of ["What's my EITC?", "How much child tax credit do I get?"]) expect(detectProgramSlugs(question), question).toEqual([]);
  });
});

describe.skipIf(!hasEngine)("a federal tax, on the compiled rules", () => {
  it("a single person: the tax before credits, and no other tax figure", async () => {
    const result = await compute(SINGLE);
    expect(values(result)).toEqual([[headline, 5020]]);
    expect(result.outputs![0].label).toBe("Federal income tax before credits");
    expect(plain(creditsLine([{ toolName: "compute", args: { program: slug }, result }]))).toBe(LINE);
  });

  it.each<[string, Facts, MemberSpec[]]>([
    ["a mother with a child of 8", MOTHER, [child(8)]],
    ["the credit put in as a fact", { ...MOTHER, non_refundable_ctc: 2200 }, [child(8)]],
    ["a child of 17", MOTHER, [child(17)]],
    ["a foster child", MOTHER, [child(8, { individual_is_child_of_taxpayer_or_descendant_of_such_child: false })]],
    ["a separated mother", { ...MOTHER, filing_status: 2, satisfies_eitc_separated_spouse_rules: true }, [child(8)]],
    ["low wages, no child", { taxable_income: 0, adjusted_gross_income: 12000, employee_compensation_includible_in_gross_income: 12000, childless_taxpayer_or_spouse_age_eligible_for_eitc: true }, []],
  ])("%s: the same tax before credits as the calculation has, and no credit", async (_, facts, members) => {
    sent.length = 0;
    const result = await compute(facts, members);
    const calculated = await computeProgram({ program: fiit, period: "2026", facts, members });
    expect(values(result)).toEqual([[headline, calculated.outputs.find((o) => o.name === headline)!.value]]);
    // The facts that the call named stay as they were sent.
    const { facts_applied, ...applied } = result.applied!;
    expect(facts_applied).toBeDefined();
    expect(named({ ...result, applied })).toEqual([]);
    expect(named(sent)).toEqual([]);
    expect(applied.notes.filter((note) => note.startsWith("WARNING"))).toEqual([]);
    expect(plain(creditsLine([{ toolName: "compute", args: { program: slug }, result }]))).toBe(LINE);
  });

  it("asks for the income that a $0 misses, and says nothing on credits there", async () => {
    const result = await compute({ adjusted_gross_income: 60000 });
    expect(values(result)).toEqual([[headline, 0]]);
    expect(result.applied!.notes.find((note) => note.startsWith("WARNING"))).toContain("taxable_income");
    expect(creditsLine([{ toolName: "compute", args: { program: slug }, result }])).toBeNull();
  });

  it("says that the tax on long-term gains isn't in it, whether the gains, the taxable income or both were stated", async () => {
    const line = (result: Result, answer?: string) => plain(creditsLine([{ toolName: "compute", args: { program: slug }, result }], answer));
    const tax = async (facts: Facts) => {
      const result = await compute({ filing_status: 0, ...facts });
      expect(line(result, "**$0**"), Object.keys(facts).join()).toBe(LINE);
      return Number(result.outputs![0].value);
    };
    const gains: Facts[] = [{ long_term_capital_gains: 10000 }, { qualified_dividend_income: 10000 }, { long_term_capital_gains: 10000, capital_gains_28_percent_rate_gain: 10000 }, { capital_gains_28_percent_rate_gain: 10000 }, { unrecaptured_section_1250_gain: 10000 }];
    const plainly = await tax({ taxable_income: 30000 });
    for (const each of gains) {
      expect(await tax(each)).toBe(0);
      expect(await tax({ taxable_income: 40000, ...each })).toBeGreaterThan(0);
    }
    // The gains themselves add nothing to it, and a taxable income that holds them is taxed whole.
    expect(await tax({ taxable_income: 40000, long_term_capital_gains: 10000 })).toBe(plainly);
    expect(await tax({ taxable_income: 40000 })).toBeGreaterThan(plainly);
    // Collectibles are in it, at the rates of other income.
    expect(await tax({ taxable_income: 40000, long_term_capital_gains: 10000, capital_gains_28_percent_rate_gain: 10000 })).toBeGreaterThan(plainly);
  });

  it("says nothing on a $0 that misses the taxable income unless the answer names it, or under a bracket", async () => {
    const line = (result: Result, toolName = "compute", answer?: string) => plain(creditsLine([{ toolName, args: { program: slug }, result }], answer));
    for (const facts of [{ pension_or_annuity_amount: 60000 }, { long_term_capital_gains: 100000 }, { filing_status: 0 }] as Facts[]) {
      const result = await compute(facts);
      for (const answer of [undefined, "What's your taxable income?", "On $60,000 I need your taxable income.", "The first $0.50", "Nothing can be calculated until I know your taxable income.", "No, your tax depends on your taxable income."]) expect(line(result, "compute", answer), answer).toBeNull();
      for (const answer of ["**$0**", "$0.00", "0 dollars", "Your tax is zero.", "You'd owe no federal income tax.", "You owe nothing.", "Nothing is owed.", "You'd pay nothing.", "You wouldn't owe any.", "You won\u2019t owe tax on that."]) expect(line(result, "compute", answer), answer).toBe(LINE);
    }
    for (const facts of [{}, SINGLE]) expect(line(await look("income_tax_bracket_1_threshold", facts), "lookup_value", "$0")).toBeNull();
    expect(line(await look(headline, SINGLE), "lookup_value")).toBe(LINE);
    expect(line(await compute({ filing_status: 0, taxable_income: 0 }))).toBe(LINE);
  });

  it("no alternative minimum tax, also when every question behind it is answered", async () => {
    const answered = Object.fromEntries(Object.values(fiit.inputs).flat().filter((slot) => /^section_5/.test(slot.name) && slot.dtype === "bool").map((slot) => [slot.name, true]));
    expect(Object.keys(answered).length).toBeGreaterThan(10);
    const all = { ...SINGLE, no_other_section_56_adjustment: true, no_other_section_59_special_rule_affects_completed_individual_amt: true, ...answered };
    expect((await computeProgram({ program: fiit, period: "2026", facts: all, outputsOverride: ["section_55_verified_domain_is_satisfied"] })).outputs[0].value).toBe("holds");
    for (const facts of [SINGLE, all]) {
      const result = await compute(facts, undefined, ["eitc", "alternative_minimum_tax", "income_tax_bracket_1_threshold"]);
      expect(values(result).filter(([name]) => name !== "income_tax_bracket_1_threshold")).toEqual([[headline, 5020]]);
      expect(result.extra_outputs_errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "eitc", kind: "result_withheld", error: CREDITS_REPLY }),
        expect.objectContaining({ name: "alternative_minimum_tax", kind: "result_withheld", error: MINIMUM_TAX_REPLY }),
      ]));
      const { facts_applied, ...applied } = result.applied!;
      expect(facts_applied).toBeDefined();
      const { extra_outputs_errors, ...rest } = result;
      expect(extra_outputs_errors).toHaveLength(2);
      expect(named({ ...rest, applied })).toEqual([]);
    }
    expect(await look(headline, SINGLE)).toMatchObject({ value: 5020 });
  });
});

describe("the answer", () => {
  const END = [{ type: "step-finish", finishReason: "stop" }, { type: "finish", finishReason: "stop" }];
  const text = (textDelta: string) => ({ type: "text-delta", textDelta });
  const result = (program: string, value: object, toolName = "compute") => [{ type: "tool-result", toolCallId: "x", toolName, args: { program }, result: value }, { type: "step-finish", finishReason: "tool-calls" }];
  const STATED = { applied: { notes: [], facts_applied: { taxable_income: 43900 } } };
  const tax = result(slug, { outputs: [{ name: headline, value: 5020 }], ...STATED });
  const refused = result(slug, { error: CREDITS_REPLY, kind: "result_withheld", reason: "credits", program: slug }, "lookup_value");
  const chat = (...texts: string[]): ChatTurn[] => texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }));
  async function shown(parts: object[], ...texts: string[]): Promise<string> {
    const stream = answerStream(chat(...texts))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const reader = convertArrayToReadableStream(parts).pipeThrough(stream).getReader();
    let whole = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return whole;
      if (value.type === "text-delta") whole += value.textDelta;
    }
  }

  const LINKED = creditsLine([{ toolName: "compute", args: { program: slug }, result: { outputs: [{ name: headline, value: 5020 }], ...STATED } }])!;
  const [snap, SNAP_LINE] = [result("us-ny-snap", { taken_as_given: { result: "$298", facts: "A" } }), "This takes as given: A. If one of these is wrong, tell me."];
  const payroll = result("us-oasdi-wage-tax", { outputs: [{ name: "oasdi_wage_tax", value: 3720 }] });

  it("ends with the line under every federal tax, once", async () => {
    const answer = `**$5,020**\n\n${LINKED}`;
    expect(await shown([...tax, text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    expect(await shown([...tax, ...tax, text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    expect(await shown([...result(slug, { name: headline, value: 5020, ...STATED }, "lookup_value"), text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    // The line says it already, so the reply for the credits doesn't come too.
    expect(await shown([...tax, ...refused, text("**$5,020**"), ...END], "My tax and my child tax credit?")).toBe(answer);
    // The model wrote it itself, with or without the links, also in a chat on SNAP.
    for (const own of [LINKED, LINE, LINE.replaceAll("'", "\u2019")]) {
      expect(await shown([...tax, text(`**$5,020**\n\n${own}`), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${own}`);
      expect(await shown([...snap, ...tax, text(`**$5,020**\n\n${own}`), ...END], "SNAP and my federal income tax?")).toBe(`**$5,020**\n\n${own}\n\n${SNAP_LINE}`);
    }
    expect(await shown([...payroll, text("**$3,720**"), ...END], "My Social Security tax?")).toBe("**$3,720**");
  });

  it("is the same line whatever was stated, and says nothing of gains once their own tax was calculated too", () => {
    const run = (value: number, facts: object, ...more: object[]) => ({ toolName: "compute", args: { program: slug }, result: { outputs: [{ name: headline, value }, ...more], applied: { notes: [], facts_applied: facts } } });
    const lookedUp = (value: number | null, facts: object) => ({ toolName: "lookup_value", args: { program: slug }, result: { name: "capital_gains_tax", value, applied: { notes: [], facts_applied: facts } } });
    const line = (...outcomes: object[]) => plain(creditsLine(outcomes as Parameters<typeof creditsLine>[0], "**$0**"));
    const GAIN = { long_term_capital_gains: 30000 };
    const [without, gains, both, taxed] = [run(8000, { taxable_income: 60000 }), run(0, GAIN), run(8000, { taxable_income: 60000, qualified_dividend_income: 500 }), run(8000, { taxable_income: 60000, ...GAIN }, { name: "capital_gains_tax", value: 4500 })];
    for (const some of [[without], [gains], [both], [gains, without], [without, lookedUp(null, GAIN)], [without, lookedUp(0, { taxable_income: 60000 })]]) expect(line(...some)).toBe(LINE);
    const NO_GAINS = LINE.replace(/^.*?tax can be different\./, "This is the tax before credits, and the alternative minimum tax isn't in it.");
    for (const some of [[taxed], [without, gains, taxed], [both, lookedUp(4500, GAIN)], [lookedUp(0, GAIN), gains]]) expect(line(...some)).toBe(NO_GAINS);
    expect(line(lookedUp(4500, GAIN))).toBeNull();
  });

  it("stands under a tax that the answer shows, and not under another figure or a question", async () => {
    const line = (facts_applied: object, value: number) =>
      [{ outputs: [{ name: headline, value }] }, { name: headline, value }].map((held, i) => plain(creditsLine([{ toolName: i ? "lookup_value" : "compute", args: { program: slug }, result: { ...held, applied: { notes: [], facts_applied } } }])));
    expect(line({ filing_status: 0, pension_or_annuity_amount: 60000 }, 0)).toEqual([null, null]);
    for (const [facts, value] of [[{ filing_status: 0, pension_or_annuity_amount: 60000 }, 5020], [{ taxable_income: 0 }, 0], [{ taxable_income: 43900 }, 5020]] as const) expect(line(facts, value)).toEqual([LINE, LINE]);
    const threshold = result(slug, { name: "income_tax_bracket_1_threshold", value: 12400, ...STATED }, "lookup_value");
    expect(await shown([...threshold, text("The ceiling is $12,400."), ...END], "Where does the first bracket end?")).toBe("The ceiling is $12,400.");
    const pension = result(slug, { outputs: [{ name: headline, value: 0 }], applied: { notes: [], facts_applied: { pension_or_annuity_amount: 60000 } } });
    expect(await shown([...pension, text("I need your taxable income."), ...END], "My federal tax on a pension of $60,000?")).toBe("I need your taxable income.");
    expect(await shown([...pension, text("**$0**"), ...END], "My federal tax on a pension of $60,000?")).toBe(`**$0**\n\n${LINKED}`);
    // A credit that a tool refused keeps its reply under a question, and the line says it under the tax.
    expect(await shown([...pension, ...refused, text("I need your taxable income."), ...END], "My tax and my child tax credit?")).toBe(`I need your taxable income.\n\n${CREDITS_ANSWER}`);
    expect(await shown([...pension, ...refused, text("**$0**"), ...END], "My tax and my child tax credit?")).toBe(`**$0**\n\n${LINKED}`);
  });

  it("ends with the reply for a credit once a tool refused it, and without an amount for it", async () => {
    for (const question of ["What's my EITC?", "How much child tax credit do I get for two kids?", "Earned income credit on $20,000?", "EIC on $20,000 wages?", "ACTC?", "Can I get the additional child tax credit?"]) {
      for (const amount of ["**Your child tax credit is $4,400.**", "The EIC is $900.", "Your CTC: $2,200"]) {
        expect(await shown([...refused, text(`${amount}\nAnything else?`), ...END], question), question).toBe(`Anything else?\n\n${CREDITS_ANSWER}`);
      }
      expect(await shown([...refused, ...refused, text(""), ...END], question), question).toBe(CREDITS_ANSWER);
      for (const own of [CREDITS_REPLY, CREDITS_ANSWER, CREDITS_REPLY.replaceAll("'", "\u2019")]) expect(await shown([...refused, text(own), ...END], question), question).toBe(own);
    }
    expect(await shown([...refused, ...END], "What's the tax credit for my kids?")).toBe(CREDITS_ANSWER);
  });

  it("stays as the model wrote it where no tool refused a credit, whatever the question names", async () => {
    for (const [question, answer, ...parts] of [
      ["I got a $3,000 EITC refund. Does it count as income for CalFresh?", "No. Your $3,000 EITC refund doesn't count as income for CalFresh."],
      ["Is my EITC refund counted as savings for food stamps in Colorado?", "Your EITC refund doesn't count for a year, so it isn't part of the $3,000 limit."],
      ["CalFresh for me and my son? We got the EITC in March.", "**$546 a month.**\nThe EITC of $4,000 doesn't change the $546.", ...snap],
      ["Does getting food stamps lower my EITC?", "No. An EITC of $4,000 stays $4,000."],
      ["How much Social Security tax on $50,000? I also get the EITC.", "**$3,100**\nThe EITC doesn't lower the $3,100.", ...payroll],
      ["How much is the California EITC?", "California's own EITC goes up to about $3,700."],
      ["What does the law say about the amount of the child tax credit?", "26 USC 24(h) sets the child tax credit at $2,200 for each child."],
      ["What's my alternative minimum tax?", "The alternative minimum tax starts above $90,100."],
      ["What's my EITC?", CREDITS_REPLY], ["Hello", "Hello."],
    ] as Array<[string, string, ...object[]]>) {
      expect(await shown([...parts, text(answer), ...END], question), question).toBe(parts.includes(snap[0]) ? `${answer}\n\n${SNAP_LINE}` : answer);
    }
  });

  it("puts nothing between two pieces of the answer", async () => {
    const step = { type: "step-finish", finishReason: "tool-calls" };
    expect(await shown([...refused, text("Your filing sta"), { type: "tool-result", toolCallId: "d", toolName: "describe_program", args: { program: slug }, result: {} }, step, text("tus matters."), ...END], "What's my EITC?")).toBe(`Your filing status matters.\n\n${CREDITS_ANSWER}`);
    // The page stops reading at an error, so what was written comes before it.
    const parts: object[] = [];
    const stream = answerStream(chat("What's my EITC?"))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, object>;
    const reader = convertArrayToReadableStream<object>([...refused, text("Your filing status matters."), { type: "error", error: "x" }]).pipeThrough(stream).getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(next.value);
    expect(parts.slice(refused.length, refused.length + 2)).toEqual([text("Your filing status matters."), { type: "error", error: "x" }]);
  });

  it("holds it beside another program's result, question or refusal, without losing that one", async () => {
    for (const words of ["**$298** in SNAP. The EITC isn't in the $298.", "SNAP is $571 a month. EITC is separate."]) {
      for (const parts of [[...snap, ...refused], [...refused, ...snap]]) {
        expect(await shown([...parts, text(words), ...END], "What's my SNAP and EITC?")).toBe(`${words}\n\n${SNAP_LINE}\n\n${CREDITS_ANSWER}`);
      }
    }
    expect(await shown([...payroll, ...refused, text("**$3,720**"), ...END], "Social Security tax on $60,000 and my EITC?")).toBe(`**$3,720**\n\n${CREDITS_ANSWER}`);
    const question = result("us-ny-snap", { error: "How much money ...?", kind: "household_facts_missing", program: "us-ny-snap" });
    expect(await shown([...question, ...refused, text("Tell me more."), ...END], "SNAP and EITC in New York City?")).toBe(`How much money ...?\n\n${CREDITS_ANSWER}`);
    // The next answer has no refusal, so the reply isn't said again.
    expect(await shown([...snap, text("**$298**"), ...END], "SNAP and EITC in New York City?", CREDITS_ANSWER, "No savings.")).toBe(`**$298**\n\n${SNAP_LINE}`);
    const georgia = result("us-ga-snap", { error: pausedReply("us-ga-snap"), kind: "program_paused", program: "us-ga-snap" });
    expect(await shown([...georgia, ...refused, text("SNAP: $485."), ...END], "SNAP and EITC in Georgia?")).toBe(`${pausedReply("us-ga-snap")}\n\n${CREDITS_ANSWER}`);
    // SNAP's first month is spoken of as without it.
    const first = result("us-ca-snap", { outputs: [{ name: "snap_benefit", value: null }], not_calculated: { outputs: ["snap_benefit"] }, taken_as_given: { result: "The first month", facts: "A" } });
    const applied = await shown([...first, ...refused, text("**$298**"), ...END], "I just applied for CalFresh. How much, and do I get the EITC?");
    expect(applied).toMatch(/^\*\*\$298\*\*\n\nAxiom can't calculate the part of the first month yet\. /);
    expect(applied.endsWith(`\n\n${CREDITS_ANSWER}`)).toBe(true);
  });

  it("ends with the reply for the alternative minimum tax once a tool refused it, and beside the tax with the line alone", async () => {
    const minimum = result(slug, { error: MINIMUM_TAX_REPLY, kind: "result_withheld", reason: "minimum_tax", program: slug }, "lookup_value");
    const question = "What's my alternative minimum tax?";
    expect(await shown([...minimum, text("Your alternative minimum tax is $58,760.\nAnything else?"), ...END], question)).toBe(`Anything else?\n\n${MINIMUM_TAX_REPLY}`);
    expect(await shown([...minimum, text(MINIMUM_TAX_REPLY), ...END], question)).toBe(MINIMUM_TAX_REPLY);
    expect(await shown([...minimum, ...refused, ...END], question)).toBe(`${CREDITS_ANSWER}\n\n${MINIMUM_TAX_REPLY}`);
    for (const parts of [tax, [...tax, ...minimum]]) {
      expect(await shown([...parts, text("**$5,020** without the alternative minimum tax"), ...END], question)).toBe(`**$5,020** without the alternative minimum tax\n\n${LINKED}`);
    }
    const extra = result(slug, { outputs: [{ name: headline, value: 5020 }], ...STATED, extra_outputs_errors: [{ name: "alternative_minimum_tax", kind: "result_withheld", reason: "minimum_tax", error: MINIMUM_TAX_REPLY }] });
    expect(await shown([...extra, text("**$5,020**"), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${LINKED}`);
  });

  it("leaves questions on another credit, an amount or a tax rate to the model", async () => {
    for (const [question, answer] of [
      ["Can I get a premium tax credit for my kids?", "Marketplace plans can come with one: up to $400 a month."], ["Child care tax credit for my kids?", "It covers up to $6,000 of costs."],
      ["Is there an education credit?", "Up to $2,500 a year."], ["MAX AMT OF SNAP?", "**$298** for one person."], ["Minimum tax rate for a big corporation?", "15%, from $1 billion of income."],
    ]) {
      expect(await shown([text(answer), ...END], question), question).toBe(answer);
      expect(pausedComparison(chat(question)), question).toBeNull();
    }
  });

  it("the comparison column leaves a credit and the alternative minimum tax to the plain model", () => {
    for (const question of ["What's my EITC?", "What's my child tax credit in Texas?", "What's my alternative minimum tax?", "SNAP and EITC in New York City?"]) expect(pausedComparison(chat(question)), question).toBeNull();
    expect(pausedComparison(chat("SNAP in Georgia, and my child tax credit?"))).toBe(pausedReply("us-ga-snap"));
  });
});

describe("an open chat", () => {
  const user = (content: string): CoreMessage => ({ role: "user", content });
  const facts_applied = { taxable_income: 43900, rent: 900 };
  /** A result from before, with the credits in it. */
  const EARLIER = {
    program: slug, primary_output: "income_tax_before_refundable_credits", member_checks: [{ member: 1, checks: [{ name: "eitc_qualifying_child", value: "holds" }] }],
    outputs: [{ name: "income_tax_before_refundable_credits", value: 0 }, { name: headline, value: 5020 }, { name: "eitc", value: 3923 }, { name: "alternative_minimum_tax", value: 0 }],
    applied: { notes: ["WARNING: income_tax_before_refundable_credits is $0, but income-like slot(s) x stayed at their 0 defaults"], disclosures: [], facts_applied },
    citations: [], incomplete_note: null,
  };
  const LATER = { ...EARLIER, primary_output: headline, member_checks: undefined, outputs: [{ name: headline, value: 5020 }], applied: { notes: [], disclosures: [], facts_applied } };
  const WORDS = "Your tax before credits is $5,020.\nYour EITC is $3,923.\nI used a rent of $900 for SNAP.";
  const KEPT = "Your tax before credits is $5,020.\nI used a rent of $900 for SNAP.";
  const snap = { program: "us-ny-snap", outputs: [{ name: "snap_benefit", value: 370 }] };

  it("loses the withheld results and the lines that state one, and keeps the rest, in every form of a message", () => {
    const args = { program: slug };
    const page = (result: object, text: string) => ({
      role: "assistant", content: text,
      parts: [{ type: "tool-invocation", toolInvocation: { state: "result", toolCallId: "a", toolName: "compute", args, result } }, { type: "text", text }],
      toolInvocations: [{ state: "result", toolCallId: "a", toolName: "compute", args, result }, { state: "result", toolCallId: "b", toolName: "compute", args: { program: "us-ny-snap" }, result: snap }],
    }) as unknown as CoreMessage;
    const chat = (one: CoreMessage) => [user("My tax and SNAP?"), one, user("What rent did you use?"), { role: "assistant", content: "I used $900." } as CoreMessage];
    const { messages, outcomes } = withoutPausedResults(chat(page(EARLIER, WORDS)));
    expect(messages).toEqual(chat(page(LATER, KEPT)));
    // A call stands in the message twice.
    expect(outcomes.map((o) => fieldsOf(o.result).outputs)).toEqual([LATER.outputs, snap.outputs, LATER.outputs]);
    // What the tools give now stays as it is.
    expect(withoutPausedResults(chat(page(LATER, KEPT))).messages).toEqual(chat(page(LATER, KEPT)));

    const core = (result: object, text: string) => [
      user("My tax?"), { role: "assistant", content: [{ type: "text", text }, { type: "tool-call", toolCallId: "a", toolName: "compute", args }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "compute", result }] },
    ] as unknown as CoreMessage[];
    expect(withoutPausedResults(core(EARLIER, WORDS)).messages).toEqual(core(LATER, KEPT));
  });

  it("loses a verdict without an amount in the turn that calculated it, also over separate messages", () => {
    const args = { program: slug, output: "eitc_allowed" };
    const turn = (result: object, ...after: string[]) => [
      user("Do I get the EITC? My rent is $900."),
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "lookup_value", args }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "lookup_value", result }] },
      ...after.map((content) => ({ role: "assistant", content })),
      user("And the rent?"),
      // Another turn: only a line with an amount states one. The minimum tax's name takes no line.
      { role: "assistant", content: "The EITC doesn't read your rent.\nYour rent is $900.\nYour tax is $5,020, without the alternative minimum tax." }, user("Thanks."),
    ] as unknown as CoreMessage[];
    const now = { error: CREDITS_REPLY, kind: "result_withheld", program: slug, reason: "credits" };
    const old = { program: slug, name: "eitc_allowed", value: "holds" };
    const { messages } = withoutPausedResults(turn(old, "Yes, you are eligible for the EITC.\nYour rent is $900.", "Yes, you qualify for the earned income credit."));
    expect(messages).toEqual(turn({ ...now, hint: expect.any(String) }, "Your rent is $900.", CREDITS_ANSWER));
  });

  it("stays as it is where no result is withheld any more", () => {
    const open = [user("My EITC?"), { role: "assistant", content: `Not the EITC's $3,923.\n${CREDITS_ANSWER}` } as CoreMessage, user("And my tax?")];
    expect(withoutPausedResults(open).messages).toEqual(open);
  });

  it("holds the reply where nothing else was said, and for a value that was looked up", () => {
    const turn = (content: string, result: object) => ({ role: "assistant", content, toolInvocations: [{ state: "result", toolCallId: "a", toolName: "lookup_value", args: { program: slug, output: "eitc_maximum" }, result }] }) as unknown as CoreMessage;
    const { messages } = withoutPausedResults([user("The most EITC?"), turn("**The EITC pays up to $7,316.**", { program: slug, name: "eitc_maximum", value: 7316 }), user("Thanks. My tax?")]);
    expect(messages[1]).toMatchObject({ content: CREDITS_ANSWER, toolInvocations: [{ result: { kind: "result_withheld", reason: "credits", error: CREDITS_REPLY } }] });
    expect(JSON.stringify(messages)).not.toContain("7316");
    expect(messages[2]).toEqual(user("Thanks. My tax?"));
  });
});
