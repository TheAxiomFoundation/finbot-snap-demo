/** The federal credits and the alternative minimum tax, which the chatbot doesn't
 *  give: what the list holds, what the tools, the pages and the prompt show
 *  without them, and what the app writes itself. */
import type { CoreMessage } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { compiledRules, hostedOnly } from "../../scripts/missing-numbers";
import { engineAvailable } from "../../scripts/snap-scenarios";
import { withheldBy } from "../../scripts/withheld-results";
import { getCatalog, getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { runCompiled } from "./engine";
import missing from "./missing-number-outputs.json";
import { answerStream, pausedComparison, withoutPausedResults } from "./paused-answer";
import { pausedReply } from "./paused-programs";
import { detectProgramSlugs, prefetchSection } from "./prefetch";
import { buildSystemPrompt } from "./prompts";
import { buildRequest, computeProgram, type Facts, type MemberSpec, type ShapedResult } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { createTools, type ProvenanceAnnotation } from "./tools";
import {
  CREDITS_ANSWER, CREDITS_REPLY, creditsLine, EMPLOYEE_LINE, incomeLine, MINIMUM_TAX_REPLY, REASONS, shownProgram, taxLines, WAGE_LIMIT_LINE, WITHHELD_RESULTS, withheldFor, withoutWithheld,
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
/** What stands before that line, for SINGLE. */
const BASIS = "This is for a taxable income of $43,900, filing as single.";
/** The same where one tax isn't all that was calculated. */
const NAMED = "$5,020 is for a taxable income of $43,900, filing as single.";
const QUESTION = "What's your taxable income for 2026? That's your income after deductions.";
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
/** The senior deduction is on the list. These tests show what the tools give once it's off. */
function withoutSeniorOnTheList() {
  const list = WITHHELD_RESULTS[slug], { senior, ...others } = list.reasons;
  beforeAll(() => {
    WITHHELD_RESULTS[slug] = { ...list, reasons: others, inputs: list.inputs.filter((name) => name !== "qualified_individual_social_security_number_included_on_return") };
  });
  afterAll(() => {
    WITHHELD_RESULTS[slug] = list;
  });
}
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
    expect(await look("senior_deduction", { filing_status: 0, age: 70, adjusted_gross_income: 100000 })).toMatchObject({ error: "Axiom can't calculate the senior deduction yet. The IRS can tell you whether you qualify and for how much." });
    expect(runCompiled).not.toHaveBeenCalled();
    // The counter counts: any other result does reach the engine, whether or not one is there.
    await look(headline, SINGLE).catch(() => null);
    expect(runCompiled).toHaveBeenCalledTimes(1);
  });

  it("describe the program, list it and find its rules without them", async () => {
    const described = describeProgramPayload(fiit);
    expect(described).toMatchObject({ not_available: Object.values(REASONS).map(({ reply }) => reply) });
    expect(named(described)).toEqual([]);
    for (const name of inputs) expect(JSON.stringify(described)).not.toMatch(new RegExp(`\\b${name}\\b`));
    const listed = (await call(tools.list_programs, { search: "earned income credit maximum" })) as { programs: Array<{ slug: string }>; search_matches: Array<{ program: string; name: string; not_available?: true }> };
    expect(named(listed.programs.find((p) => p.slug === slug))).toEqual([]);
    const matches = listed.search_matches.filter((m) => m.program === slug);
    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) expect(match.not_available === true, match.name).toBe(withheld.includes(match.name));
  });

  it("give the Customs referral for goods outside the schedule", async () => {
    const program = "us-us-tariff-duty";
    for (const code of [{}, { hts_number: "6109.10.00.12" }]) {
      const facts = { ...code, customs_value: 1000, country_of_origin: "VN" };
      for (const result of [await call(tools.compute, { program, facts }), await call(tools.lookup_value, { program, facts, output: "us_tariff_duty" })]) {
        expect(result.error).toBe("Axiom can't calculate the tariff on these goods yet. US Customs and Border Protection can tell you the rate.");
        expect(result).not.toHaveProperty("value");
        expect(result).not.toHaveProperty("outputs");
      }
    }
  });

  it("name none of them in the prompt or before a question", () => {
    const prompt = buildSystemPrompt();
    for (const { reply } of Object.values(REASONS)) expect(prompt).toContain(reply);
    expect(prompt).not.toMatch(/social_security_number_included_on_return|senior's SSN/);
    // Only what the assistant looks up once, to be refused.
    expect(named(prompt).sort()).toEqual(["alternative_minimum_tax", "ctc_after_advance_payments", "eitc", "senior_deduction"]);
    expect(named(prefetchSection("What's my federal income tax on $60,000?"))).toEqual([]);
    expect(detectProgramSlugs("What's my federal income tax on $60,000?")).toEqual([slug]);
    for (const question of ["What's my EITC?", "How much child tax credit do I get?"]) expect(detectProgramSlugs(question), question).toEqual([]);
  });
});

it("answers a look-up of the senior deduction with its reply, without a question on taxable income", async () => {
  const refused = await look("senior_deduction", { filing_status: 0, age: 70, adjusted_gross_income: 100000 });
  expect(refused).toMatchObject({ kind: "result_withheld", reason: "senior", error: REASONS.senior.reply });
  expect(JSON.stringify(refused)).not.toContain("taxable income");
});

it.skipIf(!hasEngine)("asks for the tax's taxable income in every calculation without one, also where it names only the senior deduction", async () => {
  const facts = { filing_status: 0, age: 70, adjusted_gross_income: 100000 }, senior = "senior_deduction";
  for (const names of [[senior], [senior, "senior_deduction_eligible"], [senior, "eitc"]]) {
    const open = await compute(facts, undefined, names);
    expect(open, names.join()).toMatchObject({ kind: "taxable_income_missing", error: QUESTION });
    expect(open.extra_outputs_errors).toContainEqual(expect.objectContaining({ name: senior, kind: "result_withheld", reason: "senior", error: REASONS.senior.reply }));
  }
  // With the income there's nothing to ask, and the tax comes with the reply.
  const both = await compute({ ...facts, taxable_income: 43900 }, undefined, [senior]);
  expect(values(both)).toEqual([[headline, 5020]]);
  expect(both.not_calculated).toBeUndefined();
  expect(both.extra_outputs_errors).toEqual([expect.objectContaining({ name: senior, reason: "senior" })]);
});

describe.skipIf(!hasEngine)("tax questions and amounts", () => {
  withoutSeniorOnTheList();
  const senior = "senior_deduction";
  const intro = "The senior deduction counts only people whose Social Security numbers are on the return. It's up to $6,000 for you if you're 65 or older by the end of 2026, and up to $6,000 for your spouse on a joint return if they are. Married people who file separately don't get it. It gets smaller above $75,000 of income, or $150,000 on a joint return.";
  const age = "How old will you be at the end of 2026?";
  const askAge = `${intro} ${age}`;
  const askSpouse = `${intro} How old will your spouse be at the end of 2026?`;
  const askBoth = `${intro} How old will you and your spouse be at the end of 2026?`;
  const status = "How do you file: single, jointly, separately, as head of household or as a surviving spouse?";
  const income = "What's your adjusted gross income for 2026? That's your income before the standard or itemized deductions.";
  const single = { filing_status: 0, age: 70 };
  const joint = { filing_status: 1, adjusted_gross_income: 100000 };
  const gains = "How much did you gain in 2026 on things you'd owned for more than a year, and how much did you get in qualified dividends?";
  const tax = "capital_gains_tax";
  const stock = { taxable_income: 150000, filing_status: 0, long_term_capital_gains: 10000 };
  const lines = (program: string, result: Result) => taxLines([{ toolName: result.outputs ? "compute" : "lookup_value", args: { program }, result }]);

  it("asks only for the missing senior deduction facts", async () => {
    expect((await compute({}, undefined, [senior])).error).toBe([intro, age, status, income].join(" "));
    for (const name of [senior, "senior_deduction_amount_per_qualified_individual", "senior_deduction_modified_adjusted_gross_income"]) {
      expect((await look(name, single)).error).toBe(`${intro} ${income}`);
      expect((await look(name, { filing_status: 0, adjusted_gross_income: 80000 })).error).toBe(`${intro} ${age}`);
    }
    for (const name of ["senior_deduction_eligible", "senior_deduction_qualified_individual"]) {
      expect((await look(name)).error).toBe([intro, age, status].join(" "));
      expect((await look(name, single)).value).toBe("holds");
    }
    expect((await look(senior, joint)).error).toBe(`${intro} How old will you and your spouse be at the end of 2026?`);
    expect((await look(senior, { ...joint, age: 70 })).error).toBe(`${intro} How old will your spouse be at the end of 2026?`);
    for (const facts of [{ filing_status: 0, age: 0 }, { filing_status: 3, age: 64 }, { filing_status: 2 }] as Facts[]) expect((await look(senior, facts)).value).toBe(0);
    // Until it's said how they file, there can be a spouse of 65 or older.
    expect((await look(senior, { age: 64 })).error).toBe([intro, status, income].join(" "));
  });

  it("uses the taxpayer's age once and respects each person's own age", async () => {
    for (const [age, adjusted_gross_income, deduction] of [[70, 100000, 4500], [68, 80000, 5700], [70, 0, 6000], [70, 175000, 0]]) {
      const facts = { filing_status: 0, age, adjusted_gross_income };
      const result = await compute(facts, undefined, [senior]);
      expect(values(result)).toEqual([[senior, deduction]]);
      expect(result.not_calculated).toBeUndefined();
      expect((await look(senior, facts)).value).toBe(deduction);
    }
    const taxpayer = { facts: { is_taxpayer: true } };
    const spouse = { facts: { is_spouse_of_taxpayer: true, age: 68 } };
    expect(values(await compute({ ...single, adjusted_gross_income: 100000 }, [taxpayer, {}], [senior]))).toEqual([[senior, 4500]]);
    expect(values(await compute({ ...joint, age: 70 }, [taxpayer, spouse], [senior]))).toEqual([[senior, 12000]]);
  });

  it("gives the return's age to the taxpayer in the list, wherever they stand", async () => {
    const facts = { ...single, adjusted_gross_income: 100000 }, members = [child(10), { facts: { is_taxpayer: true } }];
    expect(values(await compute(facts, members, [senior]))).toEqual([[senior, 4500]]);
    const { inputs } = buildRequest({ program: fiit, period: "2026", facts, members, outputsOverride: [senior] }).request.dataset;
    const at = (member: number, slot: string) => inputs.find((i) => i.entity_id === `person:${member}` && i.name.endsWith(`#input.${slot}`))?.value.value;
    expect([at(1, "age"), at(1, "individual_is_child_of_taxpayer_or_descendant_of_such_child")]).toEqual(["10", true]);
    expect([at(2, "age"), at(2, "is_taxpayer")]).toEqual(["70", true]);
  });

  const deduction = (facts: Facts, ...members: (Facts | undefined)[]) => call(tools.lookup_value, {
    program: slug, period: "2026", output: senior, facts, members: members.map((facts) => ({ facts })),
  });
  const [filer, wife] = [{ is_taxpayer: true }, { is_spouse_of_taxpayer: true }], both = { ...filer, ...wife };
  const alone = { filing_status: 0, adjusted_gross_income: 100000 }, open = { adjusted_gross_income: 100000 };
  const noNumber = { qualified_individual_social_security_number_included_on_return: false };

  // Each call, and the marks that say who files in the same family, with the amount by 26 U.S.C. 151(d)(5)(C).
  it("gives no amount where the call doesn't say who files, and the amount by law once it does", async () => {
    const older = { ...filer, age: 70 }, wife60 = { ...wife, age: 60 }, wife68 = { ...wife, age: 68 };
    for (const [facts, members, said, byLaw] of [
      // The spouse's mark on the taxpayer, and the taxpayer's on the return.
      [{ ...joint, ...filer, age: 70 }, [{ ...wife, age: 70 }, { age: 60 }], [older, wife60], 6000],
      [{ ...joint, ...filer, age: 60 }, [{ ...wife, age: 60 }, { age: 70 }], [{ ...filer, age: 60 }, { ...wife, age: 70 }], 6000],
      // No Social Security number for one of two people with the taxpayer's mark.
      [{ ...joint, age: 70 }, [{ ...older, ...noNumber }, { ...both, age: 60 }], [{ ...older, ...noNumber }, wife60], 0],
      [{ ...joint, age: 70 }, [older, { ...both, ...noNumber }], [older, { ...wife, ...noNumber }], 6000],
      // Two or three people with the taxpayer's mark.
      [{ ...joint, age: 64 }, [{ ...filer, age: 64 }, { ...filer, age: 65 }, { ...wife, age: 64 }], [{ ...filer, age: 64 }, { ...wife, age: 64 }, { age: 65 }], 0],
      [{ ...joint, age: 70 }, [{ ...both, age: 70 }, { ...filer, age: 60 }, wife68], [older, { age: 60 }, wife68], 12000],
      [{ ...joint, age: 70 }, [{ ...both, age: 70 }, { ...filer, age: 60 }], [older, wife60], 6000],
      [{ ...joint, age: 60 }, [{ ...both, age: 60 }, { ...filer, age: 70 }], [{ ...filer, age: 60 }, { ...wife, age: 70 }], 6000],
      [{ ...joint, adjusted_gross_income: 180000 }, [older, { ...filer, age: 60 }], [older, wife60], 4200],
      [alone, [older, { ...filer, age: 80 }], [older, { age: 80 }], 4500],
      // Both marks on one person.
      [joint, [{ ...both, age: 70 }, { ...both, age: 68 }], [older, wife68], 12000],
      [{ ...joint, age: 70 }, [{ ...both, age: 68 }], [older, wife68], 12000],
      [alone, [{ ...both, age: 70 }], [older], 4500],
      [{ ...alone, ...filer, filing_status: 3, age: 70 }, [{ ...both, age: 60 }, { age: 65 }], [older, wife60, { age: 65 }], 4500],
      // Nobody with a mark of their own as the taxpayer.
      [joint, [{ age: 70 }, { age: 68 }], [older, wife68], 12000],
      [{ ...joint, ...filer }, [{ age: 70 }, wife68], [older, wife68], 12000],
      [{ ...joint, ...both }, [{ age: 70 }, { age: 68 }, { age: 10 }], [older, wife68, { age: 10 }], 12000],
      [{ ...joint, age: 70 }, [wife68], [older, wife68], 12000],
      [{ ...alone, ...filer, age: 40 }, [{ age: 80 }], [{ ...filer, age: 40 }, { age: 80 }], 0],
      [{ ...alone, age: 70 }, [child(10).facts], [older, child(10).facts], 4500],
      [{ ...alone, ...filer }, [{ age: 20, taxpayer_is_parent_of_individual: true }], [older], 4500],
      // Another age on the return than the taxpayer's.
      [{ ...joint, age: 58 }, [older, wife68], [older, wife68], 12000],
      [{ ...alone, age: 60 }, [older], [older], 4500],
      // The return's own marks where there's no list.
      [{ ...alone, ...wife, filing_status: 3, age: 70 }, [], [{ ...filer, age: 60 }, { ...wife, age: 70 }], 0],
    ] as [Facts, Facts[], Facts[], number][]) {
      const call = JSON.stringify([facts, members]), result = await deduction(facts, ...members);
      expect(result, call).toMatchObject({ kind: "filers_unclear", program: slug, error: "This call doesn't say who files." });
      for (const words of ["If the user hasn't said who files, ask them.", "with is_taxpayer: true and their age at the end of the year", "never both on one person"]) expect(result).toHaveProperty("hint", expect.stringContaining(words));
      const { age, is_taxpayer, is_spouse_of_taxpayer, ...rest } = facts;
      expect((await deduction(rest, ...said)).value, call).toBe(byLaw);
    }
  });

  it("counts the age at the end of the year, and people who are linked by another relation or none", async () => {
    // 26 U.S.C. 151(d)(5)(C)(ii): 65 before the close of the taxable year.
    const turning = { age: 64, individual_age_at_close_of_calendar_year: 65 }, soon = { individual_age_at_close_of_calendar_year: 65 };
    for (const [facts, members, expected] of [
      [alone, [{ ...filer, ...turning }], 4500], [{ ...alone, ...turning }, [], 4500], [alone, [{ ...filer, ...soon }], 4500],
      [joint, [{ ...filer, age: 60 }, { ...wife, ...turning }], 6000], [{ ...joint, ...turning }, [filer, { ...wife, age: 60 }], 6000],
      [{ ...alone, ...turning }, [{ ...filer, age: 65 }], 4500], [{ ...alone, ...turning }, [{ ...filer, age: 64 }], undefined],
    ] as [Facts, Facts[], number | undefined][]) expect((await deduction(facts, ...members)).value, JSON.stringify([facts, members])).toBe(expected);
    for (const relations of [[], ["exemption_individual_of_tax_unit"]]) {
      const members = [{ ...filer, age: 70 }, { ...wife, age: 68 }].map((facts) => ({ facts, relations }));
      expect(await call(tools.lookup_value, { program: slug, period: "2026", output: senior, facts: joint, members })).toMatchObject({ value: 12000 });
    }
  });

  it("keeps the other results of a call that doesn't say who files", async () => {
    const members = [{ facts: { age: 70 } }, { facts: { age: 68 } }];
    const result = await compute({ ...joint, taxable_income: 60000 }, members, [senior]);
    expect(values(result)).toEqual([[headline, 6704], [senior, null]]);
    expect(result.not_calculated).toEqual({ outputs: [senior], missing_inputs: ["is_taxpayer"], hint: expect.stringContaining("This call doesn't say who files.") });
    // A question for the visitor on another result comes first, and names that result.
    const asked = await compute({ ...joint, taxable_income: 60000 }, members, [senior, tax]);
    expect(asked.not_calculated).toMatchObject({ outputs: [tax, senior], question: gains });
    expect(await call(tools.lookup_value, { program: slug, period: "2029", output: senior, facts: joint, members })).toMatchObject({ value: 0 });
  });

  it("asks for the spouse's age, or how they file, once the call says who files", async () => {
    for (const [facts, members, expected] of [
      [joint, [filer], askBoth], [joint, [{ ...filer, age: 70 }], askSpouse], [joint, [{ ...filer, age: 70 }, wife], askSpouse], [{ ...joint, age: 70 }, [filer, { age: 60 }], askSpouse],
      [joint, [{ age: 70 }], askSpouse], [{ ...alone, ...filer }, [{ age: 70 }], 4500], [{ ...alone, age: 70 }, [{ age: 70 }], 4500], [alone, [filer, { age: 80 }], askAge],
      [open, [{ ...filer, age: 60 }, { age: 80 }], `${intro} ${status}`], [open, [filer, wife], `${askBoth} ${status}`],
      [{ ...joint, age: 70, ...noNumber }, [], askSpouse],
    ] as [Facts, Facts[], number | string][]) {
      const { error, value } = await deduction(facts, ...members);
      expect(error ?? value, JSON.stringify([facts, members])).toBe(expected);
    }
    expect(await deduction(joint, { ...filer, age: 70 })).toHaveProperty("hint", expect.stringContaining("list the spouse too, with is_spouse_of_taxpayer: true and that age"));
  });

  it("asks how they file for each result that rests on it", async () => {
    const couple = [{ ...filer, age: 64 }, { ...wife, age: 62 }].map((facts) => ({ facts }));
    expect(values(await compute(open, couple, [senior]))).toEqual([[senior, 0]]);
    for (const name of ["senior_deduction_amount_per_qualified_individual", "senior_deduction_eligible"]) {
      expect((await compute(open, couple, [name])).error).toBe(`${intro} ${status}`);
    }
  });

  it("asks how a couple files when only the spouse is 65, and asks nothing where the income leaves $0", async () => {
    const couple = (facts: Facts) => compute({ adjusted_gross_income: 100000 }, [{ facts: { is_taxpayer: true, age: 60 } }, { facts: { is_spouse_of_taxpayer: true, ...facts } }], [senior]);
    expect((await couple({ age: 68 })).error).toBe(`${intro} ${status}`);
    expect((await couple({})).error).toBe(`${intro} How old will your spouse be at the end of 2026? ${status}`);
    expect(values(await couple({ age: 60 }))).toEqual([[senior, 0]]);
    for (const [adjusted_gross_income, filing_status] of [[175000, 0], [250000, 1], [250000, undefined]] as const) {
      const facts = (income: number): Facts => ({ adjusted_gross_income: income, ...(filing_status !== undefined && { filing_status }) });
      expect((await look(senior, facts(adjusted_gross_income))).value).toBe(0);
      expect((await look(senior, facts(adjusted_gross_income - 1))).error).toContain(intro);
      expect((await look("senior_deduction_eligible", facts(adjusted_gross_income))).error).toContain(intro);
    }
  });

  it("asks for the income where the deduction is $0 without it and the result asked for isn't", async () => {
    const magi = "senior_deduction_modified_adjusted_gross_income", each = "senior_deduction_amount_per_qualified_individual";
    const noNumber = { ...single, qualified_individual_social_security_number_included_on_return: false };
    for (const facts of [{ filing_status: 2 }, { filing_status: 0, age: 40 }, noNumber] as Facts[]) {
      for (const name of [magi, each]) expect((await look(name, facts)).error, JSON.stringify([name, facts])).toBe(`${intro} ${income}`);
      expect((await look(senior, facts)).value).toBe(0);
      const together = await compute(facts, undefined, [senior, magi]);
      expect(values(together)).toEqual([[senior, 0], [magi, null]]);
      expect(together.not_calculated?.question).toBe(`${intro} ${income}`);
    }
  });

  it("still asks about an unidentified spouse for either eligibility result at full phaseout", async () => {
    const facts = { filing_status: 1, adjusted_gross_income: 250000 };
    const members: MemberSpec[] = [{ facts: { age: 70, is_taxpayer: true } }, { facts: { age: 68 } }];
    expect(values(await compute(facts, members, [senior]))).toEqual([[senior, 0]]);
    for (const output of ["senior_deduction_eligible", "senior_deduction_qualified_individual"]) {
      expect((await compute(facts, members, [output])).error).toBe(askSpouse);
      expect((await compute(facts, members, [senior, output])).error).toBe(askSpouse);
    }
  });

  it("never counts a mother as a third senior or a spouse living apart", async () => {
    expect((await deduction({ ...joint, ...filer }, { ...filer, age: 70 }, { ...wife, age: 68 }, { age: 80 })).value).toBe(12000);
    for (const filing_status of [3, 0, 4]) {
      const facts = { ...alone, ...filer, filing_status };
      expect((await deduction(facts, { ...filer, age: 70 }, { ...wife, age: 68 })).value).toBe(4500);
      expect((await deduction({ ...facts, age: 60 }, filer, { ...wife, age: 68 })).value).toBe(0);
    }
  });

  it("applies the SSN condition to each filer and leaves the unstated assumption visible", async () => {
    const ssn = "qualified_individual_social_security_number_included_on_return";
    const taxpayer = { age: 70, is_taxpayer: true }, spouse = { age: 68, is_spouse_of_taxpayer: true };
    for (const [first, second, expected] of [[true, true, 12000], [true, false, 6000], [false, true, 6000], [false, false, 0]] as const) {
      const result = await deduction(joint, { ...taxpayer, [ssn]: first }, { ...spouse, [ssn]: second });
      expect(result.value).toBe(expected);
      expect(result.applied?.assumed_facts?.some((a) => a.slot === ssn)).toBeFalsy();
    }
    expect((await deduction({ ...joint, [ssn]: false }, taxpayer, { ...spouse, [ssn]: true })).value).toBe(6000);
    expect((await deduction({ ...joint, [ssn]: true }, { ...taxpayer, [ssn]: false }, spouse)).value).toBe(6000);
    const assumed = await deduction(joint, taxpayer, spouse);
    expect(assumed.value).toBe(12000);
    expect(assumed.applied?.assumed_facts).toContainEqual(expect.objectContaining({ slot: ssn, members: [1, 2] }));
  });

  it("doesn't ask for income when no senior has an SSN on the return", async () => {
    const missing = { qualified_individual_social_security_number_included_on_return: false };
    expect((await look(senior, { ...single, ...missing })).value).toBe(0);
    expect((await look(senior, { ...single, taxpayer_includes_required_social_security_number_on_return: false })).value).toBe(0);
    expect((await deduction({ filing_status: 0 }, { age: 70, is_taxpayer: true, ...missing })).value).toBe(0);
    const taxpayer = { age: 70, is_taxpayer: true, ...missing };
    const spouse = { age: 68, is_spouse_of_taxpayer: true };
    const facts = { filing_status: 1 };
    expect((await deduction(facts, taxpayer, { ...spouse, ...missing })).value).toBe(0);
    expect((await deduction(facts, taxpayer, { ...spouse, age: 64 })).value).toBe(0);
    expect((await deduction(facts, taxpayer, spouse)).error).toBe(`${intro} ${income}`);
  });

  it("preserves a tax alongside a senior age question and a joint amount after phaseout", async () => {
    const facts = { ...joint, adjusted_gross_income: 180000 };
    const taxpayer = { facts: { age: 70, is_taxpayer: true } };
    expect(values(await compute(facts, [taxpayer, { facts: { age: 60, is_spouse_of_taxpayer: true } }], [senior]))).toEqual([[senior, 4200]]);
    const partial = await compute({ ...joint, taxable_income: 62800 }, [taxpayer, { facts: { age: 60 } }], [senior]);
    expect(values(partial)).toEqual([[headline, 7040], [senior, null]]);
    expect(partial.not_calculated?.question).toBe(askSpouse);
  });

  it("asks once for gains and taxable income and accepts a stated zero", async () => {
    expect((await compute({}, undefined, [tax])).error).toBe(`${QUESTION} ${gains}`);
    for (const name of [tax, "main_capital_gains_tax", "unrecaptured_section_1250_gain_tax", "capital_gains_28_percent_rate_gain_tax"])
      expect((await look(name, { taxable_income: 150000 })).error).toBe(gains);
    const partial = await compute({ taxable_income: 150000 }, undefined, [tax]);
    expect(values(partial)).toEqual([[headline, 28598], [tax, null]]);
    expect(partial.not_calculated?.question).toBe(gains);
    for (const name of ["long_term_capital_gains", "short_term_capital_gains", "qualified_dividend_income"])
      expect((await look(tax, { taxable_income: 150000, [name]: "0" })).value).toBe(0);
  });

  it("names the assumptions that go with the gain", async () => {
    const result = await compute(stock, undefined, [tax]);
    expect(values(result)).toContainEqual([tax, 1500]);
    expect(lines(slug, result)).toEqual(["It counts the $10,000 as a gain on things you'd owned for more than a year, with no losses and no dividends, and nothing from collectibles or from depreciation on a building."]);
    for (const [extra, amount, omitted] of [
      [{ short_term_capital_gains: -4000 }, 900, "no losses"], [{ qualified_dividend_income: 0 }, 1500, "no dividends"],
      [{ taxable_income: 300000, capital_gains_28_percent_rate_gain: 10000 }, 2800, "collectibles"],
      [{ taxable_income: 300000, unrecaptured_section_1250_gain: 10000 }, 2500, "depreciation"],
    ] as [Facts, number, string][]) {
      const answer = await look(tax, { ...stock, ...extra });
      expect(answer.value).toBe(amount);
      expect(lines(slug, answer)[0]).not.toContain(omitted);
    }
    expect((await look(tax, { taxable_income: 150000, qualified_dividend_income: 10000 })).value).toBe(1500);
    expect((await look(tax, { taxable_income: 150000, short_term_capital_gains: 10000 })).value).toBe(0);
  });

  it("says beside dividends alone that no gains are counted, unless some are stated", async () => {
    const facts = { taxable_income: 150000, qualified_dividend_income: 10000 };
    for (const [extra, expected] of [
      [{}, ["It counts no gains on things you'd owned for more than a year."]], [{ long_term_capital_gains: 0 }, []], [{ long_term_capital_gains: -5000 }, []],
    ] as [Facts, string[]][]) {
      const result = await look(tax, { ...facts, ...extra });
      expect(result.value).toBe(1500);
      expect(lines(slug, result)).toEqual(expected);
    }
  });

  it("pairs each dividend tax with its own long-term gain assumption in either order", async () => {
    const facts = { filing_status: 0, taxable_income: 150000, qualified_dividend_income: 10000 };
    const results = [await look(tax, facts), await look(tax, { ...facts, long_term_capital_gains: 10000 })];
    expect(results.map((r) => r.value)).toEqual([1500, 3000]);
    const outcomes = results.map((result) => ({ toolName: "lookup_value", args: { program: slug }, result }));
    const expected = [
      "The $1,500 calculation counts no gains on things you'd owned for more than a year.",
      "The $3,000 calculation counts the $10,000 as a gain on things you'd owned for more than a year, with no losses, and nothing from collectibles or from depreciation on a building.",
    ];
    expect(taxLines(outcomes)).toEqual(expected);
    expect(taxLines(outcomes.reverse())).toEqual(expected.reverse());
  });

  it("doesn't describe a short-term gain as wages beside a long-term loss", async () => {
    const result = await look(tax, { ...stock, short_term_capital_gains: 4000, long_term_capital_gains: -10000 });
    expect(result.value).toBe(0);
    expect(lines(slug, result)).toEqual([]);
  });

  it("names the New York return and explains the employee's tax", async () => {
    const ny = "us-ny-income-tax", program = "us-oasdi-wage-tax";
    const facts = { ny_pit_pilot_state_taxable_income: 60000 };
    const alone = await call(tools.compute, { program: ny, facts });
    expect(Math.round(Number(alone.outputs![0].value))).toBe(3075);
    expect(lines(ny, alone)).toEqual(["This is for a New York taxable income of $60,000, filing as single or married filing separately."]);
    const couple = await call(tools.lookup_value, { program: ny, output: "ny_pit_pilot_main_income_tax", facts: { ...facts, ny_pit_pilot_filing_status_joint_or_surviving_spouse: true } });
    expect(Math.round(Number(couple.value))).toBe(2907);
    expect(lines(ny, couple)[0]).toContain("jointly");
    expect(taxLines([{ toolName: "compute", args: { program: ny }, result: alone }, { toolName: "lookup_value", args: { program: ny }, result: couple }])).toEqual([
      "$3,075 is for a New York taxable income of $60,000, filing as single or married filing separately.",
      "$2,907 is for a New York taxable income of $60,000, filing jointly or as a surviving spouse.",
    ]);
    for (const tool of [tools.compute, tools.lookup_value]) {
      const args = { program, output: "oasdi_wage_tax" };
      expect((await call(tool, args)).error).toBe("What are your wages for 2026, before taxes and retirement savings are taken out?");
      for (const wages of [0, 50000]) {
        const paid = await call(tool, { ...args, facts: { wages } });
        expect(paid.value ?? paid.outputs![0].value).toBe(wages ? 3100 : 0);
        expect(lines(program, paid)).toEqual(["This is what comes out of an employee's pay. If you work for yourself, you pay the employer's part too."]);
      }
    }
  });

  it("asks about employers above $184,500 in 2026 and gives $11,439 at the limit", async () => {
    const args = { program: "us-oasdi-wage-tax", output: "oasdi_wage_tax", period: "2026" };
    for (const tool of [tools.compute, tools.lookup_value]) {
      const open = await call(tool, { ...args, facts: { wages: 184501 } });
      expect(open.error).toBe("In 2026, each employer takes out Social Security tax on at most $184,500 of your wages. Did all of your wages come from one employer?");
      expect(open).toHaveProperty("hint", expect.stringContaining("With one employer, call again with wages of 184500. With several employers, call once for each employer with that employer's wages up to 184500. Give the amounts by employer without adding them."));
      expect(open).not.toHaveProperty("value");
      expect(open).not.toHaveProperty("outputs");
      expect(lines(args.program, open)).toEqual([]);
      const paid = await call(tool, { ...args, facts: { wages: 184500 } });
      expect(paid.value ?? paid.outputs![0].value).toBe(11439);
      expect(lines(args.program, paid)).toEqual([EMPLOYEE_LINE]);
      const later = await call(tool, { ...args, period: "2027", facts: { wages: 250000 } });
      expect(later.value ?? later.outputs![0].value).toBe(15500);
      expect(lines(args.program, later)).toEqual([WAGE_LIMIT_LINE]);
    }
  });

  it("gives the line on the wage limit above each year's own limit, and always before 2024", async () => {
    const program = "us-oasdi-wage-tax", output = "oasdi_wage_tax";
    for (const [period, wages, line] of [
      ["2023", 50000, WAGE_LIMIT_LINE],
      ["2024", 168600, EMPLOYEE_LINE], ["2024", 168600.01, WAGE_LIMIT_LINE],
      ["2025", 176100, EMPLOYEE_LINE], ["2025", 176100.01, WAGE_LIMIT_LINE], ["2025", 184500, WAGE_LIMIT_LINE],
      ["2027", 184500, EMPLOYEE_LINE], ["2027", 184500.01, WAGE_LIMIT_LINE],
    ] as const) {
      for (const tool of [tools.compute, tools.lookup_value]) {
        const paid = await call(tool, { program, output, period, facts: { wages } });
        expect(paid.value ?? paid.outputs![0].value, `${period} ${wages}`).toBeCloseTo(wages * 0.062, 6);
        expect(lines(program, paid), `${period} ${wages}`).toEqual([line]);
      }
    }
  });

  it("asks for the missing details of goods on the schedule", async () => {
    const args = { program: "us-us-tariff-duty", output: "us_tariff_duty", period: "2026-08" };
    const facts = { hts_number: "9506.62.40.40" };
    expect((await call(tools.compute, { ...args, facts })).error).toBe("What did you pay for the goods, in US dollars, and which country were they made in?");
    expect((await call(tools.lookup_value, { ...args, facts: { ...facts, customs_value: 0 } })).error).toBe("Which country were the goods made in?");
    expect((await call(tools.compute, { ...args, facts: { ...facts, country_of_origin: "PK" } })).error).toBe("What did you pay for the goods, in US dollars?");
    expect((await call(tools.lookup_value, { ...args, facts: { ...facts, customs_value: 500, country_of_origin: "PK" } })).value).toBe(50);
  });
});

describe.skipIf(!hasEngine)("a federal tax, on the compiled rules", () => {
  it("keeps the regular tax beside the IRS referrals", async () => {
    const abroad = "Axiom can't calculate yet how much income from abroad or from a US territory is left out of your federal tax. The IRS can tell you what applies to you.";
    const military = "Axiom can't calculate yet how much pay from a combat zone is free of federal tax. The IRS can tell you what applies to you.";
    const replies = [
      ["section_911_amount_excluded_from_gross_income", abroad], ["amount_excluded_from_gross_income_under_section_931", abroad],
      ["income_excluded_from_gross_income_under_section_933", abroad], ["amount_excluded_from_gross_income_by_reason_of_section_112", military],
      ["section_57_a_5_specified_private_activity_bond_interest", MINIMUM_TAX_REPLY],
      ["section_58_a_tax_shelter_farm_loss_adjustment_after_insolvency", MINIMUM_TAX_REPLY], ["alternative_minimum_tax_foreign_tax_credit", MINIMUM_TAX_REPLY],
      ["senior_deduction", REASONS.senior.reply],
    ];
    const facts = { filing_status: 0, age: 70, is_taxpayer: true, adjusted_gross_income: 100000, taxable_income: 43900 };
    const result = await compute(facts, undefined, replies.map(([name]) => name));
    expect(values(result)).toEqual([[headline, 5020]]);
    for (const [name, error] of replies) {
      const refused = await look(name, facts);
      expect(refused).toMatchObject({ kind: "result_withheld", error });
      expect(refused).not.toHaveProperty("value");
      expect(result.extra_outputs_errors).toContainEqual(expect.objectContaining({ name, error }));
    }
  });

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

  /** The app's question, for a calculation and a look-up of the tax. */
  const asksFor = async (facts: Facts) => {
    for (const result of [await compute(facts), await look(headline, facts)]) {
      expect(result, JSON.stringify(facts)).toMatchObject({ error: QUESTION, kind: "taxable_income_missing", program: slug });
      expect(result).not.toHaveProperty("outputs");
      expect(result).not.toHaveProperty("value");
      expect(JSON.stringify(result)).not.toMatch(/\$0(?! included)/);
    }
  };

  it("asks for a taxable income that nobody stated, whatever else was", async () => {
    // Incomes under names that the program has, and that this tax doesn't read.
    for (const name of ["employee_compensation_includible_in_gross_income", "net_earnings_from_self_employment_after_self_employment_tax_deduction", "adjusted_gross_income", "pension_or_annuity_amount"]) await asksFor({ filing_status: 0, [name]: 60000 });
    for (const name of ["qualified_dividend_income", "long_term_capital_gains", "short_term_capital_gains"]) await asksFor({ filing_status: 0, [name]: 100000 });
    for (const facts of [{}, { filing_status: 1 }, { taxable_income: "" }, { taxable_income: true }] as Facts[]) await asksFor(facts);
    // A name that it doesn't have is refused as before, with the closest ones, and so is a year without rules.
    for (const name of ["pension_income", "wages", "taxable_incomes"]) {
      const result = await compute({ filing_status: 0, [name]: 60000 });
      expect(result.error, name).toContain(`unknown input "${name}"`);
      expect(result.kind).toBeUndefined();
    }
    expect(((await compute({ filing_status: 0, taxable_incomes: 60000 })) as { suggestions?: string[] }).suggestions).toContain("taxable_income");
    expect((await call(tools.compute, { program: slug, period: "2025", facts: {} })).error).toMatch(/no (rule|value) in force for 2025/);
  });

  it("takes a stated $0 as one", async () => {
    for (const facts of [{ taxable_income: 0 }, { taxable_income: "0" }, { taxable_income: 0, pension_or_annuity_amount: 9000 }] as Facts[]) {
      expect(values(await compute(facts))).toEqual([[headline, 0]]);
      expect((await look(headline, facts)).value).toBe(0);
    }
  });

  it("gives none of the figures that rest on the taxable income without it", async () => {
    const resting = missing["us-fiit"].taxable_income.filter((name) => !withheld.includes(name));
    expect(resting).toEqual(expect.arrayContaining([headline, "income_tax_main_rates", "capital_gains_tax", "ordinary_taxable_income"]));
    for (const name of resting) {
      expect(await look(name, { filing_status: 0, long_term_capital_gains: 20000 }), name).toMatchObject({ error: QUESTION, kind: "taxable_income_missing" });
      expect(typeof (await look(name, { taxable_income: 43900, long_term_capital_gains: 20000 })).value, name).toBe("number");
    }
    expect(await compute({ long_term_capital_gains: 20000 }, undefined, resting)).toMatchObject({ error: QUESTION });
  });

  it("asks for New York's too, for each of its results", async () => {
    const program = "us-ny-income-tax";
    const input = "ny_pit_pilot_state_taxable_income";
    const lookUp = (output: string, facts: Facts = {}) => call(tools.lookup_value, { program, period: "2026", output, facts });
    const stated = (value: number) => call(tools.compute, { program, period: "2026", facts: { [input]: value } });
    const asked = { error: "What's your New York taxable income for 2026? That's the taxable income on your New York return, after New York's own deductions and exclusions.", kind: "taxable_income_missing", program };
    expect(Object.keys(missing[program])).toEqual([input]);
    // The app puts the question once for each tax, so the assistant asks beside another calculation of it.
    expect((await lookUp(missing[program][input][0])) as object).toHaveProperty("hint", expect.stringContaining("If this answer already has another calculation of this tax, put the question yourself."));
    for (const facts of [{}, { ny_pit_pilot_filing_status_joint_or_surviving_spouse: true }] as Facts[]) expect(await call(tools.compute, { program, period: "2026", facts })).toMatchObject(asked);
    for (const name of missing[program][input]) expect(await lookUp(name), name).toMatchObject(asked);
    expect((await stated(0)).outputs!.map((o) => o.value)).toEqual([0, 0]);
    // By hand, New York Tax Law 601(c)(1)(B)(vii): $586 and 5.4% of what is above $13,900.
    expect((await stated(50000)).outputs!.map((o) => o.value)).toEqual([expect.closeTo(586 + 0.054 * 36100, 2), 50000]);
    // New Hampshire has no income tax to calculate: its rules take no input, and $0 holds for anybody.
    const none = getProgram("us-nh-income-tax")!;
    expect(Object.values(none.inputs).flat()).toEqual([]);
    expect((await call(tools.compute, { program: none.slug, period: "2026" })).outputs![0].value).toBe(0);
  });

  it("gives the results that don't need it, such as the income where the deduction for older people starts to fall", async () => {
    // 26 USC 151(d)(5)(C)(iii).
    const threshold = "senior_deduction_phaseout_threshold";
    const older: Facts = { adjusted_gross_income: 100000, filing_status: 0, taxpayer_is_individual: true, is_taxpayer: true, age: 70, qualified_individual_social_security_number_included_on_return: true };
    expect(await look(threshold, older)).toMatchObject({ value: 75000 });
    sent.length = 0;
    const result = await compute(older, undefined, [threshold, "eitc"]);
    expect(values(result)).toEqual([[headline, null], [threshold, 75000]]);
    expect(result.not_calculated).toMatchObject({ outputs: [headline], missing_inputs: ["taxable_income"], question: QUESTION });
    expect(result.applied!.notes.filter((note) => note.startsWith("WARNING"))).toEqual([]);
    expect(result.extra_outputs_errors).toEqual([expect.objectContaining({ name: "eitc", kind: "result_withheld" })]);
    expect(named({ ...result, extra_outputs_errors: [] })).toEqual([]);
    expect(Object.keys(sent[0].provenance)).not.toContain(headline);
    expect(await look("income_tax_bracket_1_threshold")).toMatchObject({ value: 12400 });
    // A credit asked for in the same call keeps its reply beside the question.
    expect(await compute({}, undefined, ["eitc"])).toMatchObject({ error: QUESTION, extra_outputs_errors: [{ name: "eitc", kind: "result_withheld" }] });
    expect(await compute({})).not.toHaveProperty("extra_outputs_errors");
  });

  it("names the taxable income and the filing status that the calculation read", async () => {
    // By hand, 26 USC 1(j)(2)(A) and (C) with the brackets for 2026 (Rev. Proc. 2025-32, section 4.01):
    // alone 10% of 12,400 + 12% of 38,000 + 22% of 12,400, together 10% of 24,800 + 12% of 38,000.
    const [alone, together] = [0.1 * 12400 + 0.12 * 38000 + 0.22 * 12400, 0.1 * 24800 + 0.12 * 38000].map(Math.round);
    expect([alone, together]).toEqual([8528, 7040]);
    const run = async (facts: Facts) => [
      { toolName: "compute", args: { program: slug }, result: await compute(facts) },
      { toolName: "lookup_value", args: { program: slug }, result: await look(headline, facts) },
    ];
    const [unstated, single, couple] = [await run({ taxable_income: 62800 }), await run({ taxable_income: 62800, filing_status: 0 }), await run({ taxable_income: 62800, filing_status: 1 })];
    expect([unstated, single, couple].map(([{ result }]) => result.outputs![0].value)).toEqual([alone, alone, together]);
    for (const one of [...unstated, ...single]) expect(incomeLine([one])).toBe("This is for a taxable income of $62,800, filing as single.");
    for (const one of couple) expect(incomeLine([one])).toBe("This is for a taxable income of $62,800, filing jointly.");
    expect(incomeLine([unstated[0], couple[0]])).toBe("$8,528 is for a taxable income of $62,800, filing as single. $7,040 is for a taxable income of $62,800, filing jointly.");
    // Another result in the same call: the sentence names the tax.
    const both = await compute({ taxable_income: 62800, filing_status: 1, adjusted_gross_income: 90000 }, undefined, ["senior_deduction_phaseout_threshold"]);
    expect(incomeLine([{ toolName: "compute", args: { program: slug }, result: both }])).toBe("$7,040 is for a taxable income of $62,800, filing jointly.");
    // The rules read whole dollars: 5,800 + 22% of 12,401.
    const [cents] = await run({ taxable_income: 62800.6 });
    expect(cents.result.outputs![0].value).toBe(8528.22);
    expect(incomeLine([cents])).toBe("This is for a taxable income of $62,801, filing as single.");
    // Each status has its own rates, and any other number those for a single person.
    const taxes = await Promise.all([0, 1, 2, 3, 4, 5].map(async (filing_status) => (await look(headline, { taxable_income: 400000, filing_status })).value));
    expect(new Set(taxes.slice(0, 4)).size).toBe(4);
    expect(taxes.slice(4)).toEqual([taxes[1], taxes[0]]);
  });

  it("says that the tax on long-term gains isn't in it, whether or not gains were stated", async () => {
    const tax = async (facts: Facts) => {
      const result = await compute({ filing_status: 0, ...facts });
      expect(plain(creditsLine([{ toolName: "compute", args: { program: slug }, result }])), Object.keys(facts).join()).toBe(LINE);
      return Number(result.outputs![0].value);
    };
    const gains: Facts[] = [{ long_term_capital_gains: 10000 }, { qualified_dividend_income: 10000 }, { long_term_capital_gains: 10000, capital_gains_28_percent_rate_gain: 10000 }, { capital_gains_28_percent_rate_gain: 10000 }, { unrecaptured_section_1250_gain: 10000 }];
    const plainly = await tax({ taxable_income: 30000 });
    for (const each of gains) expect(await tax({ taxable_income: 40000, ...each })).toBeGreaterThan(0);
    // The gains themselves add nothing to it, and a taxable income that holds them is taxed whole.
    expect(await tax({ taxable_income: 40000, long_term_capital_gains: 10000 })).toBe(plainly);
    expect(await tax({ taxable_income: 40000 })).toBeGreaterThan(plainly);
    // Collectibles are in it, at the rates of other income.
    expect(await tax({ taxable_income: 40000, long_term_capital_gains: 10000, capital_gains_28_percent_rate_gain: 10000 })).toBeGreaterThan(plainly);
    expect(creditsLine([{ toolName: "lookup_value", args: { program: slug }, result: await look("income_tax_bracket_1_threshold", SINGLE) }])).toBeNull();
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
  withoutSeniorOnTheList();
  const END = [{ type: "step-finish", finishReason: "stop" }, { type: "finish", finishReason: "stop" }];
  const text = (textDelta: string) => ({ type: "text-delta", textDelta });
  const result = (program: string, value: object, toolName = "compute", facts?: Facts) => [{ type: "tool-result", toolCallId: "x", toolName, args: { program, facts }, result: value }, { type: "step-finish", finishReason: "tool-calls" }];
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

  it("keeps the deferral and tariff replies and the IRS referrals in the answer", async () => {
    const program = "us-il-scretd";
    const deferral = result(program, { kind: "program_paused", program, error: pausedReply(program) });
    expect(await shown([...deferral, text("You can defer $0."), ...END])).toBe(pausedReply(program));
    const tariff = "us-us-tariff-duty";
    const refusal = await call(tools.compute, { program: tariff });
    expect(await shown([...result(tariff, refusal), text("$125"), ...END])).toBe(refusal.error!);
    for (const reason of ["abroad", "military"]) {
      const refused = result(slug, { error: REASONS[reason].reply, kind: "result_withheld", reason }, "lookup_value");
      expect((await shown([...tax, ...refused, text("$5,020"), ...END])).endsWith(REASONS[reason].reply)).toBe(true);
    }
  });

  it("takes out only a line on what was refused", async () => {
    const refusal = (reason: string) => result(slug, { error: REASONS[reason].reply, kind: "result_withheld", reason, program: slug }, "lookup_value");
    const others = ["Your rent in Puerto Rico is $900.", "Your rent abroad is $900.", "Your military pay is $900 a month.", "Your savings are $500."];
    const own: Record<string, string[]> = {
      credits: ["Your EITC is $3,923."], minimum_tax: ["Your alternative minimum tax is $0."], senior: ["**Your senior deduction: $4,500**", "The deduction for people 65 or older is $6,000."],
      abroad: ["You can exclude up to $100,000 of foreign earned income.", "Your $50,000 from Puerto Rico isn't taxed."], military: ["All $900 of your combat pay is tax-free."],
    };
    expect(Object.keys(own).sort()).toEqual(Object.keys(REASONS).sort());
    for (const [reason, lines] of Object.entries(own)) {
      expect(await shown([...refusal(reason), text([...lines, ...others].join("\n")), ...END]), reason).toBe(`${others.join("\n")}\n\n${REASONS[reason].answer}`);
    }
  });

  it("puts the reply on the senior deduction before the question on the taxable income, which says that it's for the tax", async () => {
    const { answer } = REASONS.senior, forTheTax = "Before I calculate your federal income tax: what's your taxable income for 2026? That's your income after deductions.";
    const error = { name: "senior_deduction", kind: "result_withheld", reason: "senior", error: REASONS.senior.reply };
    const open = { error: QUESTION, kind: "taxable_income_missing", program: slug, hint: "h" };
    const together = result(slug, { ...open, extra_outputs_errors: [error] }), asked = result(slug, open), alone = result(slug, error, "lookup_value");
    const wrong = text("Your senior deduction is $4,500.");
    for (const calls of [together, [...alone, ...asked], [...asked, ...alone]]) {
      expect(await shown([...calls, wrong, ...END], "My tax and my senior deduction?")).toBe(`${answer}\n\n${forTheTax}`);
    }
    // The deduction by itself, and the tax by itself.
    expect(await shown([...alone, wrong, ...END])).toBe(answer);
    expect(await shown([...asked, ...END])).toBe(QUESTION);
    // Beside another result, whatever the assistant wrote of the two itself: each stands once.
    const beside = result(slug, { outputs: [{ name: headline, value: null }, { name: "senior_deduction_phaseout_threshold", value: 75000 }], not_calculated: { outputs: [headline], missing_inputs: ["taxable_income"], question: QUESTION, hint: "h" }, extra_outputs_errors: [error], applied: { notes: [], facts_applied: {} } });
    const words = "It gets smaller above $75,000 of income.";
    expect(await shown([...beside, text(words), ...END])).toBe(`${answer}\n\n${forTheTax}\n\n${words}`);
    expect(await shown([...beside, text(`${words}\n\n${answer}`), ...END])).toBe(`${answer}\n\n${forTheTax}\n\n${words}`);
    expect(await shown([...beside, text(`${words}\n\n${QUESTION}`), ...END])).toBe(`${answer}\n\n${words}\n\n${forTheTax}`);
    // Once the tax is there, nothing is asked.
    expect(await shown([...together, ...tax, text("**$5,020**"), ...END])).toBe(`**$5,020**\n\n${BASIS}\n\n${LINKED}\n\n${answer}`);
  });

  it.skipIf(!hasEngine)("keeps the question on gains when another call of the answer gives the regular tax", async () => {
    const gains = "How much did you gain in 2026 on things you'd owned for more than a year, and how much did you get in qualified dividends?";
    const open = result(slug, await compute({ filing_status: 0 }, undefined, ["capital_gains_tax"]));
    const regular = result(slug, await look(headline, { filing_status: 0, taxable_income: 43900 }), "lookup_value");
    const both = result(slug, await compute({ filing_status: 0, taxable_income: 43900, long_term_capital_gains: 0 }, undefined, ["capital_gains_tax"]));
    expect(await shown([...open, ...END])).toBe(`${QUESTION} ${gains}`);
    for (const calls of [[...open, ...regular], [...regular, ...open]]) {
      const answer = await shown([...calls, text("The tax is $5,020."), ...END]);
      expect(answer.startsWith(`${gains}\n\nThe tax is $5,020.`), answer).toBe(true);
      expect(answer).not.toContain(QUESTION);
    }
    // Once the tax on gains is there too, nothing is open.
    expect(await shown([...open, ...regular, ...both, text("The tax is $5,020."), ...END])).not.toContain(gains);
    // Asked again without the gains: the question comes once.
    const again = result(slug, await compute({ filing_status: 0, taxable_income: 43900 }, undefined, ["capital_gains_tax"]));
    expect((await shown([...open, ...again, text("The tax is $5,020."), ...END])).split(gains).length).toBe(2);
  });

  it("settles an earlier tariff refusal for no code or the same digits, keeping other goods separate", async () => {
    const program = "us-us-tariff-duty", duty = { name: "us_tariff_duty", value: 50 };
    const facts = { hts_number: "9506.62.40.40", customs_value: 500, country_of_origin: "PK" };
    const refusal = await call(tools.compute, { program });
    const same = result(program, refusal, "compute", { ...facts, hts_number: "9506624040" });
    const other = result(program, refusal, "compute", { ...facts, hts_number: "6109.10.00.12" });
    for (const paid of [result(program, duty, "lookup_value", facts), result(program, { outputs: [duty] }, "compute", facts)]) {
      expect(await shown([...result(program, refusal), ...paid, text("$50"), ...END])).toBe("$50");
      expect(await shown([...same, ...paid, text("$50"), ...END])).toBe("$50");
      expect(await shown([...other, ...same, ...paid, text("$50"), ...END])).toBe(`${refusal.error}\n\n$50`);
    }
  });

  it("ends with the line under every federal tax, once", async () => {
    const answer = `**$5,020**\n\n${BASIS}\n\n${LINKED}`;
    expect(await shown([...tax, text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    expect(await shown([...tax, ...tax, text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    expect(await shown([...result(slug, { name: headline, value: 5020, ...STATED }, "lookup_value"), text("**$5,020**"), ...END], "My federal income tax?")).toBe(answer);
    // The line says it already, so the reply for the credits doesn't come too.
    expect(await shown([...tax, ...refused, text("**$5,020**"), ...END], "My tax and my child tax credit?")).toBe(answer);
    // The model wrote it itself, with or without the links, also in a chat on SNAP.
    for (const own of [LINKED, LINE, LINE.replaceAll("'", "\u2019")]) {
      expect(await shown([...tax, text(`**$5,020**\n\n${own}`), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${own}\n\n${BASIS}`);
      expect(await shown([...tax, text(`**$5,020**\n\n${BASIS}\n\n${own}`), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${BASIS}\n\n${own}`);
      expect(await shown([...snap, ...tax, text(`**$5,020**\n\n${own}`), ...END], "SNAP and my federal income tax?")).toBe(`**$5,020**\n\n${own}\n\n${SNAP_LINE}\n\n${NAMED}`);
    }
    expect(await shown([...payroll, text("**$3,720**"), ...END], "My Social Security tax?")).toBe(`**$3,720**\n\n${EMPLOYEE_LINE}`);
  });

  it("is the same line whatever was stated, and says nothing of gains once the same calculation gave their own tax too", () => {
    const run = (value: number | null, facts: object, ...more: object[]) => ({ toolName: "compute", args: { program: slug }, result: { outputs: [{ name: headline, value }, ...more], applied: { notes: [], facts_applied: facts } } });
    const lookedUp = (value: number | null, facts: object) => ({ toolName: "lookup_value", args: { program: slug }, result: { name: "capital_gains_tax", value, applied: { notes: [], facts_applied: facts } } });
    const line = (...outcomes: object[]) => plain(creditsLine(outcomes as Parameters<typeof creditsLine>[0]));
    const GAIN = { taxable_income: 60000, long_term_capital_gains: 30000 };
    const [without, gains, both, taxed] = [run(8000, { taxable_income: 60000 }), run(0, GAIN), run(8000, { taxable_income: 60000, qualified_dividend_income: 500 }), run(8000, GAIN, { name: "capital_gains_tax", value: 4500 })];
    for (const some of [[without], [gains], [both], [gains, without], [without, lookedUp(null, GAIN)], [without, lookedUp(0, { taxable_income: 60000 })]]) expect(line(...some)).toBe(LINE);
    expect(line(gains, lookedUp(null, GAIN))).toBe(LINE);
    // With the tax on the gains of another calculation it fits both: another income, another status or other gains, or none.
    const SOME = LINE.replace(/^.*?tax can be different\./, "These amounts are before credits, and the alternative minimum tax isn't in them. The tax at the lower rates on long-term capital gains and qualified dividends isn't in all of them.").replace("can reduce it", "can reduce the tax");
    const part = run(0, GAIN, { name: "main_capital_gains_tax", value: 1500 });
    for (const some of [[taxed, without], [without, taxed], [part], [without, gains, taxed], [both, lookedUp(4500, GAIN)], [gains, lookedUp(0, { ...GAIN, taxable_income: 20000 })], [gains, lookedUp(4500, { ...GAIN, filing_status: 1 })], [gains, lookedUp(1500, { ...GAIN, long_term_capital_gains: 10000 })]]) expect(line(...some)).toBe(SOME);
    const NO_GAINS = LINE.replace(/^.*?tax can be different\./, "This is the tax before credits, and the alternative minimum tax isn't in it.");
    for (const some of [[taxed], [gains, taxed], [gains, lookedUp(4500, { ...GAIN, filing_status: "0" })], [lookedUp(0, GAIN), gains]]) expect(line(...some)).toBe(NO_GAINS);
    expect(line(lookedUp(4500, GAIN))).toBeNull();
    // Nor does it stand beside a tax without a stated taxable income, or without an amount.
    expect(line(run(0, { long_term_capital_gains: 100000 }))).toBeNull();
    expect(line(run(null, GAIN))).toBeNull();
  });

  const lookedUp = (name: string, value: unknown, facts_applied: object) => result(slug, { name, value, applied: { notes: [], facts_applied } }, "lookup_value");

  it("keeps both dollar labels in the displayed dividend comparison", async () => {
    const facts = { filing_status: 0, taxable_income: 150000, qualified_dividend_income: 10000 };
    const alone = lookedUp("capital_gains_tax", 1500, facts);
    const both = lookedUp("capital_gains_tax", 3000, { ...facts, long_term_capital_gains: 10000 });
    const answer = await shown([...alone, ...both, text("$1,500 or $3,000"), ...END], "What if I also had a gain?");
    expect(answer).toContain("The $1,500 calculation counts no gains");
    expect(answer).toContain("The $3,000 calculation counts the $10,000 as a gain");
  });

  it("explains a short-term gain beside a zero tax", async () => {
    const gain = lookedUp("capital_gains_tax", 0, { taxable_income: 150000, short_term_capital_gains: 10000 });
    expect(await shown([...gain, text("$0"), ...END])).toBe("$0\n\nThis is for a taxable income of $150,000, filing as single.\n\nThere's no separate tax on a gain from something you'd owned for a year or less. It's taxed like wages, as part of your taxable income.");
  });

  it("stands under every tax, and not under another figure", async () => {
    const under = (words: string, basis: string, credits = true) => [words, `This is for a taxable income of ${basis}.`, ...(credits ? [LINKED] : [])].join("\n\n");
    for (const [filing_status, words] of [[undefined, "as single"], [0, "as single"], [1, "jointly"], ["1", "jointly"], [2, "separately"], [3, "as head of household"], [4, "as a surviving spouse"], [5, "as single"]] as const) {
      const facts = { taxable_income: 43900, ...(filing_status !== undefined && { filing_status }) };
      expect(await shown([...lookedUp(headline, 5020, facts), text("**$5,020**"), ...END], "My federal income tax?"), String(filing_status)).toBe(under("**$5,020**", `$43,900, filing ${words}`));
    }
    expect(await shown([...lookedUp(headline, 0, { taxable_income: 0 }), text("**$0**"), ...END], "My federal income tax?")).toBe(under("**$0**", "$0, filing as single"));
    // In other words than the amount, too.
    for (const words of ["**About $5,000**", "Around $418 a month", "Unos $5,000 de impuestos"]) expect(await shown([...tax, text(words), ...END], "My federal income tax?")).toBe(under(words, "$43,900, filing as single"));
    // The tax on gains alone has the sentence, and the line on the tax before credits doesn't fit it.
    for (const name of ["capital_gains_tax", "main_capital_gains_tax"]) {
      const line = name === "capital_gains_tax" ? "\n\nIt counts the $30,000 as a gain on things you'd owned for more than a year, with no losses and no dividends, and nothing from collectibles or from depreciation on a building." : "";
      expect(await shown([...lookedUp(name, 1500, { taxable_income: 60000, long_term_capital_gains: 30000 }), text("**$1,500**"), ...END], "The tax on my gains?")).toBe(under("**$1,500**", "$60,000, filing as single", false) + line);
    }
    for (const name of ["income_tax_bracket_1_threshold", "ordinary_taxable_income"]) expect(await shown([...lookedUp(name, 12400, STATED.applied.facts_applied), text("It's $12,400."), ...END], "Where does the first bracket end?")).toBe("It's $12,400.");
    // Beside another result it names the amount, so that it can't be read as being about that one: the tax at the ordinary rates and the one on gains, unless that's $0.
    const GAIN = { taxable_income: 80000, long_term_capital_gains: 30000 };
    const three = result(slug, { outputs: [{ name: headline, value: 5752 }, { name: "senior_deduction", value: 4350 }, { name: "capital_gains_tax", value: 4500 }], applied: { notes: [], facts_applied: GAIN } });
    const BOTH = "$5,752 and $4,500 are for a taxable income of $80,000, filing as single.";
    expect(await shown([...three, text("**$10,252**"), ...END], "My tax and my senior deduction?")).toContain(`**$10,252**\n\n${BOTH}\n\nThis is the tax before credits,`);
    // In two calls too, and without a $0 beside another amount.
    const alone = [...lookedUp(headline, 5752, GAIN), ...lookedUp("capital_gains_tax", 4500, GAIN)];
    expect(await shown([...snap, ...alone, text("$298 and $10,252"), ...END], "SNAP and my tax?")).toContain(BOTH);
    const low = { taxable_income: 40000, long_term_capital_gains: 10000 };
    expect(await shown([...snap, ...lookedUp(headline, 3352, low), ...lookedUp("capital_gains_tax", 0, low), text("$298 and $3,352"), ...END], "SNAP and my tax?")).toContain("\n\n$3,352 is for a taxable income of $40,000, filing as single.");
    const all = { taxable_income: 60000, long_term_capital_gains: 60000 };
    expect(await shown([...snap, ...lookedUp(headline, 0, all), ...lookedUp("capital_gains_tax", 1583, all), text("$298 and $1,583"), ...END], "SNAP and my tax?")).toContain("\n\n$1,583 is for a taxable income of $60,000, filing as single.");
    // Beside the same income without gains there are three amounts, and "This is" doesn't fit them.
    expect(await shown([...alone, ...lookedUp(headline, 12312, { taxable_income: 80000 }), text("$10,252 or $12,312"), ...END], "My tax with and without gains?"))
      .toContain("$10,252 or $12,312\n\n$5,752, $4,500 and $12,312 are for a taxable income of $80,000, filing as single.\n\nThese amounts are before credits,");
    const none = result(slug, { outputs: [{ name: headline, value: 5020 }, { name: "senior_deduction", value: 4500 }, { name: "capital_gains_tax", value: 0 }], ...STATED });
    expect(await shown([...none, text("**$5,020**"), ...END], "My tax and my senior deduction?")).toBe(`**$5,020**\n\n${NAMED}\n\n${LINKED}`);
    const both = result(slug, { outputs: [{ name: headline, value: 5020 }, { name: "senior_deduction", value: 4500 }], ...STATED });
    for (const words of ["$5,020, with a deduction of $4,500", "About $5,000 in tax, with a deduction of $4,500", "About $418 a month in tax. Your deduction is $4,500."]) expect(await shown([...both, text(words), ...END], "My tax and my senior deduction?"), words).toBe(`${words}\n\n${NAMED}\n\n${LINKED}`);
    expect(await shown([...snap, ...tax, text("SNAP is $298 a month, and the tax is $5,020."), ...END], "SNAP and my federal income tax?")).toBe(`SNAP is $298 a month, and the tax is $5,020.\n\n${SNAP_LINE}\n\n${NAMED}\n\n${LINKED}`);
  });

  it("gives each of several taxes in an answer its own sentence", async () => {
    const facts = (taxable_income: number, filing_status = 0) => ({ taxable_income, filing_status });
    const [less, more, couple] = [lookedUp(headline, 5020, facts(43900)), lookedUp(headline, 8528, facts(62800)), lookedUp(headline, 7040, facts(62800, 1))];
    const [LESS, MORE, COUPLE] = ["$5,020 is for a taxable income of $43,900, filing as single.", "$8,528 is for a taxable income of $62,800, filing as single.", "$7,040 is for a taxable income of $62,800, filing jointly."];
    const under = async (words: string, ...parts: object[]) => (await shown([...parts, text(words), ...END], "My federal income tax on $43,900 and on $62,800?")).slice(words.length + 2);
    expect(await under("**$5,020**, and $8,528 with the raise", ...less, ...more)).toBe(`${LESS} ${MORE}\n\n${LINKED}`);
    expect(await under("About $8,500 alone, $7,000 together", ...more, ...couple)).toBe(`${MORE} ${COUPLE}\n\n${LINKED}`);
    // The same call twice is one, and two taxes on the same income share a sentence.
    expect(await under("**$8,528**", ...more, ...more)).toBe(`This is for a taxable income of $62,800, filing as single.\n\n${LINKED}`);
    const gains = lookedUp("capital_gains_tax", 1500, facts(62800));
    expect(await under("$8,528 and $1,500", ...more, ...gains)).toBe(`This is for a taxable income of $62,800, filing as single.\n\n${LINKED}`);
    expect(await under("$8,528 and $1,500, or $7,040", ...more, ...gains, ...couple)).toBe(`$8,528 and $1,500 are for a taxable income of $62,800, filing as single. ${COUPLE}\n\n${LINKED}`);
  });

  it("asks for the taxable income in the app's words, and says nothing under the question", async () => {
    const asked = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug });
    const ask = "My federal tax on a pension of $60,000?";
    for (const words of ["**$0**", "You owe nothing.", "I need your taxable income.", ""]) expect(await shown([...asked, text(words), ...END], ask), words).toBe(QUESTION);
    // Once a call of the answer gave the tax, before or after, there's nothing to ask.
    for (const parts of [[...asked, ...tax], [...tax, ...asked]]) expect(await shown([...parts, text("**$5,020**"), ...END], ask)).toBe(`**$5,020**\n\n${BASIS}\n\n${LINKED}`);
    // An earlier answer's tax doesn't take the question away.
    expect(await shown([...asked, text("**$0**"), ...END], "My federal tax on $43,900?", `**$5,020**\n\n${BASIS}`, "And on a pension of $60,000?")).toBe(QUESTION);
    // A credit that a tool refused keeps its reply under the question, and another program its result.
    const extra = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug, extra_outputs_errors: [{ name: "eitc", kind: "result_withheld", reason: "credits", error: CREDITS_REPLY }] });
    for (const parts of [[...asked, ...refused], extra]) expect(await shown([...parts, text("**$0**"), ...END], "My tax and my earned income credit?")).toBe(`${QUESTION}\n\n${CREDITS_ANSWER}`);
    expect(await shown([...payroll, ...asked, text("Social Security tax: **$3,720**"), ...END], "My Social Security tax and my income tax?")).toBe(`${QUESTION}\n\nSocial Security tax: **$3,720**\n\n${EMPLOYEE_LINE}`);
    expect(await shown([...snap, ...asked, text("SNAP: **$298**"), ...END], "SNAP and my income tax?")).toBe(`${QUESTION}\n\nSNAP: **$298**\n\n${SNAP_LINE}`);
  });

  it.skipIf(!hasEngine)("keeps the age question beside income tax until the deduction is calculated", async () => {
    const facts = { adjusted_gross_income: 100000, filing_status: 0 };
    const open = await look("senior_deduction", facts);
    const asked = result(slug, open, "lookup_value");
    expect(await shown([...tax, ...asked, text("$5,020"), ...END])).toContain("How old will you be at the end of 2026?");
    const given = result(slug, await compute({ ...facts, age: 70 }, undefined, ["senior_deduction"]));
    expect(await shown([...asked, ...given, text("$4,500"), ...END])).toBe("$4,500");
  });

  it("asks beside a result when the same call also requests the tax", async () => {
    const both = result(slug, { outputs: [{ name: headline, value: null }, { name: "senior_deduction", value: 4500 }], not_calculated: { outputs: [headline], missing_inputs: ["taxable_income"], question: QUESTION, hint: "h" }, applied: { notes: [], facts_applied: { adjusted_gross_income: 100000 } } });
    const words = "The deduction is **$4,500**.";
    for (const ask of ["How much will I owe the IRS at 70?", "Will I get a refund this year? I'm 70.", "Am I taxed on my pension of $60,000, and how much?", "\u00bfCu\u00e1nto pago de impuestos con 70 a\u00f1os?"]) {
      expect(await shown([...both, text(words), ...END], ask), ask).toBe(`${QUESTION}\n\n${words}`);
    }
    expect(await shown([...both, ...tax, text(`${words} The tax is $5,020.`), ...END], "My federal income tax and my senior deduction?")).toBe(`${words} The tax is $5,020.\n\n${NAMED}\n\n${LINKED}`);
    // Another figure of the program doesn't answer the question, with an income or without.
    const asked = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug });
    for (const bracket of [{}, { taxable_income: 43900 }].map((facts) => lookedUp("income_tax_bracket_1_threshold", 12400, facts))) for (const parts of [[...bracket, ...asked], [...asked, ...bracket], [...both, ...bracket]]) expect(await shown([...parts, text("The first bracket ends at $12,400."), ...END], "My federal income tax?")).toBe(`${QUESTION}\n\nThe first bracket ends at $12,400.`);
    // The deduction looked up by itself has no question.
    const deduction = await shown([...result(slug, { outputs: [{ name: "senior_deduction", value: 4500 }] }), text(words), ...END], "How much is my senior deduction?");
    expect(deduction).toBe(words);
    expect(await shown([...lookedUp("senior_deduction", 4500, { adjusted_gross_income: 100000 }), text(words), ...END])).toBe(words);
  });

  it("asks for New York's own taxable income", async () => {
    const NEW_YORK = "What's your New York taxable income for 2026? That's the taxable income on your New York return, after New York's own deductions and exclusions.";
    const program = "us-ny-income-tax";
    const asked = result(program, { error: NEW_YORK, kind: "taxable_income_missing", program });
    const given = result(program, { outputs: [{ name: "ny_pit_pilot_main_income_tax", value: 2500 }], applied: { notes: [], facts_applied: { ny_pit_pilot_state_taxable_income: 50000 } } });
    expect(await shown([...asked, text("**$0**"), ...END], "My New York income tax?")).toBe(NEW_YORK);
    for (const parts of [[...asked, ...given], [...given, ...asked]]) expect(await shown([...parts, text("**$2,500**"), ...END], "My New York income tax?")).toBe("**$2,500**\n\nThis is for a New York taxable income of $50,000, filing as single or married filing separately.");
    // Each tax waits for its own.
    const federal = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug });
    expect(await shown([...federal, ...asked, text("**$0**"), ...END], "My income taxes in New York?")).toBe(`${NEW_YORK}\n\n${QUESTION}`);
    expect(await shown([...tax, ...asked, text("The federal tax is $5,020."), ...END], "My income taxes in New York?")).toBe(`${NEW_YORK}\n\nThe federal tax is $5,020.\n\n${BASIS}\n\n${LINKED}`);
  });

  it("asks nothing for a program that isn't there, whatever its name", async () => {
    for (const program of ["constructor", "toString", "no-such-program"]) {
      expect(await shown([...result(program, { error: "Unknown program", name: "x" }), text("I don't know that program."), ...END], "My tax?"), program).toBe("I don't know that program.");
    }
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
      expect(await shown([...parts, text(answer), ...END], question), question).toBe(parts.includes(snap[0]) ? `${answer}\n\n${SNAP_LINE}` : parts.includes(payroll[0]) ? `${answer}\n\n${EMPLOYEE_LINE}` : answer);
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
    expect(await shown([...payroll, ...refused, text("**$3,720**"), ...END], "Social Security tax on $60,000 and my EITC?")).toBe(`**$3,720**\n\n${EMPLOYEE_LINE}\n\n${CREDITS_ANSWER}`);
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
      expect(await shown([...parts, text("**$5,020** without the alternative minimum tax"), ...END], question)).toBe(`**$5,020** without the alternative minimum tax\n\n${BASIS}\n\n${LINKED}`);
    }
    const extra = result(slug, { outputs: [{ name: headline, value: 5020 }], ...STATED, extra_outputs_errors: [{ name: "alternative_minimum_tax", kind: "result_withheld", reason: "minimum_tax", error: MINIMUM_TAX_REPLY }] });
    expect(await shown([...extra, text("**$5,020**"), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${BASIS}\n\n${LINKED}`);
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

  it("keeps amounts mentioning travel or military pay, but removes repeated credit amounts", () => {
    const words = "While you're abroad for a week, SNAP stays at $298.\nYour military pay is $900.";
    const old = { role: "assistant", content: `${words}\nYour tax is $5,020.`, toolInvocations: [{ toolName: "compute", args: { program: slug }, result: EARLIER }] };
    const { messages } = withoutPausedResults([user("My tax?"), old, user("And SNAP?"), { role: "assistant", content: `${words}\nYour EITC is $3,923.` }]);
    expect(messages[1].content).toBe(`${words}\nYour tax is $5,020.`);
    expect(messages[3].content).toBe(words);
  });

  it("loses only the lines on what each turn's results were for", () => {
    const facts = { filing_status: 0, age: 66, is_taxpayer: true, adjusted_gross_income: 100000 };
    const turn = (output: string, value: unknown, content: string) => ({ role: "assistant", content, toolInvocations: [{ toolCallId: "a", toolName: "lookup_value", args: { program: slug, period: "2026", output, facts }, result: { program: slug, name: output, value } }] }) as unknown as CoreMessage;
    const others = "Your rent abroad was $900.\nYour military pay is $900.\nThe EITC doesn't read your rent.";
    for (const [output, value, line, reason] of [
      ["senior_deduction", 4500, "Your senior deduction is $4,500.", "senior"], ["senior_deduction_eligible", "holds", "Yes, you qualify for the senior deduction.", "senior"],
      ["section_911_amount_excluded_from_gross_income", 100000, "$100,000 of your foreign income is left out of your tax.", "abroad"],
      ["amount_excluded_from_gross_income_by_reason_of_section_112", 900, "Your combat pay of $900 is tax-free.", "military"],
    ] as const) {
      const [one, alone, , later] = withoutPausedResults([turn(output, value, `${line}\n${others}`), turn(output, value, line), user("And now?"), { role: "assistant", content: `Your senior deduction is $4,500.\n${others}` } as CoreMessage]).messages;
      expect(one, line).toMatchObject({ content: others, toolInvocations: [{ result: { kind: "result_withheld", reason } }] });
      expect(alone.content).toBe(REASONS[reason].answer);
      // Another turn that repeats the deduction's amount loses that line only.
      expect(later.content).toBe(others);
    }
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
