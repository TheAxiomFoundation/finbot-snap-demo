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
  /** Holds only for a period that starts before this day. */
  before?: string;
  /** Holds only where the credit in `outputs` isn't certainly paid in full. */
  over?: CreditOverTax;
  /** The same question may be answered after all once the `given` fact is left
   *  out: a full month beside the first one. For the other entries, leaving it
   *  out would only hide the income. */
  answersWithout?: true;
  /** What the visitor reads in place of the results, and under the program's
   *  other ones: what is missing, and who can tell. */
  sentence: string;
  /** Facts that the sentence asks for. */
  waitsFor?: readonly string[];
  /** The credit that this result is a part of. Where that one is stopped with
   *  its own sentence, this entry's isn't shown beside it. */
  partOf?: string;
  /** The result to look up instead of an amount that the law has raised or
   *  replaced since. The program's page and the prompt don't name such an
   *  entry: nothing is missing. */
  instead?: string;
  /** Results that carry the sentence also when they are looked up alone: those
   *  that somebody could take for the missing one. */
  under?: readonly string[];
  /** For an entry about income: what stands under an amount for which none was
   *  stated, so that nobody takes it for the amount with income. */
  without?: string;
}

/** When a credit is certainly paid in full (`creditOverTax`): what is left of
 *  it after the tax is no more than what the law pays out at least. Names of
 *  results, but for `firstCredits`, `unpaidWhere` and `asks`, which are facts,
 *  and the three legal ids: their amounts come from the rule files of the
 *  release, through the catalogue. None of it is shown. */
export interface CreditOverTax {
  /** The regular tax. The minimum tax, which leaves more room for the credit,
   *  isn't counted. */
  tax: string;
  /** Other credits, as if every one of them came off the tax first. */
  firstCredits: readonly string[];
  children: string;
  /** What a high income takes off the credit. It is counted as if it came off
   *  the part that is paid out: that part can't be larger than the credit for
   *  the children themselves. */
  phaseOut: string;
  earnings: string;
  /** Paid out at most for each child, and at most this share of the earnings
   *  above this amount. */
  perChild: string;
  rate: string;
  above: string;
  /** Facts under which nothing is paid out. */
  unpaidWhere: readonly string[];
  /** What to ask while none of a line's facts was sent: first the earnings. */
  asks: ReadonlyArray<{ facts: readonly string[]; question: string }>;
  why: string;
  /** The credit gets smaller above this result, a limit on the `total` income.
   *  While nobody sent that one, and it must be above the limit already, the
   *  question stands in place of the credit. It is at least the earnings, and
   *  at least the income that the tax is on with the deduction for this filing
   *  status put back: legal ids by the status's code, as below. */
  highIncome: { limit: string; total: string; taxed: string; status: string; deductions: Readonly<Record<string, string>>; question: string };
  /** What the family reads in place of its credit. */
  sentence: string;
  /** Results that go with the credit from the same calculation. By themselves
   *  they are the most anybody gets per child, and stay. */
  alongside: readonly string[];
  /** Words in another entry's sentence that name the credit as shown, and the
   *  ones for where it isn't. */
  shown: readonly [string, string];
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
    under: ["tx_tanf_payment_standard"],
    sentence: `Axiom can't say yet whether a family in Texas qualifies for cash assistance: its rules don't apply the needs test. ${CASH_OFFICE}`,
  },
  {
    program: "us-fiit",
    missing: ["section_26_b_regular_tax_liability_before_credits", ...MINIMUM_TAX_CONDITIONS],
    outputs: FINAL_INCOME_TAX,
    under: ["regular_tax_before_credits"],
    sentence:
      "Axiom can't put together the final federal income tax yet: a step between the regular tax and the credits is missing. " +
      "The regular tax, the child tax credit and the earned income credit are shown one by one. The IRS or a tax preparer can tell you the final amount.",
  },

  {
    // 26 USC 24(d) pays out only a part of what is left of the child tax
    // credit after the tax, and the program doesn't hold that step. The other
    // way of 24(d)(1)(B)(ii), for three or more children, can pay more: such a
    // family may be stopped although it gets the full credit. The $500 for
    // other dependents is part of the credit and never of what is paid out.
    program: "us-fiit",
    missing: [],
    alsoMissing: ["the part of the child tax credit that is paid out (26 USC 24(d))"],
    outputs: ["ctc_after_advance_payments", "ctc_before_advance_payments"],
    over: {
      tax: "regular_tax_before_credits",
      firstCredits: [
        "foreign_tax_credit", "cdcc", "non_refundable_american_opportunity_credit", "lifetime_learning_credit", "savers_credit",
        "residential_clean_energy_credit", "energy_efficient_home_improvement_credit", "elderly_disabled_credit", "new_clean_vehicle_credit",
        "used_clean_vehicle_credit",
      ],
      children: "ctc_qualifying_children_under_subsection_h",
      phaseOut: "ctc_phaseout_amount",
      earnings: "earned_income",
      perChild: "us:policies/irs/rev-proc-2025-32/child-tax-credit#ctc_refundable_child_amount",
      rate: "us:statutes/26/24/d#ctc_refundable_phase_in_rate",
      above: "us:statutes/26/24/h#ctc_refundable_phase_in_threshold_under_subsection_h",
      // 24(d)(3): whoever leaves foreign earnings out of the income.
      unpaidWhere: ["taxpayer_claims_section_911_benefits", "election_made_for_foreign_earned_income", "election_made_for_housing_cost_amount"],
      asks: [
        {
          facts: ["employee_compensation_includible_in_gross_income", "net_earnings_from_self_employment_after_self_employment_tax_deduction"],
          question: "how much did you earn from work in the year",
        },
        { facts: ["taxable_income"], question: "what is your taxable income, after deductions" },
      ],
      highIncome: {
        limit: "ctc_phaseout_threshold",
        total: "adjusted_gross_income",
        taxed: "taxable_income",
        status: "filing_status",
        deductions: {
          0: "us:policies/irs/rev-proc-2025-32/standard-deduction#unmarried_individual_standard_deduction_amount",
          1: "us:policies/irs/rev-proc-2025-32/standard-deduction#joint_or_surviving_spouse_standard_deduction_amount",
          2: "us:policies/irs/rev-proc-2025-32/standard-deduction#married_filing_separately_standard_deduction_amount",
          3: "us:policies/irs/rev-proc-2025-32/standard-deduction#head_of_household_standard_deduction_amount",
          4: "us:policies/irs/rev-proc-2025-32/standard-deduction#joint_or_surviving_spouse_standard_deduction_amount",
        },
        question: "What is your total income for the year before deductions (your adjusted gross income)? The credit gets smaller for high incomes.",
      },
      why: "Axiom needs this for the child tax credit: when the credit is larger than your tax, you may get only part of the rest.",
      sentence:
        "The child tax credit is larger than your tax here, and you may get only part of the rest. Axiom can't calculate that part yet. " +
        "The IRS or a tax preparer can tell you the amount.",
      alongside: ["ctc_maximum_before_phaseout", "ctc_maximum_before_phase_out_under_subsection_h"],
      shown: [
        "The regular tax, the child tax credit and the earned income credit are shown one by one.",
        "The regular tax and the earned income credit are shown one by one.",
      ],
    },
    sentence:
      "Axiom can't calculate the child tax credit yet where it's larger than the tax and only part of the rest is paid out. " +
      "The IRS or a tax preparer can tell you the amount.",
  },
  {
    // The rules hold the $1,400 of 26 USC 24(h)(5), which 24(i)(1) raises with
    // prices every year. The IRS's amount for 2026 is in the program, but no
    // rule reads it.
    program: "us-fiit",
    missing: [],
    alsoMissing: ["the yearly increase of the refundable amount per child (26 USC 24(i)(1))"],
    outputs: ["ctc_refundable_maximum_under_subsection_h"],
    partOf: "ctc_after_advance_payments",
    sentence:
      "Axiom can't say yet how much of the child tax credit can be paid out: the yearly increase of that amount is missing. " +
      "The IRS or a tax preparer can tell you the amount.",
  },
  {
    // P.L. 119-21, section 70104(f): $2,200 per child for years beginning after
    // 2024. The rules hold it for every year from 2018.
    program: "us-fiit",
    missing: [],
    alsoMissing: ["the child tax credit's amount for the years 2018 to 2024"],
    before: "2025-01-01",
    outputs: [
      "ctc_after_advance_payments", "ctc_before_advance_payments", "ctc_maximum_before_phaseout", "ctc_maximum_before_phase_out_under_subsection_h",
    ],
    sentence:
      "Axiom can't calculate the child tax credit for years before 2025: the amount per child was different then. " +
      "The IRS or a tax preparer can tell you the amount for that year.",
  },
  {
    // 26 USC 24(b)(2), replaced by 24(h)(3) for years after 2017.
    program: "us-fiit",
    missing: [],
    alsoMissing: ["nothing that ctc_phaseout_threshold doesn't hold"],
    outputs: ["ctc_phaseout_threshold_base"],
    instead: "ctc_phaseout_threshold",
    sentence:
      "Axiom can't give this income limit: it's from before 2018. It can give the current one for the child tax credit, " +
      "and the IRS or a tax preparer can tell you more.",
  },
  ...["us-ca-snap", "us-ny-snap"].map((program): Stop => ({
    // 7 USC 2014(g)(1): $2,000 and $3,000, raised with prices since 2008.
    program,
    missing: [],
    alsoMissing: ["nothing that snap_asset_limit doesn't hold"],
    outputs: ["statutory_household_resource_limit_base_amount"],
    instead: "snap_asset_limit",
    sentence:
      "Axiom can't give this savings limit: it's the law's amount before the yearly increases. It can give the increased one, " +
      "and your State's SNAP office can tell you more.",
  })),

  // -- Some results of a program, where a fact is stated ---------------------
  {
    program: "us-fiit",
    missing: ["prior_deficiency_denial_without_required_eligibility_information"],
    when: { given: ["prior_deficiency_denial_without_required_eligibility_information"] },
    outputs: [
      "eitc", "eitc_allowed", "eitc_demographic_eligible", "eitc_before_eligibility", "eitc_phased_in", "eitc_maximum",
      "ctc_after_advance_payments", "ctc_before_advance_payments", "ctc_prior_claim_restriction_satisfied",
      "ctc_maximum_before_phaseout", "ctc_maximum_before_phase_out_under_subsection_h", "ctc_refundable_maximum_under_subsection_h",
      "income_tax_non_refundable_credits", ...FINAL_INCOME_TAX,
    ],
    sentence:
      "Axiom can't calculate the child tax credit and the earned income credit yet for somebody whose credit was denied before. " +
      "The IRS or a tax preparer can tell you whether you can claim them.",
  },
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
    none: `Georgia's cash assistance is for families with a child under 18 or somebody who is pregnant, so the amount here is $0. ${CASH_OFFICE}`,
  },
  {
    program: "us-tx-tanf",
    amounts: [
      "tx_tanf_payment_standard", "maximum_grant_amount_allowed_for_household_size_and_composition",
      "recommended_tanf_grant_amount", "recommended_tanf_grant_amount_for_month", "tanf_first_month_grant_amount",
    ],
    facts: ["tanf_case_is_caretaker_without_second_parent", "tanf_case_is_caretaker_with_second_parent", "tanf_case_is_non_caretaker"],
    question: "Who takes care of the children: one parent, two parents, or neither of them?",
    none: `Texas's cash assistance is for families with children, so the amount here is $0. ${CASH_OFFICE}`,
  },
  {
    // The fact is the same as Georgia's, but Alabama's State plan (2024, page 2)
    // names only a family with a dependent child.
    program: "us-al-tanf",
    amounts: ["al_tanf_annual_benefit", "al_tanf_monthly_benefit"],
    facts: ["household_has_minor_or_pregnant_member"],
    question: "Is there a child under 18 in your family, or one under 19 who is a full-time student?",
    none: `Alabama's cash assistance is for families with a child under 18, or under 19 for a full-time student, so the amount here is $0. ${CASH_OFFICE}`,
  },
];

/** The sentence for a program that is stopped as a whole, or null. */
export const wholeStop = (slug: string): string | null =>
  STOPS.find((stop) => stop.program === slug && !stop.outputs)?.sentence ?? null;

const entriesFor = (slug: string): Stop[] => STOPS.filter((stop) => stop.program === slug && stop.outputs);

/** The entries for some of a program's results, whatever the facts, that its
 *  page and the prompt name. */
export const partialStops = (slug: string): Stop[] => entriesFor(slug).filter((stop) => !stop.instead);

/** Whether an entry holds for every call. */
const always = (stop: Stop) => !stop.when && !stop.before && !stop.over;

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

const covers = (stop: Stop, other: Stop) => other.outputs!.every((name) => stop.outputs!.includes(name));

/** The entries that hold for these facts and a period that starts on `start`,
 *  and those in `earlier`. An entry whose results another one takes out as
 *  well is left to that one. One with `over` waits for the results
 *  (`creditOverTax`). */
export function activeStops(slug: string, facts: Facts = {}, members: Members = [], earlier: Iterable<Stop> = [], start?: string): Stop[] {
  const holds = (stop: Stop) =>
    always(stop) || Boolean(stop.when && sent(facts, members, stop.when.given, stated)) || Boolean(stop.before && start && start < stop.before);
  const seen = new Set(earlier);
  const active = entriesFor(slug).filter((stop) => seen.has(stop) || holds(stop));
  return active.filter((stop) => !active.some((other) => other !== stop && covers(other, stop)));
}

/** Why some results are missing from this one, for the card and the answer. */
export interface NotCalculated {
  /** The results left out: the published ones, and any other the call asked for. */
  outputs: string[];
  reason: string;
  /** The facts that the reason asks for. */
  waits_for?: readonly string[];
}

type Published = { slug: string; certified_outputs: readonly string[]; primary_output: string; acknowledged_incomplete: readonly string[] };

export const notCalculated = (program: Published, stops: readonly Stop[], asked: readonly string[] = []): NotCalculated[] =>
  stops.map((stop) => {
    const outputs = [...new Set([...program.certified_outputs, ...asked])].filter((name) => stop.outputs?.includes(name));
    return {
      // A result that isn't published is named by itself.
      outputs: outputs.length > 0 ? outputs : [...(stop.outputs ?? [])],
      reason: stop.sentence,
      ...(stop.waitsFor && { waits_for: stop.waitsFor }),
    };
  });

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

/** An amount from a rule file of the release (catalog.ts). */
export type RuleAmounts = Readonly<Record<string, { value: number; from: string; to?: string }>>;

/** The legal ids that the entries read from the rule files. */
export const RULE_AMOUNTS: readonly string[] = [
  ...new Set(STOPS.flatMap(({ over }) => (over ? [over.perChild, over.rate, over.above, ...Object.values(over.highIncome.deductions)] : []))),
];

/** The entry of a credit that is looked up by itself, or undefined. */
export const creditEntry = (slug: string, name: string): Stop | undefined =>
  entriesFor(slug).find((stop) => stop.over && stop.outputs!.includes(name));

/** The entry that takes the credit out of these results, or null where it is
 *  certainly paid in full: what is left of it after the tax is no more than
 *  the law pays out for these children and these earnings. While somebody
 *  still has to say what they earned, the income that the tax is on, or a
 *  high income's total, the sentence asks for it. A result that is absent
 *  counts as 0, and without `amounts` nothing counts as paid out. */
export function creditOverTax(
  slug: string, stops: readonly Stop[], facts: Facts = {}, members: Members = [], results: Results, start: string, amounts: RuleAmounts = {}
): Stop | null {
  const stop = entriesFor(slug).find(({ over }) => over);
  if (!stop?.over || names(stops).has(stop.outputs![0])) return null;
  const { over } = stop;
  const value = (name: string) => Number(results.find((result) => result.name === name)?.value ?? 0);
  const total = (slots: readonly string[]) => slots.reduce((sum, name) => sum + Math.max(0, Number(facts[name]) || 0), 0);
  const given = (slots: readonly string[]) => sent(facts, members, slots, (fact) => fact !== undefined && fact !== null);
  const outputs = [...stop.outputs!, ...over.alongside];
  const credit = Math.max(...stop.outputs!.map(value));
  if (credit <= 0) return null;
  const { highIncome } = over;
  if (!sent(facts, members, [highIncome.total], (fact) => Number(fact ?? 0) !== 0)) {
    // $0 beside an income above the limit is no answer. The deduction is the
    // one for 2026 in every year, and the largest where the status is unclear.
    const deduction = amounts[highIncome.deductions[String(facts[highIncome.status])]]?.value
      ?? Math.max(...Object.values(highIncome.deductions).map((id) => amounts[id]?.value ?? 0));
    const taxed = total([highIncome.taxed]);
    const least = Math.max(total(over.asks[0].facts), taxed && taxed + deduction);
    if (least > value(highIncome.limit)) return { ...stop, outputs, sentence: highIncome.question, waitsFor: [highIncome.total] };
  }
  const left = credit - Math.max(0, value(over.tax) - total(over.firstCredits));
  const amount = (id: string) => {
    const found = amounts[id];
    return found && found.from <= start && (!found.to || start <= found.to) ? found.value : null;
  };
  const [perChild, rate, above] = [amount(over.perChild), amount(over.rate), amount(over.above)];
  const paidOut = perChild === null || rate === null || above === null || sent(facts, members, over.unpaidWhere, stated)
    ? 0
    : Math.min(Math.max(0, perChild * value(over.children) - value(over.phaseOut)), rate * Math.max(0, value(over.earnings) - above));
  // Half a cent for the binary fractions of the comparison itself.
  if (left <= 0 || left <= paidOut + 0.005) return null;
  const open = over.asks.filter((ask) => !given(ask.facts));
  const question = open.map((ask) => ask.question).join(", and ");
  return {
    ...stop,
    outputs,
    sentence: question ? `${question[0].toUpperCase()}${question.slice(1)}? ${over.why}` : over.sentence,
    ...(question && { waitsFor: open.flatMap((ask) => ask.facts) }),
  };
}

/** Those among an answer's sentences that say again why a part is missing,
 *  beside the one for the whole credit. */
export const sentencesOfParts = (sentences: ReadonlySet<string>): string[] =>
  STOPS.filter(({ partOf, sentence }) =>
    partOf && sentences.has(sentence) && STOPS.some(({ over, outputs }) => over && outputs!.includes(partOf) && sentences.has(over.sentence))
  ).map(({ sentence }) => sentence);

/** The same sentence for where the credit is shown, or for where it isn't;
 *  null for a sentence that doesn't name it. An answer needs only the last. */
export function otherWording(reason: string): string | null {
  for (const { over } of STOPS) {
    if (!over) continue;
    const [shown, left] = over.shown;
    if (reason.includes(shown)) return reason.replace(shown, left);
    if (reason.includes(left)) return reason.replace(left, shown);
  }
  return null;
}

/** The sentences that stand under one result, looked up by itself. `none` is
 *  the family's, for a $0 that its answers leave. */
export function besideLookup(slug: string, stops: readonly Stop[], name: string, none?: string): NotCalculated[] {
  const reasons = none ? [none] : [
    ...partialStops(slug).filter((stop) => (always(stop) || stops.includes(stop)) && stop.under?.includes(name)).map((stop) => stop.sentence),
    ...withoutIncome(slug, stops).filter((stop) => stop.outputs!.includes(name)).map((stop) => stop.without!),
  ];
  return reasons.map((reason) => ({ outputs: [], reason }));
}

/** What a program publishes without the results it never gives: for the
 *  system prompt, describe_program and list_programs. */
export function publishedResults(program: Published) {
  const never = names(entriesFor(program.slug).filter(always));
  const given = (list: readonly string[]) => list.filter((name) => !never.has(name));
  return {
    primary_output: never.has(program.primary_output) ? null : program.primary_output,
    published_outputs: given(program.certified_outputs),
    acknowledged_incomplete: given(program.acknowledged_incomplete),
  };
}

export type GivenResult = Omit<ShapedResult, "primary_output"> & { primary_output: string | null; not_calculated?: NotCalculated[] };

/** The one place where a result loses what `stops` names, before it leaves the
 *  server: the outputs, and every note or check that speaks of them. It says
 *  what is missing, under an amount without income that it is one, and under a
 *  $0 for want of a child who the program is for (`none`). */
export function withoutStopped(program: Published, result: ShapedResult, active: readonly Stop[], none?: string): GivenResult {
  // An entry about a rule that nobody asked for says nothing here.
  const stops = active.filter((stop) => result.outputs.some(({ name }) => stop.outputs!.includes(name)));
  const amounts = withoutIncome(program.slug, stops);
  const labels = (none ? [none] : amounts
    .filter((stop) => !stops.some((other) => covers(stop, other)) && result.outputs.some(({ name, value }) => value !== null && stop.outputs!.includes(name)))
    .map((stop) => stop.without!)
  ).map((reason) => ({ outputs: [] as string[], reason }));
  if (stops.length === 0) return labels.length > 0 ? { ...result, not_calculated: labels } : result;
  const stopped = names(stops);
  const credit = stops.find((stop) => stop.over)?.over;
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
  const missing = notCalculated(program, stops, result.outputs.map((output) => output.name)).map((entry, i) => {
    const amount = amounts.find((stop) => covers(stop, stops[i]));
    if (amount) return { ...entry, reason: none ?? amount.without! };
    return credit ? { ...entry, reason: entry.reason.replace(...credit.shown) } : entry;
  });
  return {
    ...result,
    primary_output: stopped.has(result.primary_output) ? null : result.primary_output,
    outputs,
    not_calculated: [...missing, ...labels.filter(({ reason }) => !missing.some((entry) => entry.reason === reason))],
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
