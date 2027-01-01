/** The results inside a program that the chatbot doesn't give: what the list
 *  holds, what the tools, the pages and the prompt show without them, and what the
 *  app writes itself. */
import type { CoreMessage } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";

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
import { computeProgram, type Facts, type MemberSpec, type ShapedResult } from "./request-builder";
import type { ChatTurn } from "./snap-household";
import { createTools, type ProvenanceAnnotation } from "./tools";
import {
  CREDITS_ANSWER, CREDITS_REPLY, creditsLine, incomeLine, MINIMUM_TAX_REPLY, NO_LONGER_GIVEN, REASONS, SHORT_REPLIES, shownProgram, WITHHELD_RESULTS, withheldFor, withoutWithheld,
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
/** Seniors in Illinois can defer a part of their property tax: the program's own main result. */
const [illinois, DEFERRAL] = [getProgram("us-il-scretd")!, "il_scretd_deferral_amount"];
const THRESHOLD = "senior_deduction_phaseout_threshold";
const ILLINOIS_NOTE =
  "When checking the application requirements, Axiom takes eligibility for the senior assessment freeze as proof that you'll be 65 by June 1 and that you've owned and lived in an Illinois home for the last three years. Ask your county collector whether they accept it.";
/** What sections 911, 931, 933 and 112 leave out of the tax, by itself and in what rests on it. */
const ABROAD = [
  "foreign_earned_income_excluded_from_gross_income", "housing_cost_amount_excluded_from_gross_income", "section_911_amount_excluded_from_gross_income", "section_911_amount_exempt_from_taxation",
  "amount_excluded_from_gross_income_under_section_931",
  "entire_year_puerto_rico_source_income_excluded", "change_year_puerto_rico_source_income_excluded", "income_excluded_from_gross_income_under_section_933",
  "section_933_disallowed_deductions_other_than_section_151", "section_933_disallowed_credits",
];
const MILITARY = ["amount_excluded_from_gross_income_by_reason_of_section_112"];
/** The other results of these sections read none of those amounts, and are given. */
const STILL_GIVEN = [
  "possession_is_specified_possession",
  "section_931_disallowed_deductions_excluding_section_151", "deductions_other_than_section_151_allowed_after_section_931",
  "section_931_disallowed_credits", "credits_allowed_after_section_931",
];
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
    expect(Object.keys(WITHHELD_RESULTS)).toEqual([slug, illinois.slug]);
    expect(fiit.outputs.map((o) => o.name)).toEqual(expect.arrayContaining(withheld));
    expect(Object.values(fiit.inputs).flat().map((slot) => slot.name)).toEqual(expect.arrayContaining([...inputs, ...headline_inputs]));
    expect(Object.values(WITHHELD_RESULTS).flatMap((entry) => Object.keys(entry.reasons))).toEqual([REASONS, SHORT_REPLIES].flatMap((one) => Object.keys(one)));
    expect(reasons.credits.outputs).toEqual(expect.arrayContaining(["eitc", "ctc_after_advance_payments", "income_tax_before_refundable_credits"]));
    expect(reasons.minimum_tax.outputs).toEqual(expect.arrayContaining(["alternative_minimum_tax", "income_tax_before_credits"]));
    expect(reasons.senior.outputs).toEqual(["senior_deduction", "senior_deduction_amount_per_qualified_individual", "senior_deduction_eligible", "senior_deduction_modified_adjusted_gross_income", "senior_deduction_qualified_individual"]);
    expect([...reasons.abroad.outputs].sort()).toEqual([...ABROAD].sort());
    expect(reasons.military.outputs).toEqual(MILITARY);
    // A new result of these sections has to go in one of the two lists above.
    const sections = fiit.outputs.filter((o) => /^us:statutes\/26\/(911\/a|931|933|112)#/.test(o.id ?? "")).map((o) => o.name);
    expect(sections.sort()).toEqual([...ABROAD, ...MILITARY, ...STILL_GIVEN].sort());
    expect(STILL_GIVEN.filter((name) => withheld.includes(name))).toEqual([]);
    expect(withheld).not.toContain(THRESHOLD);
    expect(new Set(withheld).size).toBe(withheld.length);
    expect(withheld).not.toContain(headline);
    expect(inputs.filter((name) => headline_inputs.includes(name))).toEqual([]);
    expect(fiit.primary_output).toBe(headline);
    // In Illinois it's the headline, and nothing else.
    const deferral = WITHHELD_RESULTS[illinois.slug];
    expect(deferral.reasons.property_tax_deferral.outputs).toEqual([DEFERRAL]);
    expect(illinois.primary_output).toBe(DEFERRAL);
    expect(Object.values(illinois.inputs).flat().map((slot) => slot.name)).toEqual(expect.arrayContaining(deferral.inputs));
  });

  // Fails when a release adds a result that rests on one of these: `bun run withheld-results` rewrites the list.
  it.skipIf(!hasEngine || hostedOnly(Object.keys(WITHHELD_RESULTS)))("holds exactly what rests on them in the compiled rules", () => {
    expect(compiledRules(slug).length).toBeGreaterThan(100);
    for (const [program, entry] of Object.entries(WITHHELD_RESULTS)) expect(entry, program).toEqual(withheldBy(program, entry));
  });

  it("leaves every other program as it is", () => {
    for (const program of getCatalog().programs.filter((p) => !WITHHELD_RESULTS[p.slug])) {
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
      for (const output of [name, id!]) expect(await look(output), output).toMatchObject({ kind: "result_withheld", program: slug, reason, error: REASONS[reason]?.reply ?? SHORT_REPLIES[reason] });
    }
    expect(await look("eitc")).toMatchObject({ error: CREDITS_REPLY });
    expect(await look("alternative_minimum_tax")).toMatchObject({ error: MINIMUM_TAX_REPLY });
    for (const output of [DEFERRAL, illinois.outputs.find((o) => o.name === DEFERRAL)!.id!]) expect(await call(tools.lookup_value, { program: illinois.slug, output })).toMatchObject({ kind: "result_withheld", reason: "property_tax_deferral", error: SHORT_REPLIES.property_tax_deferral });
    // It's all that a calculation for this program gives, unless something was asked for besides.
    for (const extra_outputs of [undefined, [], [DEFERRAL], ["no_such_result"]]) {
      const refused = await call(tools.compute, { program: illinois.slug, facts: { household_income: 45000 }, extra_outputs });
      expect(refused).toMatchObject({ kind: "result_withheld", reason: "property_tax_deferral", error: SHORT_REPLIES.property_tax_deferral });
      expect(refused.extra_outputs_errors?.length ?? 0).toBe(extra_outputs?.length ?? 0);
    }
    expect(runCompiled).not.toHaveBeenCalled();
    // The counter counts: any other result does reach the engine, whether or not one is there.
    await look(headline, SINGLE).catch(() => null);
    expect(runCompiled).toHaveBeenCalledTimes(1);
  });

  it("describe the program, list it and find its rules without them", async () => {
    const described = describeProgramPayload(fiit);
    expect(described).toMatchObject({ not_available: [CREDITS_REPLY, MINIMUM_TAX_REPLY, SHORT_REPLIES.senior, SHORT_REPLIES.abroad, SHORT_REPLIES.military] });
    expect(named(described)).toEqual([]);
    for (const name of inputs) expect(JSON.stringify(described)).not.toMatch(new RegExp(`\\b${name}\\b`));
    const listed = (await call(tools.list_programs, { search: "earned income credit maximum" })) as { programs: Array<{ slug: string }>; search_matches: Array<{ program: string; name: string; not_available?: true }> };
    expect(named(listed.programs.find((p) => p.slug === slug))).toEqual([]);
    const matches = listed.search_matches.filter((m) => m.program === slug);
    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) expect(match.not_available === true, match.name).toBe(withheld.includes(match.name));
    // Illinois's program is there with its other results.
    const deferral = describeProgramPayload(illinois);
    expect(deferral).toMatchObject({ not_available: [SHORT_REPLIES.property_tax_deferral], published_outputs: [], disclosures: [ILLINOIS_NOTE], total_outputs: illinois.outputs.length - 1 });
    expect(deferral.description).toBe("Deterministic composition for us-il/scretd at 2026. Corpus: unversioned corpus.");
  });

  it("name the right office for each of these results, and no amount", async () => {
    // Written out here, so that a changed reply or a result in the wrong group is seen.
    const expected: Array<[reply: string, program: string, outputs: string[]]> = [
      ["Axiom can't calculate the senior deduction yet. The IRS can tell you whether you qualify and for how much.", slug, [
        "senior_deduction", "senior_deduction_amount_per_qualified_individual", "senior_deduction_eligible", "senior_deduction_modified_adjusted_gross_income", "senior_deduction_qualified_individual",
      ]],
      ["Axiom can't calculate the alternative minimum tax yet. The IRS can tell you whether you owe it.", slug, [
        "alternative_minimum_tax_foreign_tax_credit", "no_other_section_57_preference", "section_57_a_5_specified_private_activity_bond_interest", "section_58_a_tax_shelter_farm_loss_adjustment_after_insolvency",
        "section_58_b_passive_activity_loss_adjustment_after_insolvency", "section_58_completed_loss_domain_is_satisfied", "section_59_completed_special_rule_domain_is_satisfied", "section_59_e_qualified_expenditure_adjustment",
        "section_59_g_tax_benefit_rule_adjustment", "section_59_h_limitation_coordination_adjustment", "section_59_j_kiddie_exemption_limit_applies",
      ]],
      ["Axiom can't calculate yet how much income from abroad or from a US territory is left out of your federal tax. The IRS can tell you what applies to you.", slug, ABROAD],
      ["Axiom can't calculate yet how much pay from a combat zone is free of federal tax. The IRS can tell you what applies to you.", slug, MILITARY],
      ["Axiom can't calculate yet how much property tax you can defer in Illinois: that also depends on the money in a State fund. Your county collector can tell you how much you can defer.", illinois.slug, [DEFERRAL]],
    ];
    for (const [reply, program, outputs] of expected) for (const output of outputs) {
      expect(await call(tools.lookup_value, { program, output, facts: {} }), output).toMatchObject({ kind: "result_withheld", error: reply });
      expect(reply, output).not.toMatch(/[$\d]/);
    }
    // Every result outside the credits and the minimum tax itself is among them.
    const all = Object.values(WITHHELD_RESULTS).flatMap((entry) => Object.entries(entry.reasons).filter(([reason]) => !REASONS[reason]).flatMap(([, { outputs }]) => outputs));
    expect(expected.flatMap(([, , outputs]) => outputs).sort()).toEqual(all.sort());
    expect(Object.values(SHORT_REPLIES).sort()).toEqual(expected.map(([reply]) => reply).sort());
  });

  it.skipIf(!hasEngine)("say which territories section 931 names, and what it leaves of deductions and credits", async () => {
    for (const place of ["guam", "american_samoa", "northern_mariana_islands"]) expect(await look("possession_is_specified_possession", { [`possession_is_${place}`]: true }), place).toMatchObject({ value: "holds" });
    // 26 USC 931(b): without what belongs to the income that is left out.
    const deductions = { deductions_other_than_section_151_before_section_931_denial: 5000, deductions_properly_allocable_or_chargeable_to_amounts_excluded_under_section_931: 2000 };
    const credits = { credits_before_section_931_denial: 1000, credits_properly_allocable_or_chargeable_to_amounts_excluded_under_section_931: 300 };
    for (const [output, facts, value] of [
      ["section_931_disallowed_deductions_excluding_section_151", deductions, 2000], ["deductions_other_than_section_151_allowed_after_section_931", deductions, 3000],
      ["section_931_disallowed_credits", credits, 300], ["credits_allowed_after_section_931", credits, 700],
    ] as const) expect(await look(output, facts), output).toMatchObject({ value });
  });

  it.skipIf(!hasEngine)("say beside Illinois's application requirements that the collector decides on the proof", async () => {
    // 320 ILCS 30/3: the assessment freeze in place of the age and the three years.
    const facts = Object.fromEntries([
      "application_on_or_before_march_1", "application_filed_with_appropriate_collector_or_designated_official", "application_on_department_prescribed_form_furnished_by_collector", "application_specifies_deferral_scope_and_amount_if_partial",
      "property_has_separate_assessed_valuation", "taxpayer_eligible_for_low_income_senior_citizens_assessment_freeze_homestead_exemption", "taxpayer_occupies_property_as_residence",
      "property_is_land_and_buildings_or_covered_dwelling_unit", "property_not_disqualified_by_trust_rule", "taxpayer_or_taxpayer_and_spouse_own_or_are_purchasing_property_in_fee_simple_under_recorded_instrument",
    ].map((name) => [name, true]));
    const output = "application_requirements_satisfied";
    for (const [freeze, value] of [[true, "holds"], [false, "not_holds"]] as const) {
      const sent = { ...facts, taxpayer_eligible_for_low_income_senior_citizens_assessment_freeze_homestead_exemption: freeze };
      const looked = await call(tools.lookup_value, { program: illinois.slug, output, facts: sent });
      expect([looked.value, looked.applied!.disclosures]).toEqual([value, [ILLINOIS_NOTE]]);
      const computed = await call(tools.compute, { program: illinois.slug, facts: sent, extra_outputs: [output] });
      expect([values(computed), computed.applied!.disclosures]).toEqual([[[output, value]], [ILLINOIS_NOTE]]);
    }
  });

  it.skipIf(!hasEngine)("give the other results of a program whose main one isn't given", async () => {
    const facts = { household_income: 45000, taxpayer_will_be_65_or_older_by_june_1_of_tax_deferral_year: true, taxpayer_certifies_owned_and_occupied_property_or_other_qualifying_property_in_state_for_at_least_last_3_years_except_temporary_nursing_or_sheltered_care_home_residence: true };
    const others = illinois.outputs.map((o) => o.name).filter((name) => name !== DEFERRAL);
    for (const output of others) {
      const looked = await call(tools.lookup_value, { program: illinois.slug, output, facts });
      expect(looked, output).toMatchObject({ name: output });
      expect(looked.value ?? null, output).not.toBeNull();
      const computed = await call(tools.compute, { program: illinois.slug, facts, extra_outputs: [output] });
      expect(values(computed), output).toEqual([[output, looked.value]]);
      expect(computed.extra_outputs_errors).toEqual([expect.objectContaining({ name: DEFERRAL, kind: "result_withheld", reason: "property_tax_deferral" })]);
      const { extra_outputs_errors, primary_output, ...rest } = computed;
      expect([extra_outputs_errors!.length, primary_output]).toEqual([1, DEFERRAL]);
      expect(JSON.stringify(rest)).not.toContain(DEFERRAL);
      // It isn't calculated either.
      expect(JSON.stringify(vi.mocked(runCompiled).mock.calls.at(-1))).toContain(output);
      expect(JSON.stringify(vi.mocked(runCompiled).mock.calls.at(-1))).not.toContain(DEFERRAL);
    }
  });

  it("name none of them in the prompt or before a question", () => {
    const prompt = buildSystemPrompt();
    for (const reply of [...Object.values(REASONS).map((one) => one.reply), ...Object.values(SHORT_REPLIES)]) expect(prompt).toContain(reply);
    // Only what the assistant looks up once, to be refused.
    expect(named(prompt).sort()).toEqual(["alternative_minimum_tax", "amount_excluded_from_gross_income_by_reason_of_section_112", "ctc_after_advance_payments", "eitc", "section_911_amount_excluded_from_gross_income", "senior_deduction"]);
    expect(prompt).toContain(NO_LONGER_GIVEN);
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

  it("gives the results that don't need it, such as the income above which the deduction for seniors gets smaller", async () => {
    const older: Facts = { adjusted_gross_income: 100000, filing_status: 0, taxpayer_is_individual: true, is_taxpayer: true, age: 70, qualified_individual_social_security_number_included_on_return: true };
    // 26 USC 151(d)(5)(C)(iii): $75,000, or $150,000 on a joint return.
    for (const [filing_status, value] of [[0, 75000], [1, 150000]]) expect(await look(THRESHOLD, { ...older, filing_status })).toMatchObject({ value });
    sent.length = 0;
    const result = await compute(older, undefined, [THRESHOLD, "senior_deduction", "eitc"]);
    expect(values(result)).toEqual([[headline, null], [THRESHOLD, 75000]]);
    expect(result.not_calculated).toMatchObject({ outputs: [headline], missing_inputs: ["taxable_income"], question: QUESTION });
    expect(result.applied!.notes.filter((note) => note.startsWith("WARNING"))).toEqual([]);
    expect(result.extra_outputs_errors).toEqual(["senior_deduction", "eitc"].map((name) => expect.objectContaining({ name, kind: "result_withheld" })));
    expect(named({ ...result, extra_outputs_errors: [] })).toEqual([]);
    expect(Object.keys(sent[0].provenance)).not.toContain(headline);
    expect(await look("income_tax_bracket_1_threshold")).toMatchObject({ value: 12400 });
    // A credit asked for in the same call keeps its reply beside the question.
    expect(await compute({}, undefined, ["eitc"])).toMatchObject({ error: QUESTION, extra_outputs_errors: [{ name: "eitc", kind: "result_withheld" }] });
    expect(await compute({})).not.toHaveProperty("extra_outputs_errors");
  });

  it("gives no senior deduction for any year, and nothing that says who would get it", async () => {
    for (const period of ["2024", "2025", "2026", "2028", "2029"]) for (const output of reasons.senior.outputs) {
      expect(await call(tools.lookup_value, { program: slug, output, period }), `${output} ${period}`).toMatchObject({ kind: "result_withheld", reason: "senior", error: SHORT_REPLIES.senior });
    }
    for (const facts of [{ is_taxpayer: true, age: 70 }, { is_taxpayer: true }, { is_spouse_of_taxpayer: true, age: 64 }, { age: 9 }] as Facts[]) {
      const members = [{ facts }, { facts: { is_taxpayer: true, age: 66 } }];
      // The calculation itself finds it out.
      const full = await computeProgram({ program: fiit, period: "2026", facts: SINGLE, members });
      expect(JSON.stringify(full.member_checks)).toContain("senior_deduction_qualified_individual");
      for (const result of [await compute(SINGLE, members), await compute(SINGLE, members, ["senior_deduction", "senior_deduction_eligible"]), await look(headline, SINGLE), await call(tools.lookup_value, { program: slug, period: "2026", output: headline, facts: SINGLE, members })]) {
        const { extra_outputs_errors, ...rest } = result;
        expect(named(rest)).toEqual([]);
        expect(JSON.stringify(rest)).not.toContain("qualified_individual_social_security_number_included_on_return");
        expect((extra_outputs_errors ?? []).every(({ kind }) => kind === "result_withheld")).toBe(true);
      }
    }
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
    // Another figure in the same call: the sentence names the tax.
    const both = await compute({ taxable_income: 62800, filing_status: 1, adjusted_gross_income: 90000 }, undefined, [THRESHOLD]);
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
  afterEach(() => {
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
  });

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
    expect(await shown([...payroll, text("**$3,720**"), ...END], "My Social Security tax?")).toBe("**$3,720**");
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
    for (const name of ["capital_gains_tax", "main_capital_gains_tax"]) expect(await shown([...lookedUp(name, 1500, { taxable_income: 60000, long_term_capital_gains: 30000 }), text("**$1,500**"), ...END], "The tax on my gains?")).toBe(under("**$1,500**", "$60,000, filing as single", false));
    for (const name of ["income_tax_bracket_1_threshold", "ordinary_taxable_income"]) expect(await shown([...lookedUp(name, 12400, STATED.applied.facts_applied), text("It's $12,400."), ...END], "Where does the first bracket end?")).toBe("It's $12,400.");
    // Beside another result it names the amount, so that it can't be read as being about that one: the tax at the ordinary rates and the one on gains, unless that's $0.
    const GAIN = { taxable_income: 80000, long_term_capital_gains: 30000 };
    const three = result(slug, { outputs: [{ name: headline, value: 5752 }, { name: THRESHOLD, value: 75000 }, { name: "capital_gains_tax", value: 4500 }], applied: { notes: [], facts_applied: GAIN } });
    const BOTH = "$5,752 and $4,500 are for a taxable income of $80,000, filing as single.";
    expect(await shown([...three, text("**$10,252**"), ...END], "My tax, and the limit for the senior deduction?")).toContain(`**$10,252**\n\n${BOTH}\n\nThis is the tax before credits,`);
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
    const none = result(slug, { outputs: [{ name: headline, value: 5020 }, { name: THRESHOLD, value: 75000 }, { name: "capital_gains_tax", value: 0 }], ...STATED });
    expect(await shown([...none, text("**$5,020**"), ...END], "My tax, and the limit for the senior deduction?")).toBe(`**$5,020**\n\n${NAMED}\n\n${LINKED}`);
    const both = result(slug, { outputs: [{ name: headline, value: 5020 }, { name: THRESHOLD, value: 75000 }], ...STATED });
    for (const words of ["$5,020, and the deduction gets smaller above $75,000", "About $5,000 in tax, and $75,000 is the limit", "About $418 a month in tax. The limit is $75,000."]) expect(await shown([...both, text(words), ...END], "My tax, and the limit for the senior deduction?"), words).toBe(`${words}\n\n${NAMED}\n\n${LINKED}`);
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
    expect(await shown([...payroll, ...asked, text("Social Security tax: **$3,720**"), ...END], "My Social Security tax and my income tax?")).toBe(`${QUESTION}\n\nSocial Security tax: **$3,720**`);
    expect(await shown([...snap, ...asked, text("SNAP: **$298**"), ...END], "SNAP and my income tax?")).toBe(`${QUESTION}\n\nSNAP: **$298**\n\n${SNAP_LINE}`);
  });

  it("asks beside another result of the same call, whatever the visitor's words are", async () => {
    const both = result(slug, { outputs: [{ name: headline, value: null }, { name: THRESHOLD, value: 75000 }], not_calculated: { outputs: [headline], missing_inputs: ["taxable_income"], question: QUESTION, hint: "h" }, applied: { notes: [], facts_applied: { adjusted_gross_income: 100000 } } });
    const words = "It gets smaller above **$75,000**.";
    for (const ask of ["How much will I owe the IRS at 70?", "Will I get a refund this year? I'm 70.", "Am I taxed on my pension of $60,000, and how much?", "\u00bfCu\u00e1nto pago de impuestos con 70 a\u00f1os?", "How much is my new senior deduction?"]) {
      expect(await shown([...both, text(words), ...END], ask), ask).toBe(`${QUESTION}\n\n${words}`);
    }
    expect(await shown([...both, ...tax, text(`${words} The tax is $5,020.`), ...END], "My federal income tax and my senior deduction?")).toBe(`${words} The tax is $5,020.\n\n${NAMED}\n\n${LINKED}`);
    // Another figure of the program doesn't answer the question, with an income or without.
    const asked = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug });
    for (const bracket of [{}, { taxable_income: 43900 }].map((facts) => lookedUp("income_tax_bracket_1_threshold", 12400, facts))) for (const parts of [[...bracket, ...asked], [...asked, ...bracket], [...both, ...bracket]]) expect(await shown([...parts, text("The first bracket ends at $12,400."), ...END], "My federal income tax?")).toBe(`${QUESTION}\n\nThe first bracket ends at $12,400.`);
    // A figure looked up by itself has no question.
    expect(await shown([...lookedUp(THRESHOLD, 75000, {}), text(words), ...END], "Where does the senior deduction get smaller?")).toBe(words);
  });

  it("asks for New York's own taxable income", async () => {
    const NEW_YORK = "What's your New York taxable income for 2026? That's the taxable income on your New York return, after New York's own deductions and exclusions.";
    const program = "us-ny-income-tax";
    const asked = result(program, { error: NEW_YORK, kind: "taxable_income_missing", program });
    const given = result(program, { outputs: [{ name: "ny_pit_pilot_main_income_tax", value: 2500 }], applied: { notes: [], facts_applied: { ny_pit_pilot_state_taxable_income: 50000 } } });
    expect(await shown([...asked, text("**$0**"), ...END], "My New York income tax?")).toBe(NEW_YORK);
    for (const parts of [[...asked, ...given], [...given, ...asked]]) expect(await shown([...parts, text("**$2,500**"), ...END], "My New York income tax?")).toBe("**$2,500**");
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
      expect(await shown([...parts, text("**$5,020** without the alternative minimum tax"), ...END], question)).toBe(`**$5,020** without the alternative minimum tax\n\n${BASIS}\n\n${LINKED}`);
    }
    const extra = result(slug, { outputs: [{ name: headline, value: 5020 }], ...STATED, extra_outputs_errors: [{ name: "alternative_minimum_tax", kind: "result_withheld", reason: "minimum_tax", error: MINIMUM_TAX_REPLY }] });
    expect(await shown([...extra, text("**$5,020**"), ...END], "My federal income tax?")).toBe(`**$5,020**\n\n${BASIS}\n\n${LINKED}`);
  });

  /** One of the other results refused, by the reason. */
  const withhold = (reason: string, toolName = "lookup_value") => {
    const program = reason === "property_tax_deferral" ? illinois.slug : slug;
    return result(program, { error: SHORT_REPLIES[reason], kind: "result_withheld", reason, program }, toolName);
  };
  const minimum = result(slug, { error: MINIMUM_TAX_REPLY, kind: "result_withheld", reason: "minimum_tax", program: slug }, "lookup_value");
  const asked = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug });

  it("keeps no text beside another refused result that goes without it", async () => {
    const SENIOR = "Axiom can't calculate the senior deduction yet. The IRS can tell you whether you qualify and for how much.";
    for (const parts of [[...withhold("senior"), ...refused], [...refused, ...withhold("senior")]]) {
      expect(await shown([...parts, text("Your EITC is $3,923."), ...END], "My senior deduction and my earned income credit?")).toBe(`${CREDITS_ANSWER}\n\n${SENIOR}`);
    }
    const ask = "My alternative minimum tax and its foreign tax credit?";
    expect(await shown([...minimum, ...withhold("minimum_tax_parts"), text("Your alternative minimum tax is $58,760.\nAnything else?"), ...END], ask)).toBe(`Anything else?\n\n${MINIMUM_TAX_REPLY}`);
    expect(await shown([...asked, ...withhold("senior"), text("Your federal tax is $0."), ...END], "My federal tax and my senior deduction?")).toBe(`${QUESTION}\n\n${SENIOR}`);
  });

  /** The same, one part after the other: the text, its pieces and all other parts, each with the
   *  place of the part after which it came. */
  async function played(parts: object[], ...texts: string[]) {
    const stream = answerStream(chat(...texts))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string; textDelta?: string }>;
    const [writer, reader] = [stream.writable.getWriter(), stream.readable.getReader()];
    const pieces: Array<[at: number, words: string]> = [];
    const others: Array<[at: number, part: object]> = [];
    let at = -1;
    const reading = (async () => {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        if (next.value.type === "text-delta") pieces.push([at, next.value.textDelta!]);
        else others.push([next.value.type === "finish" ? parts.length - 1 : at, next.value]);
      }
    })();
    for (const part of parts) {
      at++;
      await writer.write(part);
      await new Promise((done) => setImmediate(done));
    }
    at++;
    await writer.close();
    await reading;
    return { text: pieces.map(([, words]) => words).join(""), texts: pieces, others };
  }

  it("is today's answer with the reply at its end, character by character, in random answers with text before, between and after the calls", async () => {
    vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
    // Mulberry32, so that a failure comes again.
    let state = 20270101;
    const random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const YEAR = "The income tax amounts here are for 2026. Axiom doesn't have the amounts for later years yet.";
    const WATER = "If you pay for any of these, ask your county CalFresh office whether it changes your result.";
    const applied = { notes: [], facts_applied: {} };
    /** Federal results, each for the last year that the rules have. */
    const federal = (outputs: Array<[name: string, value: number]>, facts_applied: object, toolName = "compute") => {
      const all = outputs.map(([name, value]) => ({ name, value }));
      return result(slug, { ...(toolName === "compute" ? { outputs: all } : all[0]), applied: { notes: [], facts_applied }, calculated_year: 2026 }, toolName);
    };
    const gains = { long_term_capital_gains: 45450 };
    type Parts = object[];
    /** A call: its result now, as the tools gave it until now, that one without its year, and
     *  the call without its refused result. */
    interface Call { now: Parts; given: Parts; noYear: Parts; without: Parts; reason?: string; calculated: boolean; taxed: boolean }
    const plainCall = (parts: Parts, calculated: boolean, taxed = false): Call => ({ now: parts.slice(0, 1), given: parts.slice(0, 1), noYear: parts.slice(0, 1), without: parts.slice(0, 1), calculated, taxed });
    const TAXES = {
      one: federal([[headline, 5020]], { taxable_income: 43900 }),
      "looked up": federal([[headline, 5020]], { taxable_income: 43900 }, "lookup_value"),
      equal: federal([[headline, 1200], ["capital_gains_tax", 1200]], { taxable_income: 57450, ...gains }),
      unequal: federal([[headline, 5752], ["capital_gains_tax", 4500]], { taxable_income: 80000, ...gains }),
      "no tax on gains": federal([[headline, 4552], ["capital_gains_tax", 0]], { taxable_income: 40000, ...gains }),
      zero: federal([[headline, 0]], { taxable_income: 0 }),
      threshold: federal([[THRESHOLD, 75000]], {}, "lookup_value"),
    };
    const OTHERS = {
      snap, payroll,
      utilities: result("us-ca-snap", { name: "snap_net_income", value: 500, taken_as_given: { result: "$500", facts: "B" }, applied }, "lookup_value"),
      // A member is asked about, and another result of the same call stands.
      "one that stands": result("us-ny-snap", { error: "Is that person ...?", kind: "member_cannot_get_snap", program: "us-ny-snap", other_results_stand: true, other_results: [{ name: "x", value: true }] }),
      "first month": result("us-ca-snap", { outputs: [{ name: "snap_benefit", value: null }], not_calculated: { outputs: ["snap_benefit"] }, taken_as_given: { result: "The first month", facts: "C" } }),
    };
    /** Calls that gave no result. */
    const NONE = [
      refused, minimum, asked, [{ type: "tool-result", toolCallId: "x", toolName: "describe_program", args: { program: slug }, result: { inputs: [] } }],
      result("us-ny-snap", { error: "How much money ...?", kind: "household_facts_missing", program: "us-ny-snap" }),
      result("us-ga-snap", { error: pausedReply("us-ga-snap"), kind: "program_paused", program: "us-ga-snap" }),
    ];
    const WITHHELD: Array<[reason: string, name: string, value: number | string]> = [
      ["senior", "senior_deduction", 4500], ["senior", "senior_deduction_eligible", "holds"], ["minimum_tax_parts", "section_59_h_limitation_coordination_adjustment", 300],
      ["abroad", "section_911_amount_excluded_from_gross_income", 100000], ["military", "amount_excluded_from_gross_income_by_reason_of_section_112", 900], ["property_tax_deferral", DEFERRAL, 4000],
    ];
    /** A call for one of these results, alone, beside the tax or beside the question for the taxable income. */
    const withheldCall = (): Call => {
      const [reason, name, value] = pick(WITHHELD);
      const program = reason === "property_tax_deferral" ? illinois.slug : slug;
      const error = { error: SHORT_REPLIES[reason], kind: "result_withheld", reason, program };
      const year = program === slug ? { calculated_year: 2026 } : {};
      const one = (value: object, toolName?: string) => result(program, value, toolName).slice(0, 1);
      const extra_outputs_errors = [{ name, ...error }];
      const kind = program === slug ? random() : 1;
      if (kind < 0.2) {
        const both = { outputs: [{ name: headline, value: 5020 }], ...STATED, ...year };
        const given = one({ ...both, outputs: [...both.outputs, { name, value }] });
        return { now: one({ ...both, extra_outputs_errors }), given, noYear: given, without: given, reason, calculated: true, taxed: true };
      }
      if (kind < 0.35) {
        const question = { error: QUESTION, kind: "taxable_income_missing", program };
        const both = { outputs: [{ name, value }], not_calculated: { question: QUESTION }, applied };
        return { now: one({ ...question, extra_outputs_errors }), given: one({ ...both, ...year }), noYear: one(both), without: one(question), reason, calculated: false, taxed: false };
      }
      const given = { name, value, applied };
      return { now: one(error, "lookup_value"), given: one({ ...given, ...year }, "lookup_value"), noYear: one(given, "lookup_value"), without: [], reason, calculated: false, taxed: false };
    };
    const LINES = [
      "At $2,000 a month, your wages are $24,000 a year.", "Your wages are $24,000 a year. The EITC is a separate credit.", "Your rent is $900.", "Your SNAP is $485.", "Your EITC is $3,923.", "You may get the EITC.",
      "Your alternative minimum tax is $300.", "Your federal tax is $0.", "Your senior deduction is $4,500.", "You can defer $4,000.", "Bring your ID.", SHORT_REPLIES.senior, YEAR, "",
    ];
    /** What the assistant writes at one place, in pieces. */
    const words = (chance: number): Parts => {
      const all = random() < chance ? LINES.filter((line) => random() < (line === SHORT_REPLIES.senior ? 0.1 : 0.25)).join("\n") + pick(["", "\n\n"]) : "";
      return (all.match(/[^]{1,40}/g) ?? []).map(text);
    };
    const STEP_END = { type: "step-finish", finishReason: "tool-calls" };
    const count = { "no refusal": 0, "text before the refusal": 0, "text between the refusal and the last call": 0, "beside another result": 0, "without another income tax": 0, alone: 0, "the assistant's own reply": 0, "two refusals": 0, utilities: 0, "paragraphs around a refused call": 0 };
    for (let n = 0; n < 6000; n++) {
      const steps = Array.from({ length: pick([1, 2, 2, 3, 3, 4]) }, () => {
        const calls: Call[] = [];
        if (random() < 0.35) calls.push(withheldCall());
        if (calls.length === 0 || random() < 0.25) {
          const name = pick(Object.keys(TAXES) as Array<keyof typeof TAXES>);
          const other = pick([() => plainCall(TAXES[name], true, true), () => plainCall(OTHERS[pick(Object.keys(OTHERS) as Array<keyof typeof OTHERS>)], true), () => plainCall(pick(NONE), false)])();
          calls.splice(pick([0, 1]), 0, other);
        }
        return { before: words(0.45), calls: calls.map((one) => ({ one, after: words(0.1) })) };
      });
      const end = [...words(0.8), ...pick([END, END, END, [], [{ type: "error", error: "x" }]])];
      const ask = pick(["SNAP, my taxes and my credits?", "My taxes and my credits?"]);
      const parts = (which: "now" | "given" | "noYear" | "without") => {
        const all: Parts = [];
        let [step, gap] = ["", false];
        const write = (piece: object) => {
          const { textDelta } = piece as { textDelta: string };
          const apart = gap && /[.:]$/.test(step) && !/^\s/.test(textDelta);
          if (apart && which === "without") count["paragraphs around a refused call"]++;
          all.push(text(`${apart ? "\n\n" : ""}${textDelta}`));
          [step, gap] = [step + textDelta, false];
        };
        for (const { before, calls } of steps) {
          before.forEach(write);
          for (const { one, after } of calls) {
            all.push(...one[which]);
            after.forEach(write);
          }
          // A step that had only refused calls isn't there without them. Two sentences around it are paragraphs.
          if (which !== "without" || calls.some(({ one }) => one.without.length > 0)) {
            all.push(STEP_END);
            step = "";
          } else gap = true;
        }
        end.forEach((part) => ((part as { type: string }).type === "text-delta" ? write(part) : all.push(part)));
        return all;
      };
      const calls = steps.flatMap((step) => step.calls.map(({ one }) => one));
      const reasons = new Set(calls.flatMap(({ reason }) => reason ?? []));
      const input = parts("now");
      const now = await played(input, ask);
      const place = JSON.stringify([ask, input]);
      // The calls and the ends of the steps come at once, in their order.
      expect(now.others, place).toEqual(input.flatMap((part, at) => ((part as { type: string }).type === "text-delta" ? [] : [[at, part]])));
      if (reasons.size === 0) {
        count["no refusal"]++;
        for (const reply of Object.values(SHORT_REPLIES)) if (reply !== SHORT_REPLIES.senior && reply !== MINIMUM_TAX_REPLY) expect(now.text, place).not.toContain(reply);
        continue;
      }
      // From the first refusal on no text comes until the answer is complete.
      const type = (part: object) => (part as { type: string; finishReason?: string }).type;
      const first = input.findIndex((part) => calls.some((one) => one.reason && one.now[0] === part));
      const last = input.findIndex((part) => type(part) === "error" || (type(part) === "step-finish" && part !== STEP_END));
      expect(now.texts.filter(([at]) => at >= first && at < (last < 0 ? input.length : last)), place).toEqual([]);
      const replies = Object.keys(SHORT_REPLIES).filter((reason) => reasons.has(reason)).map((reason) => SHORT_REPLIES[reason]);
      const withReplies = (today: string) => replies.filter((reply) => !today.includes(reply)).reduce((all, reply) => (all ? `${all}\n\n${reply}` : reply), today);
      const [beside, taxed] = [calls.some((one) => one.calculated), calls.some((one) => one.taxed)];
      // Beside another result: today's answer, in which the tools gave the value. The
      // sentence on the year stands there only with another income tax result. If nothing
      // else was calculated: today's answer without these calls.
      const today = await shown(parts(beside ? (taxed ? "given" : "noYear") : "without"), ask);
      expect(now.text, place).toBe(withReplies(today));
      count[beside ? "beside another result" : "alone"]++;
      if (beside && !taxed) count["without another income tax"]++;
      if (input.slice(0, first).some((part) => type(part) === "text-delta")) count["text before the refusal"]++;
      if (input.slice(first, input.findLastIndex((part) => type(part) === "tool-result")).some((part) => type(part) === "text-delta")) count["text between the refusal and the last call"]++;
      if (replies.some((reply) => today.includes(reply))) count["the assistant's own reply"]++;
      if (calls.filter((one) => one.reason).length > 1) count["two refusals"]++;
      if (now.text.includes(`${WATER}\n\n${replies[0]}`)) count.utilities++;
    }
    for (const [kind, times] of Object.entries(count)) expect(times, kind).toBeGreaterThan(20);
  }, 120_000);

  it("waits with its text from the first refusal of another result on, and decides once for the whole answer", async () => {
    // The text that was held before the refusal isn't let go by it.
    const senior = "I'm 70 and receive SNAP. How much are my senior deduction and earned income credit?";
    expect(await shown([text("Your EITC is $3,923."), ...withhold("senior"), ...refused, ...END], senior)).toBe(`${CREDITS_ANSWER}\n\n${SHORT_REPLIES.senior}`);
    // A result that comes after the refusal counts for the text before it.
    const wages = "At $2,000 a month for 12 months, your wages are $24,000 before deductions.";
    const threshold = result(slug, { name: THRESHOLD, value: 75000, applied: { notes: [], facts_applied: {} } }, "lookup_value");
    const before = [asked[0], { type: "step-finish", finishReason: "tool-calls" }, text(wages)];
    expect(await shown([...before, ...withhold("senior"), ...threshold, text("It gets smaller above $75,000."), ...END], "I'm 70. My wages in a year, my federal tax, and my senior deduction?"))
      .toBe(`${wages}\n\n${QUESTION}\n\nIt gets smaller above $75,000.\n\n${SHORT_REPLIES.senior}`);
    // The refusal of a credit in the same call keeps its reply, in both halves.
    const both = [{ error: CREDITS_REPLY, name: "eitc", reason: "credits" }, { error: SHORT_REPLIES.senior, name: "senior_deduction", reason: "senior" }].map((one) => ({ ...one, kind: "result_withheld", program: slug }));
    const questions = result(slug, { error: QUESTION, kind: "taxable_income_missing", program: slug, extra_outputs_errors: both });
    for (const more of [[], threshold]) expect(await shown([...questions, ...more, ...END], "My federal tax, my earned income credit and my senior deduction?")).toBe(`${QUESTION}\n\n${CREDITS_ANSWER}\n\n${SHORT_REPLIES.senior}`);
    // The end of a step is the end of the answer if nothing is called after it, also where the last step had a refused call.
    for (const finishReason of ["stop", "length"]) {
      const answer = await played([text("One moment."), withhold("senior")[0], { type: "step-finish", finishReason }, { type: "finish", finishReason }], "My senior deduction?");
      expect([answer.text, answer.others.map(([, part]) => (part as { type: string }).type)]).toEqual([`One moment.\n\n${SHORT_REPLIES.senior}`, ["tool-result", "step-finish", "finish"]]);
    }
    expect(await shown([...withhold("senior"), text("Your rent"), { type: "step-finish", finishReason: "length" }, text(" is $900.")], "My senior deduction?")).toBe(`Your rent is $900.\n\n${SHORT_REPLIES.senior}`);
    // An error ends it too: the text comes before it.
    const broken = await played([...withhold("senior"), text("Your rent is $900."), { type: "error", error: "x" }], "My senior deduction?");
    expect([broken.texts, broken.others.at(-1)]).toEqual([[[3, "Your rent is $900."], [4, `\n\n${SHORT_REPLIES.senior}`]], [3, { type: "error", error: "x" }]]);
    // Without a refusal of one of them each piece goes out as it comes; with one, what was written before it.
    const pieces = (...parts: object[]) => played(parts, "My taxes?").then(({ texts }) => texts.map(([at, words]) => `${at} ${words}`));
    expect(await pieces(text("One "), text("moment."), ...payroll, text("**$3,"), text("720**"), ...END)).toEqual(["0 One ", "1 moment.", "4 **$3,", "5 720**"]);
    expect((await pieces(...refused, ...tax, text("**$5,"), text("020**"), ...END)).slice(0, 2)).toEqual(["4 **$5,", "5 020**"]);
    expect(await pieces(text("One "), text("moment."), ...withhold("senior"), text(" Your rent"), ...payroll, text(" is $900."), ...END)).toEqual(["0 One ", "1 moment.", "8  Your rent", "8  is $900.", `10 \n\n${SHORT_REPLIES.senior}`]);
  });

  it("takes out the line with an amount for a refused credit, and keeps one that only names it", async () => {
    const ask = "My senior deduction, my earned income credit and my alternative minimum tax?";
    const keep = ["You may get the earned income credit.", "The child tax credit is for parents.", "The alternative minimum tax is another tax.", "Your rent is $900.", "Your senior deduction is $4,500.", "Your foreign tax credit was $700."];
    const go = ["Your EITC is $3,923.", "You get $2,200 as child tax credit.", "Your alternative minimum tax is $58,760."];
    const words = [keep[0], go[0], keep[1], keep[2], go[1], keep[3], keep[4], go[2], keep[5]].join("\n");
    for (const other of [refused, minimum]) {
      const answer = await shown([...withhold("senior"), ...other, text(words), ...END], ask);
      expect(answer).toBe(`${keep.join("\n")}\n\n${other === refused ? CREDITS_ANSWER : MINIMUM_TAX_REPLY}\n\n${SHORT_REPLIES.senior}`);
    }
    // No credit was refused: every line stays.
    expect(await shown([...withhold("senior"), text(words), ...END], ask)).toBe(`${words}\n\n${SHORT_REPLIES.senior}`);
  });

  it("ends with the reply on each of the other results once, whatever the assistant wrote", async () => {
    const ask = "How much can I leave out?";
    const step = (...parts: object[]) => [...parts, { type: "step-finish", finishReason: "tool-calls" }];
    for (const [reason, reply] of Object.entries(SHORT_REPLIES)) {
      // No line goes for them, also not one that states an amount.
      const words = "Your rent abroad is $900.\nYour senior deduction is $4,500. It gets smaller above $75,000.";
      expect(await shown([...withhold(reason), text(words), ...END], ask), reason).toBe(`${words}\n\n${reply}`);
      expect(await shown([...withhold(reason), ...withhold(reason), ...END], ask), reason).toBe(reply);
      for (const own of [reply, reply.replaceAll("'", "\u2019")]) expect(await shown([...withhold(reason), text(own), ...END], ask), reason).toBe(own);
      // A tool refuses it between two pieces of a sentence, and the answer stops early.
      expect(await shown([text("Your rent abr"), ...withhold(reason), text("oad is $900."), ...END], ask), reason).toBe(`Your rent abroad is $900.\n\n${reply}`);
      expect(await shown([...withhold(reason), text("Your rent")], ask), reason).toBe(`Your rent\n\n${reply}`);
      expect(await shown(step(text("One moment."), ...withhold(reason).slice(0, 1)), ask), reason).toBe(`One moment.\n\n${reply}`);
    }
    const all = Object.keys(SHORT_REPLIES).flatMap((reason) => withhold(reason));
    expect(await shown([...all, ...minimum, text("Let's see."), ...END], ask)).toBe(["Let's see.", MINIMUM_TAX_REPLY, ...Object.values(SHORT_REPLIES).filter((reply) => reply !== MINIMUM_TAX_REPLY)].join("\n\n"));
  });

  it("leaves the line on the federal tax as it is today, and writes none where the assistant wrote nothing", async () => {
    const ask = "My federal tax before credits, and how much Illinois property tax can I defer?";
    const lookedUpTax = result(slug, { name: headline, value: 5020, ...STATED }, "lookup_value");
    const twice = result(slug, { outputs: [{ name: headline, value: 1200 }, { name: "capital_gains_tax", value: 1200 }], applied: { notes: [], facts_applied: { taxable_income: 57450, long_term_capital_gains: 45450 } } });
    for (const one of [tax, lookedUpTax, twice, [...tax, ...refused], [...tax, ...minimum]]) expect(await shown([...one, ...END], ask)).toBe("");
    for (const [reason, reply] of Object.entries(SHORT_REPLIES)) {
      const extra = result(slug, { outputs: [{ name: headline, value: 5020 }], ...STATED, extra_outputs_errors: [{ name: "x", error: reply, kind: "result_withheld", reason, program: slug }] });
      for (const parts of [[...tax, ...withhold(reason)], [...withhold(reason), ...tax], [...lookedUpTax, ...withhold(reason)], extra]) {
        // The amount is in the calculation's card.
        expect(await shown([...parts, ...END], ask), reason).toBe(reply);
        for (const words of ["**$5,020**", "Here's your tax."]) expect(await shown([...parts, text(words), ...END], ask), reason).toBe(`${words}\n\n${NAMED}\n\n${LINKED}\n\n${reply}`);
      }
      expect(await shown([...twice, ...withhold(reason), ...END], ask), reason).toBe(reply);
    }
  });

  it("writes the reply after California's sentence on the smaller utility allowance, and before the answer closes", async () => {
    const income = result("us-ca-snap", { name: "snap_net_income", value: 500, taken_as_given: { result: "$500", facts: "A" }, applied: { notes: [], facts_applied: {} } }, "lookup_value");
    const ask = "I'm 70 in California. What's my CalFresh net income, and can I get the senior deduction?";
    for (const parts of [[...income, ...withhold("senior")], [...withhold("senior"), ...income]]) {
      const answer = (await shown([...parts, text("Your net income is **$500**."), ...END], ask)).split("\n\n");
      expect(answer).toHaveLength(4);
      expect([answer[0], answer[1], answer[3]]).toEqual(["Your net income is **$500**.", SNAP_LINE, SHORT_REPLIES.senior]);
      expect(answer[2]).toMatch(/^This doesn't count California's smaller allowance .* whether it changes your result\.$/);
    }
    const stream = answerStream(chat(ask))({ tools: {}, stopStream() {} } as never) as unknown as TransformStream<object, { type: string }>;
    const reader = convertArrayToReadableStream<object>([...income, ...withhold("senior"), text("$500"), ...END]).pipeThrough(stream).getReader();
    const types: string[] = [];
    for (let next = await reader.read(); !next.done; next = await reader.read()) types.push(next.value.type);
    expect(types.slice(-3)).toEqual(["text-delta", "text-delta", "finish"]);
    expect(types.filter((type) => type !== "text-delta")).toEqual(["tool-result", "step-finish", "tool-result", "step-finish", "step-finish", "finish"]);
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

  const gone = (name: string) => ({ name, value: NO_LONGER_GIVEN });
  /** A chat as the page sends it: an answer with its calls, and a later one that repeats it. */
  const saved = (text: string, ...calls: Array<[program: string, result: object]>) => [
    user("What do I get?"),
    { role: "assistant", content: text, toolInvocations: calls.map(([program, result], i) => ({ state: "result", toolCallId: `${i}`, toolName: "name" in result ? "lookup_value" : "compute", args: { program, output: (result as { name?: string }).name }, result })) },
    user("And what was my rent?"), { role: "assistant", content: `Your rent is $900. ${text}` },
  ] as unknown as CoreMessage[];
  const resultsOf = (messages: readonly unknown[]) => (messages as Array<{ toolInvocations?: Array<{ result: Result }> }>).flatMap((m) => m.toolInvocations ?? []).map((one) => one.result);

  it("has the reply in place of a credit that was looked up, and the line in place of another value", () => {
    for (const [program, { reasons: all }] of Object.entries(WITHHELD_RESULTS)) for (const [reason, { outputs }] of Object.entries(all)) for (const name of outputs) {
      const words = "You qualify: $7,316.\nYour rent is $900.";
      const old = { program, name, value: 7316, requires: [{ slot: "x", value: true }], member_checks: [{ member: 1, checks: [{ name, value: "holds" }] }] };
      const now = REASONS[reason] ? { error: REASONS[reason].reply, kind: "result_withheld", program, reason, hint: expect.any(String) } : { program, ...gone(name) };
      const { messages } = withoutPausedResults(saved(words, [program, old]));
      expect(resultsOf(messages), name).toEqual([now]);
      expect(messages.map((m) => m.content), name).toEqual(saved(words).map((m) => m.content));
    }
  });

  it("has no verdict of a tax calculation on the senior deduction, though nobody asked for it", () => {
    const ssn = { slot: "qualified_individual_social_security_number_included_on_return", value: true, members: [1], why: "Nothing was said about it." };
    const other = { name: "exemption_individual_eligible", value: "not_holds" };
    const old = (check: object, assumed: object) => ({
      program: slug, primary_output: headline, outputs: [{ name: headline, value: 5020 }], member_checks: [{ member: 1, checks: [other, check] }, { member: 2, same_as: 1 }],
      applied: { notes: ["WARNING: senior_deduction counts members through senior_deduction_qualified_individual."], facts_applied, ...assumed },
    });
    const now = old(gone("senior_deduction_qualified_individual"), {});
    // Nothing that was written goes, not even about a credit: no call gave one.
    const words = "$5,020. You qualify for the senior deduction.\nYour EITC was $3,923 last year.";
    const { messages } = withoutPausedResults(saved(words, [slug, old({ name: "senior_deduction_qualified_individual", value: "holds", legal_id: "x" }, { assumed_facts: [ssn] })]));
    expect(messages).toEqual(saved(words, [slug, { ...now, applied: { notes: [], facts_applied } }]));
    // The same beside a value that was looked up and that is still given: the rest of it stays.
    const looked = { program: slug, name: THRESHOLD, value: 75000, incomplete_note: "Flagged.", url: "u", not_calculated: undefined, applied: { notes: ["A note."], facts_applied } };
    const gate = (one: object) => ({ ...looked, member_checks: [{ member: 1, checks: [other, one] }] });
    const after = withoutPausedResults(saved("$75,000.", [slug, { ...gate({ name: "senior_deduction_qualified_individual", value: "holds" }), applied: { ...looked.applied, assumed_facts: [ssn] } }]));
    expect(after.messages).toEqual(saved("$75,000.", [slug, gate(gone("senior_deduction_qualified_individual"))]));
  });

  it("loses the lines on a credit that a call gave, and no sentence on the other results beside it", () => {
    const old = (outputs: object[]) => ({ program: slug, primary_output: headline, outputs: [{ name: headline, value: 5020 }, ...outputs], applied: { notes: [], facts_applied }, citations: [], incomplete_note: null });
    const [credit, senior, abroad] = [{ name: "eitc", value: 3923 }, { name: "senior_deduction", value: 4500 }, { name: "section_911_amount_excluded_from_gross_income", value: 900 }];
    const now = old([gone(senior.name), gone(abroad.name)]);
    const turn = (result: object, text: string, later: string) => [
      user("My tax at 70?"), { role: "assistant", content: text, toolInvocations: [{ state: "result", toolCallId: "a", toolName: "compute", args: { program: slug }, result }] }, user("Again?"), { role: "assistant", content: later },
    ] as unknown as CoreMessage[];
    const rest = "Your tax is $5,020.\nYour senior deduction is $4,500.\nYour rent abroad of $900 isn't taxed.";
    const both = [`${rest}\nYou qualify for the EITC.`, `Your EITC was $3,923.\nThe EITC doesn't read your rent.\n${rest}`] as const;
    expect(withoutPausedResults(turn(old([credit, senior, abroad]), ...both)).messages).toEqual(turn(now, rest, `The EITC doesn't read your rent.\n${rest}`));
    expect(withoutPausedResults(turn(old([senior, abroad]), ...both)).messages).toEqual(turn(now, ...both));
  });

  it.skipIf(!hasEngine)("has no withheld value of an earlier calculation, and all that the tools still give", async () => {
    const members = [{ facts: { age: 70, is_taxpayer: true } }, child(9)];
    const worded = [...reasons.credits.outputs, ...reasons.minimum_tax.outputs];
    for (const extraOutputs of [undefined, ["senior_deduction", "eitc", THRESHOLD], ["section_911_amount_excluded_from_gross_income"]]) {
      // The calculation as it is, before the tools take anything out.
      const { provenance, stamps, ...full } = await computeProgram({ program: fiit, period: "2026", facts: SINGLE, members, extraOutputs });
      expect([Object.keys(provenance).length, Object.keys(stamps).length].every(Boolean)).toBe(true);
      const [result] = resultsOf(withoutPausedResults(saved("$5,020.", [slug, full])).messages);
      const found = (one: Result) => [...one.outputs!, ...one.member_checks!.flatMap((m) => m.checks ?? [])];
      expect(found(result).map(({ name }) => name)).toEqual(found(full as unknown as Result).map(({ name }) => name).filter((name) => !worded.includes(name)));
      for (const one of found(result).filter(({ name }) => withheld.includes(name))) expect(one).toEqual(gone(one.name));
      const { outputs, member_checks, ...rest } = result;
      expect(JSON.stringify(member_checks)).toContain(NO_LONGER_GIVEN);
      const { facts_applied: stated, ...applied } = rest.applied!;
      expect(stated).toEqual(full.applied.facts_applied);
      expect(named({ ...rest, applied })).toEqual([]);
      const kept = await compute(SINGLE, members, extraOutputs);
      expect(outputs!.filter(({ name }) => !withheld.includes(name))).toEqual(kept.outputs!);
    }
  });

  it("keeps another program's result and every later answer beside Illinois's amount", () => {
    const old = { program: illinois.slug, primary_output: DEFERRAL, outputs: [{ name: DEFERRAL, value: 4000 }], applied: { notes: [], facts_applied: { household_income: 45000 } } };
    const words = "You can defer $4,000. Your SNAP is $370.";
    const { messages, outcomes } = withoutPausedResults(saved(words, [illinois.slug, old], ["us-ny-snap", snap]));
    expect(messages).toEqual(saved(words, [illinois.slug, { ...old, outputs: [gone(DEFERRAL)] }], ["us-ny-snap", snap]));
    expect(outcomes).toHaveLength(2);
  });

  it("keeps an answer on a looked-up value after a paused State's SNAP, which goes as before", () => {
    const georgia = { program: "us-ga-snap", outputs: [{ name: "snap_benefit", value: 485 }] };
    for (const [program, name] of [[slug, "senior_deduction"], [illinois.slug, DEFERRAL]]) {
      const [first, next] = [saved("**$485**", ["us-ga-snap", georgia]), saved("It's $4,500.", [program, { program, name, value: 4500 }])];
      const { messages } = withoutPausedResults([...first, ...next]);
      const reply = pausedReply("us-ga-snap");
      expect(messages.filter((m) => m.role === "assistant").map((m) => m.content), name).toEqual([reply, reply, "It's $4,500.", "Your rent is $900. It's $4,500."]);
    }
  });

  it("is read whatever an earlier result holds", () => {
    for (const result of [null, "x", 5, [], {}, { outputs: null }, { outputs: [null] }, { outputs: [{}] }, { name: 5 }]) {
      const open = [{ role: "assistant", content: "x", toolInvocations: [{ state: "result", toolCallId: "a", toolName: "compute", args: { program: slug }, result }] }] as unknown as CoreMessage[];
      expect(withoutPausedResults(open).messages.map((m) => m.content), JSON.stringify(result)).toEqual(["x"]);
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
