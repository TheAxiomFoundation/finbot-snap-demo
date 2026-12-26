/**
 * Results the chatbot doesn't give, because the pinned rules leave out a step
 * that a family's answer rests on: a standard, an income limit or a deduction
 * that the law sets and nothing fills in, so that it counts as 0 or "no".
 *
 * One entry per gap, and nothing else in the app names these results. An entry
 * without `outputs` stops the whole program, as if it stood in PAUSED_PROGRAMS
 * (paused-programs.ts). An entry with `outputs` takes these out of every
 * result (`withoutStopped`), and the sentence stands in their place; the rest
 * of the program stays.
 *
 * To bring a result back, delete its entry once the pinned release fills the
 * gap; no other code needs an edit. A release that fills it no longer takes the
 * `missing` input, and the test of this list then fails with the entry's name.
 */
import type { ShapedResult } from "./request-builder";

export interface Stop {
  program: string;
  /** The program's inputs that hold the gap: nobody is asked for them, and no
   *  rule fills them in. */
  missing: readonly string[];
  /** Rule names, published or not: the wrong result and every rule on the way
   *  to it that reads the gap. Absent: the whole program. */
  outputs?: readonly string[];
  /** Absent: always. Otherwise only where one of the `given` facts is stated,
   *  and, with `needs`, not a fact from each of its groups. */
  when?: { given: readonly string[]; needs?: ReadonlyArray<readonly string[]> };
  /** The same question may be answered after all once the `given` fact is left
   *  out: a full month beside the first one. For the other entries, leaving it
   *  out would only hide the income. */
  answersWithout?: true;
  /** What the visitor reads in place of the results, and under the program's
   *  other ones: what is missing, and who can tell. */
  sentence: string;
  /** Results that carry the sentence also when they are looked up alone. */
  under?: readonly string[];
  /** For an entry about income: what stands under an amount for which none was
   *  stated, so that nobody takes it for the amount with income. */
  without?: string;
  /** What to ask when that amount comes out at $0: without income it can't, so
   *  a fact about the family is missing. */
  zeroAsks?: string;
}

const CASH_OFFICE = "Your State's cash assistance office can tell you whether you qualify and for how much.";
const noStandard = (state: string) =>
  `Axiom can't calculate cash assistance for ${state} yet: the standard its rules measure against is missing, so the result would always be $0. ${CASH_OFFICE}`;
const FIRST_MONTH =
  "Axiom can't calculate the SNAP amount for the first month yet: that month is counted from the day you apply, and this step is missing. " +
  "It can calculate a full month. Your State's SNAP office can tell you the amount for the first one.";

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
  { program: "us-az-tanf", missing: ["federal_poverty_level_for_payment_standard_base_year"], sentence: noStandard("Arizona") },
  { program: "us-ct-tanf", missing: ["federal_poverty_level"], sentence: noStandard("Connecticut") },
  { program: "us-de-tanf", missing: ["applicable_tanf_standard_of_need"], sentence: noStandard("Delaware") },
  {
    program: "us-ca-tanf",
    missing: ["cost_of_living_adjustment_to_monthly_aid_payment_under_section_11453_and_paragraph_2", "maximum_aid_payment_under_section_11450"],
    sentence: `Axiom can't calculate CalWORKs for California yet: the increases since 1996 and the current income limits are missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-in-tanf",
    missing: ["federal_income_poverty_level", "monthly_work_expense_disregard_amount"],
    sentence: `Axiom can't calculate cash assistance for Indiana yet: the income limit and the deduction for work expenses are missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-ks-tanf",
    missing: ["shelter_group_i_applies", "shelter_group_ii_applies", "shelter_group_iii_applies", "shelter_group_iv_applies", "shelter_group_v_applies"],
    sentence: `Axiom can't calculate cash assistance for Kansas yet: its rules don't count a family's income, and a part for shelter is missing. ${CASH_OFFICE}`,
  },
  {
    // The rent table holds one county, Albany: a family that pays rent in New
    // York City got its limit.
    program: "us-ny-tanf",
    missing: ["gross_earned_and_unearned_income_is_below_poverty_level"],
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
    missing: ["standard_needs_budget_for_household_size"],
    outputs: [
      "ut_fep_eligible", "ut_fep_gross_income_eligible", "ut_fep_work_expense_allowance", "ut_fep_204_component_eligible",
      "financial_assistance_gross_countable_income_limit", "financial_assistance_gross_countable_income_eligible",
      "work_expense_allowance_deduction", "ut_fep_or_feptp_204_eligibility_component_met",
    ],
    under: ["ut_fep_payment_standard_amount", "ut_fep_payment_standard"],
    sentence: `Axiom can't say yet whether a family in Utah qualifies for cash assistance: the income limit is missing. ${CASH_OFFICE}`,
  },
  {
    program: "us-ak-tanf",
    missing: ["resources_within_limits_under_7_aac_45_280", "applicable_deductions_and_disregards_from_income_under_7_aac_45_475_to_45_500"],
    outputs: [
      "ak_atap", "ak_atap_eligible", "atap_initial_income_screen_met", "ak_atap_gross_income_eligible",
      "ak_atap_countable_income_for_income_eligibility", "countable_income_under_7_aac_45_470_b",
      "atap_payment_calculation_required_after_income_eligibility", "atap_income_excess_requires_denial_suspension_or_termination",
      "atap_income_excess_requires_denial_suspension_or_termination_under_gross_income_rule",
    ],
    under: ["ak_atap_maximum_payment"],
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
    missing: ["section_26_b_regular_tax_liability_before_credits"],
    outputs: FINAL_INCOME_TAX,
    sentence:
      "Axiom can't put together the final federal income tax yet: a step between the regular tax and the credits is missing. " +
      "The regular tax, the child tax credit and the earned income credit are shown one by one. The IRS or a tax preparer can tell you the final amount.",
  },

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
      needs: [["allowable_earned_income_deductions"]],
    },
    outputs: [
      "ga_tanf_annual_benefit", "ga_tanf_monthly_benefit", "cash_assistance_benefit_amount_after_financial_eligibility",
      "cash_assistance_financial_eligibility_established", "financially_eligible_under_standard_of_need", "net_countable_income",
    ],
    sentence: `Axiom can't calculate Georgia's cash assistance for a family with income yet: the deduction from wages is missing, so the amount could be too low. ${CASH_OFFICE}`,
    without: `This is Georgia's amount for a family without income. Axiom can't calculate it with income yet: the deduction from wages is missing. ${CASH_OFFICE}`,
    zeroAsks: "Is there a child under 18 in your family, or somebody who is pregnant?",
  },
  {
    program: "us-tx-tanf",
    missing: ["household_adjusted_gross_income"],
    when: { given: ["household_adjusted_gross_income"] },
    outputs: ["tx_tanf", "recommended_tanf_grant_amount", "recommended_tanf_grant_amount_for_month", "tanf_first_month_grant_amount"],
    sentence: `Axiom can't calculate Texas's cash assistance for a family with income yet: the deductions from income are missing, so the amount could be wrong. ${CASH_OFFICE}`,
    without: `This is the Texas amount for a family without income. Axiom can't calculate it with income yet: the deductions from income are missing. ${CASH_OFFICE}`,
    zeroAsks: "Who takes care of the children: one parent, two parents, or neither of them?",
  },
  {
    program: "us-ca-snap",
    missing: ["snap_initial_month_prorated_allotment"],
    when: { given: ["household_initial_month"] },
    outputs: [
      "snap_benefit", "snap_initial_month_issued_allotment", "prorated_allotment_rounded_down_to_whole_dollar",
      "monthly_issuance_after_minimum_prorated_allotment_rule",
    ],
    answersWithout: true,
    sentence: FIRST_MONTH,
  },
  {
    program: "us-ny-snap",
    missing: ["snap_initial_month_prorated_allotment"],
    when: { given: ["household_initial_month"] },
    outputs: ["snap_benefit", "snap_initial_month_issued_allotment", "initial_month_benefit_level"],
    answersWithout: true,
    sentence: FIRST_MONTH,
  },
];

/** The sentence for a program that is stopped as a whole, or null. */
export const wholeStop = (slug: string): string | null =>
  STOPS.find((stop) => stop.program === slug && !stop.outputs)?.sentence ?? null;

/** The entries for some of a program's results, whatever the facts. */
export const partialStops = (slug: string): Stop[] => STOPS.filter((stop) => stop.program === slug && stop.outputs);

const names = (stops: readonly Stop[]) => new Set(stops.flatMap((stop) => stop.outputs ?? []));
type Facts = Readonly<Record<string, unknown>>;
type Members = ReadonlyArray<{ facts?: Facts }>;

/** A fact somebody stated: true, or an amount other than 0. The defaults of
 *  these facts are "no" and 0, so writing the default says nothing. */
const stated = (value: unknown) =>
  typeof value === "boolean" ? value : value !== undefined && value !== null && value !== "" && Number(value) !== 0;

const covers = (stop: Stop, other: Stop) => other.outputs!.every((name) => stop.outputs!.includes(name));

/** The entries that hold for these facts, and those in `earlier`. An entry
 *  whose results another one takes out as well is left to that one. */
export function activeStops(slug: string, facts: Facts = {}, members: Members = [], earlier: Iterable<Stop> = []): Stop[] {
  const has = (slot: string) => [facts, ...members.map((m) => m.facts ?? {})].some((f) => stated(f[slot]));
  const holds = ({ when }: Stop) =>
    !when || (when.given.some(has) && !when.needs?.every((group) => group.some(has)));
  const before = new Set(earlier);
  const active = partialStops(slug).filter((stop) => before.has(stop) || holds(stop));
  return active.filter((stop) => !active.some((other) => other !== stop && covers(other, stop)));
}

/** Why some results are missing from this one, for the card and the answer. */
export interface NotCalculated {
  /** The results left out: the published ones, and any other the call asked for. */
  outputs: string[];
  reason: string;
}

type Published = { slug: string; certified_outputs: readonly string[]; primary_output: string; acknowledged_incomplete: readonly string[] };

export const notCalculated = (program: Published, stops: readonly Stop[], asked: readonly string[] = []): NotCalculated[] =>
  stops.map((stop) => ({
    outputs: [...new Set([...program.certified_outputs, ...asked])].filter((name) => stop.outputs?.includes(name)),
    reason: stop.sentence,
  }));

/** The entries about income that don't hold here, because none was stated. */
const withoutIncome = (slug: string, stops: readonly Stop[]) => partialStops(slug).filter((stop) => stop.without && !stops.includes(stop));

/** The sentences that stand under one result, looked up by itself. */
export const besideLookup = (slug: string, stops: readonly Stop[], name: string): NotCalculated[] => [
  ...stops.filter((stop) => stop.under?.includes(name)).map((stop) => stop.sentence),
  ...withoutIncome(slug, stops).filter((stop) => stop.outputs!.includes(name)).map((stop) => stop.without!),
].map((reason) => ({ outputs: [], reason }));

/** The question to ask in place of an amount that comes out at $0 although no
 *  income was stated, or null. A result that `stops` takes out doesn't count:
 *  Texas's grant after the needs test is always $0. */
export function questionForZero(slug: string, stops: readonly Stop[], results: ReadonlyArray<{ name: string; value: unknown }>): string | null {
  const stopped = names(stops);
  const zeros = results.filter(({ name, value }) => value === 0 && !stopped.has(name)).map(({ name }) => name);
  return withoutIncome(slug, stops).find((stop) => zeros.some((name) => stop.outputs!.includes(name)))?.zeroAsks ?? null;
}

/** What a program publishes without the results it never gives: for the
 *  system prompt, describe_program and list_programs. */
export function publishedResults(program: Published) {
  const never = names(partialStops(program.slug).filter((stop) => !stop.when));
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
 *  what is missing, and under an amount without income that it is one. */
export function withoutStopped(program: Published, result: ShapedResult, stops: readonly Stop[]): GivenResult {
  const amounts = withoutIncome(program.slug, stops);
  const labels = amounts
    .filter((stop) => !stops.some((other) => covers(stop, other)) && result.outputs.some(({ name, value }) => value !== null && stop.outputs!.includes(name)))
    .map((stop) => ({ outputs: [], reason: stop.without! }));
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
    not_calculated: [
      ...notCalculated(program, stops, result.outputs.map((output) => output.name)).map((entry, i) => ({
        ...entry, reason: amounts.find((stop) => covers(stop, stops[i]))?.without ?? entry.reason,
      })),
      ...labels,
    ],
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
