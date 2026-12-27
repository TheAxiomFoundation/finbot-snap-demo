/** The federal credits and the alternative minimum tax, which the chatbot doesn't
 *  give: what the list holds, what the tools, the pages and the prompt show
 *  without them, and what the app writes itself. */
import type { CoreMessage } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { compiledRules, hostedOnly } from "../../scripts/missing-numbers";
import { engineAvailable } from "../../scripts/snap-scenarios";
import { withheldBy } from "../../scripts/withheld-results";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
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

const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}
const [slug, headline] = ["us-fiit", "regular_tax_before_credits"];
const fiit = getProgram(slug)!;
const { reasons, inputs, headline_inputs } = WITHHELD_RESULTS[slug];
const withheld = Object.values(reasons).flatMap(({ outputs }) => outputs);
const LINE =
  "This is the tax before credits, and without the alternative minimum tax. Credits for children and for people with lower wages can reduce it or be paid out to you; Axiom can't calculate them yet. The IRS can tell you which ones you qualify for.";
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
      expect(creditsLine({ toolName: "compute", args: { program: program.slug }, result }), program.slug).toBeNull();
    }
  });
});

describe("the tools", () => {
  it("refuse every one of these results, by name and by id, before the engine", async () => {
    for (const { name, id } of fiit.outputs.filter((o) => withheld.includes(o.name))) {
      const reason = withheldFor(slug, name)!;
      for (const output of [name, id!]) expect(await look(output), output).toMatchObject({ kind: "result_withheld", program: slug, reason, error: REASONS[reason].reply });
    }
    expect(await look("eitc")).toMatchObject({ error: CREDITS_REPLY });
    expect(await look("alternative_minimum_tax")).toMatchObject({ error: MINIMUM_TAX_REPLY });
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
    expect(named(prompt)).toEqual([]);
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
    expect(plain(creditsLine({ toolName: "compute", args: { program: slug }, result }))).toBe(LINE);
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
    expect(plain(creditsLine({ toolName: "compute", args: { program: slug }, result }))).toBe(LINE);
  });

  it("asks for the income that a $0 misses, and says nothing on credits there", async () => {
    const result = await compute({ adjusted_gross_income: 60000 });
    expect(values(result)).toEqual([[headline, 0]]);
    expect(result.applied!.notes.find((note) => note.startsWith("WARNING"))).toContain("taxable_income");
    expect(creditsLine({ toolName: "compute", args: { program: slug }, result })).toBeNull();
  });

  it("says that the tax on long-term gains isn't in it either", async () => {
    const result = await compute({ ...SINGLE, long_term_capital_gains: 20000 });
    expect(plain(creditsLine({ toolName: "compute", args: { program: slug }, result }))).toContain("without the tax on long-term capital gains and qualified dividends or the alternative minimum tax.");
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
  const tax = result(slug, { outputs: [{ name: headline, value: 5020 }] });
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

  it("holds the line under every federal tax, once", async () => {
    const answer = `**$5,020**\n\n${LINE}`;
    expect(plain(await shown([...tax, text("**$5,020**"), ...END], "My federal income tax?"))).toBe(answer);
    expect(plain(await shown([...tax, ...tax, text("**$5,020**"), ...END], "My federal income tax?"))).toBe(answer);
    expect(plain(await shown([...result(slug, { name: headline, value: 5020 }, "lookup_value"), text("**$5,020**"), ...END], "My federal income tax?"))).toBe(answer);
    // The line says it already, so the reply for the credits doesn't come too.
    expect(plain(await shown([...tax, ...refused, text("**$5,020**"), ...END], "My tax and my child tax credit?"))).toBe(answer);
    expect(await shown([...result("us-oasdi-wage-tax", { outputs: [{ name: "oasdi_wage_tax", value: 3720 }] }), text("**$3,720**"), ...END], "My Social Security tax?")).toBe("**$3,720**");
  });

  it("holds the reply for a credit, with and without a tool call, and no amount beside it", async () => {
    for (const question of ["What's my EITC?", "How much child tax credit do I get for two kids?", "Earned income credit on $20,000?", "What's the tax credit for my kids?"]) {
      for (const parts of [[], refused]) {
        expect(await shown([...parts, text("**Your child tax credit is $4,400.**\nAnything else?"), ...END], question), question).toBe(`${CREDITS_ANSWER}\n\nAnything else?`);
        for (const words of ["", CREDITS_REPLY, CREDITS_ANSWER]) expect(await shown([...parts, text(words), ...END], question), question).toBe(CREDITS_ANSWER);
      }
    }
    expect(await shown([...refused, ...END], "And what do I get back?")).toBe(CREDITS_ANSWER);
    expect(await shown([text("Hello."), ...END], "Hello")).toBe("Hello.");
  });

  it("holds the reply for the alternative minimum tax, beside the tax only when asked", async () => {
    const minimum = result(slug, { error: MINIMUM_TAX_REPLY, kind: "result_withheld", reason: "minimum_tax", program: slug }, "lookup_value");
    for (const question of ["Do I owe the AMT?", "What's my alternative minimum tax?"]) {
      for (const parts of [[], minimum]) {
        expect(await shown([...parts, text("Your AMT is $58,760.\nAnything else?"), ...END], question), question).toBe(`${MINIMUM_TAX_REPLY}\n\nAnything else?`);
        expect(await shown([...parts, text(MINIMUM_TAX_REPLY), ...END], question), question).toBe(MINIMUM_TAX_REPLY);
      }
      expect(plain(await shown([...tax, text("**$5,020** without the alternative minimum tax"), ...END], question)), question).toBe(
        `${MINIMUM_TAX_REPLY}\n\n**$5,020** without the alternative minimum tax\n\n${LINE}`
      );
      expect(pausedComparison(chat(question)), question).toBe(MINIMUM_TAX_REPLY);
    }
    const extra = result(slug, { outputs: [{ name: headline, value: 5020 }], extra_outputs_errors: [{ name: "alternative_minimum_tax", kind: "result_withheld", reason: "minimum_tax", error: MINIMUM_TAX_REPLY }] });
    expect(plain(await shown([...extra, text("**$5,020**"), ...END], "My federal income tax?"))).toBe(`**$5,020**\n\n${LINE}`);
    expect(await shown([text("Up to $298."), ...END], "What's the max amt of SNAP?")).toBe("Up to $298.");
  });

  it("the comparison column gives the reply too, beside a paused State's", () => {
    for (const question of ["What's my EITC?", "What's my child tax credit in Texas?"]) expect(pausedComparison(chat(question)), question).toBe(CREDITS_ANSWER);
    expect(pausedComparison(chat("TANF in Texas, and my child tax credit?"))).toBe(`${pausedReply("us-tx-tanf")}\n\n${CREDITS_ANSWER}`);
    expect(pausedComparison(chat("What's my federal income tax on $60,000?"))).toBeNull();
  });

  it("an open chat loses an earlier result with a credit, and keeps the rest", () => {
    const turn = (content: string, args: object, value: object) => ({
      role: "assistant", content, toolInvocations: [{ state: "result", toolCallId: "a", toolName: "compute", args, result: value }],
    }) as unknown as CoreMessage;
    const user = (content: string): CoreMessage => ({ role: "user", content });
    const before = turn("Your EITC is $3,923.", { program: slug }, { outputs: [{ name: "eitc", value: 3923 }] });
    const after = turn("**$5,020**", { program: slug }, { outputs: [{ name: headline, value: 5020 }] });
    expect(withoutPausedResults([user("My EITC?"), before, user("And my tax?"), after]).messages).toEqual([user("My EITC?"), { role: "assistant", content: CREDITS_ANSWER }, user("And my tax?"), after]);
  });
});
