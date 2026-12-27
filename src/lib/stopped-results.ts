/**
 * Results the chatbot doesn't give, because the pinned rules leave out a step
 * that a family's answer rests on: a standard, an income limit or a deduction
 * that the law sets and nothing fills in, so that it counts as 0 or "no".
 *
 * Nothing else in the app names these results. An entry
 * without `outputs` stops the whole program, as if it stood in PAUSED_PROGRAMS
 * (paused-programs.ts). An entry with `outputs` takes these out of every
 * result (`withoutStopped`), and the sentence stands in their place; the rest
 * of the program stays.
 *
 * An entry falls when a pinned release has filled every one of its gaps, those
 * in `missing` and those in `alsoMissing`; no other code needs an edit then. A
 * release that fills one no longer waits for its input, and the test of this
 * list names it, and what the entry still stands for.
 */
import { CHILD_CREDIT, CREDITS_LEFT_OUT, EARNED_CREDIT, TAX } from "./paused-credits";
import type { ShapedResult } from "./request-builder";

export interface Stop {
  program: string;
  /** The program's inputs that hold the gaps, every one: nobody is asked for
   *  them, and no rule fills them in. */
  missing: readonly string[];
  /** Gaps that no input holds, in words. The tests pin what each does. */
  alsoMissing?: readonly string[];
  /** Rule names, published or not: the wrong result and every rule on the way
   *  to it that reads the gap. Absent: the whole program. */
  outputs?: readonly string[];
  /** Absent: always. Otherwise only where one of the `given` facts is stated. */
  when?: { given: readonly string[] };
  /** The same question may be answered after all once the `given` fact is left
   *  out: a full month beside the first one. For the other entries, leaving it
   *  out would only hide the income. */
  answersWithout?: true;
  /** What the visitor reads in place of the results, and under the program's
   *  other ones: what is missing, and who can tell. */
  sentence: string;
  /** Results that carry the sentence also when they are looked up alone: those
   *  that somebody could take for the missing one. */
  under?: readonly string[];
  /** For an entry about income: what stands under an amount for which none was
   *  stated, so that nobody takes it for the amount with income. */
  without?: string;
  /** For the two paused credits: what stands under a calculation of the whole
   *  tax, which leaves them out without having been asked for them. */
  brief?: string;
}

/** A program whose amounts are $0 until somebody says who is in the family. */
export interface Family {
  program: string;
  /** The amounts that these facts decide on, published or not. */
  amounts: readonly string[];
  /** The facts that say who is in the family: one of them is "yes" for every
   *  family that the program is for. */
  facts: readonly string[];
  /** What to ask in place of the $0 until one of the facts is "yes" or each of
   *  them was sent. */
  question: string;
  /** What stands under the $0 where each of them is "no". */
  none: string;
}

const CASH_OFFICE = "Your State's cash assistance office can tell you whether you qualify and for how much.";
const noStandard = (state: string) =>
  `Axiom can't calculate cash assistance for ${state} yet: the standard its rules measure against is missing, so the result would always be $0. ${CASH_OFFICE}`;
const FIRST_MONTH =
  "Axiom can't calculate the SNAP amount for the first month yet: that month is counted from the day you apply, and this step is missing. " +
  "It can calculate a full month. Your State's SNAP office can tell you the amount for the first one.";
const FULL_MONTH = ["snap_monthly_allotment", "snap_regular_month_allotment"];

/** The facts about other adjustments that the alternative minimum tax starts
 *  from. They stand at "no", and nobody is asked for them. */
const MINIMUM_TAX_CONDITIONS = [
  "no_other_section_56_adjustment", "no_other_section_59_special_rule_affects_completed_individual_amt",
  "section_57_a_1_depletion_preference_is_zero", "section_57_a_2_intangible_drilling_cost_preference_is_zero",
  "section_57_a_5_completed_interest_domain_is_satisfied", "section_57_a_6_pre_1987_depreciation_or_amortization_preference_is_zero",
  "section_57_a_7_small_business_stock_preference_is_zero", "section_58_a_completed_loss_domain_is_satisfied",
  "section_58_b_completed_loss_domain_is_satisfied", "section_58_c_1_completed_insolvency_domain_is_satisfied",
  "section_58_c_2_completed_disposition_domain_is_satisfied", "section_59_a_completed_credit_domain_is_satisfied",
  "section_59_e_completed_adjustment_domain_is_satisfied", "section_59_g_completed_adjustment_domain_is_satisfied",
  "section_59_h_completed_adjustment_domain_is_satisfied",
];

/** The final income tax and the steps to it that read the gap. */
const FINAL_INCOME_TAX = [
  "income_tax_before_refundable_credits", "income_tax_before_credits", "alternative_minimum_tax",
  "income_tax_capped_non_refundable_credits", "income_tax_unavailable_non_refundable_credits",
  "section_55_verified_domain_is_satisfied", "regular_tax_after_ordinary_ftc", "tentative_minimum_tax_after_amtftc",
  "amt_tax_before_foreign_tax_credit", "amt_base_tax", "amt_lower_base_tax", "amt_higher_base_tax", "amt_income",
  "amt_income_for_exemption_offset", "amt_income_less_exemptions", "amt_excluded_deductions", "amt_separate_addition",
  "amt_exemption", "amt_exemption_before_kiddie_tax_limit", "amt_exemption_phaseout",
];

export const STOPS: Stop[] = [
  // -- Whole programs --------------------------------------------------------
  {
    program: "us-fl-tca",
    missing: ["applicable_budget_standard", "appropriate_eligibility_standard"],
    sentence: `Axiom can't calculate Florida's cash assistance (TCA) yet: its rules don't use the payment standard for the amount, so the result would always be $0. ${CASH_OFFICE}`,
  },
  {
    program: "us-az-tanf",
    missing: ["federal_poverty_level_for_payment_standard_base_year", "current_federal_poverty_level_for_caretaker_relative_family_size", "ca_earned_income_deductions"],
    sentence: noStandard("Arizona"),
  },
  { program: "us-ct-tanf", missing: ["federal_poverty_level", "payment_standard_for_family"], sentence: noStandard("Connecticut") },
  { program: "us-de-tanf", missing: ["applicable_tanf_standard_of_need"], sentence: noStandard("Delaware") },
  {
    program: "us-ca-tanf",
    missing: [
      "cost_of_living_adjustment_to_monthly_aid_payment_under_section_11453_and_paragraph_2", "maximum_aid_payment_under_section_11450",
      "income_reporting_threshold_under_sections_11265_3_and_11265_47", "income_exemption_change_under_section_11451_5_c",
    ],
    sentence: `Axiom can't calculate CalWORKs for California yet: the increases since 1996 and the current income limits are missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-in-tanf",
    missing: ["federal_income_poverty_level", "monthly_work_expense_disregard_amount"],
    alsoMissing: ["the table for a parent with children holds only groups of one and six"],
    sentence: `Axiom can't calculate cash assistance for Indiana yet: the income limit and the deduction for work expenses are missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-ks-tanf",
    missing: ["shelter_group_i_applies", "shelter_group_ii_applies", "shelter_group_iii_applies", "shelter_group_iv_applies", "shelter_group_v_applies"],
    alsoMissing: ["the family's income, which no rule reads"],
    sentence: `Axiom can't calculate cash assistance for Kansas yet: its rules don't count a family's income, and a part for shelter is missing. ${CASH_OFFICE}`,
  },
  {
    // A family that pays rent in New York City got Albany's limit.
    program: "us-ny-tanf",
    missing: ["gross_earned_and_unearned_income_is_below_poverty_level"],
    alsoMissing: ["the rent limit of every county but Albany (rulespec-us#4551)"],
    sentence: `Axiom can't calculate cash assistance for New York yet: its rules use one county's rent limit for the whole State, and the part of the wages that doesn't count is missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-il-scretd",
    missing: ["senior_citizens_real_estate_deferred_tax_revolving_fund_available_amount"],
    sentence:
      "Axiom can't calculate the property tax deferral for Illinois yet: the amount the State's fund has available is missing, so the result would always be $0. " +
      "Your county collector can tell you whether you qualify and for how much.",
  },

  // -- Some results of a program, always -------------------------------------
  {
    program: "us-ut-tanf",
    missing: ["standard_needs_budget_for_household_size", "household_satisfies_other_fep_and_r986_100_eligibility_requirements"],
    outputs: [
      "ut_fep_eligible", "ut_fep_gross_income_eligible", "ut_fep_work_expense_allowance", "ut_fep_204_component_eligible",
      "financial_assistance_gross_countable_income_limit", "financial_assistance_gross_countable_income_eligible",
      "work_expense_allowance_deduction", "ut_fep_or_feptp_204_eligibility_component_met",
    ],
    under: ["ut_fep_payment_standard_amount", "ut_fep_payment_standard", "ut_fep_resources_eligible_output"],
    sentence: `Axiom can't say yet whether a family in Utah qualifies for cash assistance: the income limit is missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-ak-tanf",
    missing: [
      "resources_within_limits_under_7_aac_45_280", "applicable_deductions_and_disregards_from_income_under_7_aac_45_475_to_45_500",
      "low_shelter_cost_reduction_under_7_aac_45_527_to_45_530",
    ],
    alsoMissing: ["the amount in the State's own table: ak_atap is $924 where it says $923 (rulespec-us#4552)"],
    outputs: [
      "ak_atap", "ak_atap_eligible", "atap_initial_income_screen_met", "ak_atap_gross_income_eligible",
      "ak_atap_countable_income_for_income_eligibility", "countable_income_under_7_aac_45_470_b",
      "atap_payment_calculation_required_after_income_eligibility", "atap_income_excess_requires_denial_suspension_or_termination",
      "atap_income_excess_requires_denial_suspension_or_termination_under_gross_income_rule",
    ],
    under: ["ak_atap_maximum_payment", "ak_atap_need_standard", "ak_atap_resources_eligible"],
    sentence: `Axiom can give Alaska's maximum cash assistance by family size, but not a family's own amount yet: the deductions from income and the savings test don't reach it. ${CASH_OFFICE}`,
  },
  {
    program: "us-tx-tanf",
    missing: ["household_passes_recognizable_needs_test"],
    outputs: ["tx_tanf"],
    under: ["tx_tanf_payment_standard", "recommended_tanf_grant_amount", "recommended_tanf_grant_amount_for_month", "tanf_first_month_grant_amount"],
    sentence: `Axiom can't say yet whether a family in Texas qualifies for cash assistance: its rules don't apply the needs test. ${CASH_OFFICE}`,
  },
  {
    program: "us-fiit",
    missing: ["section_26_b_regular_tax_liability_before_credits", ...MINIMUM_TAX_CONDITIONS],
    outputs: FINAL_INCOME_TAX,
    under: ["regular_tax_before_credits"],
    sentence:
      "Axiom can't put together the final federal income tax yet: a step between the regular tax and the credits is missing. " +
      "Axiom can calculate the regular tax before credits. The IRS or a tax preparer can tell you the final amount.",
  },
  // The two credits, whatever the facts (paused-credits.ts).
  {
    program: TAX,
    missing: [],
    alsoMissing: ["questions about each child's Social Security number, other credits and a credit that was denied before"],
    outputs: CHILD_CREDIT.outputs,
    under: ["regular_tax_before_credits"],
    sentence: CHILD_CREDIT.sentence,
    brief: CREDITS_LEFT_OUT,
  },
  {
    program: TAX,
    missing: [],
    alsoMissing: ["questions about each child's Social Security number, income from investments and a credit that was denied before"],
    outputs: EARNED_CREDIT.outputs,
    under: ["regular_tax_before_credits"],
    sentence: EARNED_CREDIT.sentence,
    brief: CREDITS_LEFT_OUT,
  },

  // -- Some results of a program, where a fact is stated ---------------------
  {
    program: "us-ga-tanf",
    missing: ["allowable_earned_income_deductions"],
    when: {
      given: [
        "assistance_unit_included_income", "income_deemed_from_non_assistance_unit_members", "assistance_unit_has_employed_individual",
        // The amount doesn't read these, so wages stated here would be lost.
        "earned_income_from_primary_job", "earned_income_from_additional_jobs", "individual_is_employed",
      ],
    },
    outputs: [
      "ga_tanf_annual_benefit", "ga_tanf_monthly_benefit", "cash_assistance_benefit_amount_after_financial_eligibility",
      "cash_assistance_financial_eligibility_established", "financially_eligible_under_standard_of_need", "net_countable_income",
    ],
    sentence: `Axiom can't calculate Georgia's cash assistance for a family with income yet: the deduction from wages is missing, so the amount could be too low. ${CASH_OFFICE}`,
    without: `This is Georgia's amount for a family without income. Axiom can't calculate it with income yet: the deduction from wages is missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-tx-tanf",
    missing: ["household_adjusted_gross_income"],
    when: { given: ["household_adjusted_gross_income"] },
    outputs: ["tx_tanf", "recommended_tanf_grant_amount", "recommended_tanf_grant_amount_for_month", "tanf_first_month_grant_amount"],
    sentence: `Axiom can't calculate Texas's cash assistance for a family with income yet: the deductions from income are missing, so the amount could be wrong. ${CASH_OFFICE}`,
    without: `This is the Texas amount for a family without income. Axiom can't calculate it with income yet: the deductions from income are missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-ca-snap",
    missing: ["snap_initial_month_prorated_allotment"],
    when: { given: ["household_initial_month"] },
    outputs: [
      "snap_benefit", "snap_initial_month_issued_allotment", "prorated_allotment_rounded_down_to_whole_dollar",
      "monthly_issuance_after_minimum_prorated_allotment_rule",
    ],
    under: FULL_MONTH,
    answersWithout: true,
    sentence: FIRST_MONTH,
  },
  {
    program: "us-ny-snap",
    missing: ["snap_initial_month_prorated_allotment"],
    when: { given: ["household_initial_month"] },
    outputs: ["snap_benefit", "snap_initial_month_issued_allotment", "initial_month_benefit_level"],
    under: FULL_MONTH,
    answersWithout: true,
    sentence: FIRST_MONTH,
  },
  {
    // The rules do have the step (snap_allotment), but the published amount
    // goes past it. Its own result isn't right yet, either: it counts a day
    // too many, and a full month where nobody gave the day of application.
    program: "us-co-snap",
    missing: [],
    alsoMissing: [
      "the first month in the published amount: snap_benefit is the full month's snap_monthly_allotment",
      "the days in snap_allotment: the app ends a month on the next one's first day, and the rule adds a day to it",
    ],
    when: { given: ["initial_application_month", "application_date"] },
    outputs: [
      "snap_benefit", "snap_allotment", "snap_initial_month_prorated_allotment", "snap_initial_month_allotment_after_minimum_issuance",
      "snap_days_in_application_month", "snap_initial_month_proration_days", "snap_initial_month_proration_factor",
      "eligible_second_period_retroactive_prorated_benefit_amount",
    ],
    under: FULL_MONTH,
    answersWithout: true,
    sentence: FIRST_MONTH,
  },
];

export const FAMILIES: readonly Family[] = [
  {
    program: "us-ga-tanf",
    amounts: ["ga_tanf_annual_benefit", "ga_tanf_monthly_benefit"],
    facts: ["household_has_minor_or_pregnant_member"],
    question: "Is there a child under 18 in your family, or somebody who is pregnant?",
    none: `Georgia's cash assistance is for families with a child under 18 or somebody who is pregnant. ${CASH_OFFICE}`,
  },
  {
    program: "us-tx-tanf",
    amounts: [
      "tx_tanf_payment_standard", "maximum_grant_amount_allowed_for_household_size_and_composition",
      "recommended_tanf_grant_amount", "recommended_tanf_grant_amount_for_month", "tanf_first_month_grant_amount",
    ],
    facts: ["tanf_case_is_caretaker_without_second_parent", "tanf_case_is_caretaker_with_second_parent", "tanf_case_is_non_caretaker"],
    question: "Who takes care of the children: one parent, two parents, or neither of them?",
    none: `Texas's cash assistance is for families with children. ${CASH_OFFICE}`,
  },
  {
    // The fact is the same as Georgia's, but Alabama's State plan (2024, page 2)
    // names only a family with a dependent child.
    program: "us-al-tanf",
    amounts: ["al_tanf_annual_benefit", "al_tanf_monthly_benefit"],
    facts: ["household_has_minor_or_pregnant_member"],
    question: "Is there a child under 18 in your family, or one under 19 who is a full-time student?",
    none: `Alabama's cash assistance is for families with a child under 18, or under 19 for a full-time student. ${CASH_OFFICE}`,
  },
];

/** The sentence for a program that is stopped as a whole, or null. */
export const wholeStop = (slug: string): string | null =>
  STOPS.find((stop) => stop.program === slug && !stop.outputs)?.sentence ?? null;

/** The entries for some of a program's results, whatever the facts. */
export const partialStops = (slug: string): Stop[] => STOPS.filter((stop) => stop.program === slug && stop.outputs);

/** What to say of them where nobody asked for one: on the list of programs. */
export const stopNotes = (slug: string): string[] => [...new Set(partialStops(slug).map((stop) => stop.brief ?? stop.sentence))];

const names = (stops: readonly Stop[]) => new Set(stops.flatMap((stop) => stop.outputs ?? []));
type Facts = Readonly<Record<string, unknown>>;
type Members = ReadonlyArray<{ facts?: Facts }>;

/** A fact somebody stated: true, or an amount other than 0. The defaults of
 *  these facts are "no" and 0, so writing the default says nothing. */
const stated = (value: unknown) =>
  typeof value === "boolean" ? value : value !== undefined && value !== null && value !== "" && Number(value) !== 0;

/** Whether what was sent for one of these facts, about the family or a member,
 *  passes the check. */
const sent = (facts: Facts, members: Members, slots: readonly string[], check: (value: unknown) => boolean) =>
  [facts, ...members.map((m) => m.facts ?? {})].some((f) => slots.some((slot) => check(f[slot])));

/** The entries that hold for these facts, and those in `earlier`. */
export function activeStops(slug: string, facts: Facts = {}, members: Members = [], earlier: Iterable<Stop> = []): Stop[] {
  const before = new Set(earlier);
  return partialStops(slug).filter((stop) => before.has(stop) || !stop.when || sent(facts, members, stop.when.given, stated));
}

/** Why some results are missing from this one, for the card and the answer. */
export interface NotCalculated {
  /** The results left out: the published ones, and those the call named. */
  outputs: string[];
  reason: string;
}

type Published = { slug: string; certified_outputs: readonly string[]; primary_output: string; acknowledged_incomplete: readonly string[] };

export const notCalculated = (program: Published, stops: readonly Stop[], asked: readonly string[] = []): NotCalculated[] =>
  stops.map((stop) => {
    const among = (list: readonly string[]) => list.filter((name) => stop.outputs?.includes(name));
    return {
      outputs: among([...new Set([...program.certified_outputs, ...asked])]),
      reason: among(asked).length > 0 ? stop.sentence : stop.brief ?? stop.sentence,
    };
  });

/** The entries with the same words as one. */
export const together = (entries: readonly NotCalculated[]): NotCalculated[] =>
  [...new Set(entries.map((entry) => entry.reason))].map((reason) => ({ outputs: entries.filter((entry) => entry.reason === reason).flatMap((entry) => entry.outputs), reason }));

/** The entries about income that don't hold here, because none was stated. */
const withoutIncome = (slug: string, stops: readonly Stop[]) => partialStops(slug).filter((stop) => stop.without && !stops.includes(stop));

type Results = ReadonlyArray<{ name: string; value: unknown }>;

/** The program's entry in FAMILIES where every amount of it that these results
 *  give is $0 and no fact says "yes", or null. While a fact wasn't sent, its
 *  question stands in place of the $0; `answered` says that each of them is
 *  "no". */
export function familyAtZero(
  slug: string, stops: readonly Stop[], facts: Facts = {}, members: Members = [], results: Results
): (Family & { answered: boolean }) | null {
  const stopped = names(stops);
  const family = FAMILIES.find((entry) => entry.program === slug);
  const amounts = results.filter(({ name }) => family?.amounts.includes(name) && !stopped.has(name));
  if (!family || amounts.length === 0 || amounts.some(({ value }) => value !== 0) || sent(facts, members, family.facts, stated)) return null;
  return { ...family, answered: family.facts.every((slot) => sent(facts, members, [slot], (value) => value !== undefined && value !== null)) };
}

/** The sentences that stand under one result, looked up by itself. `none` is
 *  the family's, for a $0 that its answers leave. */
export function besideLookup(slug: string, stops: readonly Stop[], name: string, none?: string): NotCalculated[] {
  const reasons = none ? [none] : [
    ...partialStops(slug).filter((stop) => (!stop.when || stops.includes(stop)) && stop.under?.includes(name)).map((stop) => stop.brief ?? stop.sentence),
    ...withoutIncome(slug, stops).filter((stop) => stop.outputs!.includes(name)).map((stop) => stop.without!),
  ];
  return [...new Set(reasons)].map((reason) => ({ outputs: [], reason }));
}

/** The results that a program never gives, whatever the facts. */
export const neverGiven = (slug: string): Set<string> => names(partialStops(slug).filter((stop) => !stop.when));

/** What a program publishes without the results it never gives: for the
 *  system prompt, describe_program and list_programs. */
export function publishedResults(program: Published) {
  const never = neverGiven(program.slug);
  const given = (list: readonly string[]) => list.filter((name) => !never.has(name));
  return {
    primary_output: never.has(program.primary_output) ? null : program.primary_output,
    published_outputs: given(program.certified_outputs),
    acknowledged_incomplete: given(program.acknowledged_incomplete),
  };
}

/** What stands in place of a call that asked only for results that `stops` take
 *  out. */
export function stoppedCall(program: Published, stops: readonly Stop[], asked: readonly string[] = []) {
  const not_calculated = together(notCalculated(program, stops, asked));
  return {
    error: not_calculated.map(({ reason }) => reason).join(" "),
    kind: "result_stopped" as const,
    program: program.slug,
    not_calculated,
    hint:
      "Say in one short sentence that Axiom doesn't calculate this yet, and answer the rest of the question. The app prints the reason under your answer, so don't write it yourself. " +
      "Never put in an amount, a range or a limit from memory or worked out by you, and don't say $0, \"not met\" or \"not eligible\". Don't try again without a fact the user gave or with a deduction or limit of your own.",
  };
}

/** An earlier result without what is now taken out, for the history of an open
 *  chat; the same object where nothing is. */
export function cleanedResult(program: Published, args: { facts?: Facts; members?: Members }, result: Record<string, unknown>): Record<string, unknown> {
  const outputs = Array.isArray(result.outputs) ? (result.outputs as Array<{ name: string }>) : [{ name: String(result.name) }];
  const shown = outputs.map(({ name }) => name);
  const stops = activeStops(program.slug, args.facts, args.members).filter((stop) => shown.some((name) => stop.outputs!.includes(name)));
  if (stops.length === 0) return result;
  const stopped = names(stops);
  const kept = outputs.filter(({ name }) => !stopped.has(name));
  if (kept.length === 0) return stoppedCall(program, stops, shown);
  return {
    program: program.slug, period: result.period, primary_output: stopped.has(String(result.primary_output)) ? null : result.primary_output,
    // Only the values: a calculation's notes and checks can name what went.
    outputs: kept.map((output) => Object.fromEntries(Object.entries(output).filter(([key]) => /^(name|label|value|unit)$/.test(key)))),
    not_calculated: together(notCalculated(program, stops)),
  };
}

export type GivenResult = Omit<ShapedResult, "primary_output"> & { primary_output: string | null; not_calculated?: NotCalculated[] };

/** The one place where a result loses what `stops` names, before it leaves the
 *  server: the outputs, and every note or check that speaks of them. It says
 *  what is missing, under an amount without income that it is one, and under a
 *  $0 for want of a child who the program is for (`none`). `asked` are the
 *  results that the call named. */
export function withoutStopped(program: Published, result: ShapedResult, stops: readonly Stop[], none?: string, asked: readonly string[] = []): GivenResult {
  const labels = (none ? [none] : withoutIncome(program.slug, stops)
    .filter((stop) => result.outputs.some(({ name, value }) => value !== null && stop.outputs!.includes(name)))
    .map((stop) => stop.without!)
  ).map((reason) => ({ outputs: [] as string[], reason }));
  if (stops.length === 0) return labels.length > 0 ? { ...result, not_calculated: labels } : result;
  const stopped = names(stops);
  const kept = <T extends { name: string }>(list: T[]) => list.filter((item) => !stopped.has(item.name));
  const word = new RegExp(`\\b(${[...stopped].join("|")})\\b`);
  const outputs = kept(result.outputs).map((output) => ({
    ...output,
    ...(output.failed_because && { failed_because: kept(output.failed_because) }),
    ...(output.zero_because && { zero_because: kept(output.zero_because) }),
  }));
  const incomplete = outputs.filter((output) => output.acknowledged_incomplete).map((output) => output.name);
  const { unstated_ages, ...applied } = result.applied;
  // "X is $0, but your income wasn't given" is about the headline result. The
  // next one rests on the same income, and says so in its place.
  const next = outputs.find((output) => output.published_output && output.semantics !== "judgment");
  const notes = applied.notes.flatMap((note) => {
    if (!word.test(note)) return [note];
    return next?.value === 0 && note.startsWith(`WARNING: ${result.primary_output} is $0,`) ? [note.replace(result.primary_output, next.name)] : [];
  });
  return {
    ...result,
    primary_output: stopped.has(result.primary_output) ? null : result.primary_output,
    outputs,
    not_calculated: [...together(notCalculated(program, stops, asked)), ...labels],
    ...(result.member_checks && {
      member_checks: result.member_checks.map((member) => ({ ...member, ...(member.checks && { checks: kept(member.checks) }) })),
    }),
    applied: {
      ...applied,
      notes,
      ...(unstated_ages && {
        unstated_ages: unstated_ages.map((entry) => ({
          ...entry,
          passed: entry.passed.filter(({ rule }) => !stopped.has(rule)),
          results: entry.results.map(({ ages, outputs: values }) => ({
            ages, outputs: Object.fromEntries(Object.entries(values).filter(([name]) => !stopped.has(name))),
          })),
        })),
      }),
    },
    incomplete_note: incomplete.length > 0 ? `Flagged in the program spec as not fully encoded: ${incomplete.join(", ")}.` : null,
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => !stopped.has(name))),
  };
}
