/**
 * Optional per-program overrides, applied on top of the generated catalog.
 *
 * The catalog generator (scripts/generate-catalog.ts) derives display names,
 * descriptions, and primary outputs heuristically from the release manifest
 * and compiled artifacts. When a heuristic picks wrong for a specific program,
 * override it here instead of special-casing the generator. Keys are artifact
 * slugs (`us-co-snap`, `us-fiit`). Everything degrades gracefully when absent.
 */

/** A curated default the law itself changes on a date: `value` for
 *  evaluation periods that start before `before` (ISO date), `otherwise`
 *  from that date on. For statutory date tests the encoding takes as inputs
 *  (a provision's sunset), so a fixed value can't be right in every year. */
export interface PeriodDefault {
  before: string;
  value: boolean | number | string;
  otherwise: boolean | number | string;
}

export interface ProgramOverlay {
  display_name?: string;
  description?: string;
  /** Rule name (not legal id) of the headline output. */
  primary_output?: string;
  /** Starter prompts surfaced on the chat home when this program is featured. */
  starters?: string[];
  /** Curated input-slot defaults, applied last (provenance: "overlay").
   *  Reserved for facts the encoding models as inputs but that are properties
   *  of the law or of virtually every real scenario — law-variant switches
   *  (which statute regime applies this period) and always-true
   *  administrative facts. Never household-specific facts. Each entry should
   *  say why. Disclosed in describe_program and on /programs. */
  default_overrides?: Record<string, boolean | number | string | PeriodDefault>;
  /** Limitations disclosed once on the relevant program's tool result. */
  notes?: string[];
  /** What an input means, for the assistant, where its name leaves it open:
   *  one short sentence each, by input name. Shown by describe_program. */
  hints?: Record<string, string>;
}

/** Defaults applied to ANY program that has the slot (before per-program
 *  overrides). Only for facts that are administratively true for essentially
 *  every user of this app — asking about a state's program presumes applying
 *  in that state — and for amounts the law fixes for everyone. */
export const GLOBAL_DEFAULT_OVERRIDES: Record<string, boolean | number | string> = {
  // 7 CFR 273.3 residency: the household applies in the state it lives in.
  household_lives_in_application_state: true,
  // The Federal minimum wage, $7.25 an hour since July 2009 (29 USC
  // 206(a)(1)(C)). The SNAP encodings take it as an input. 7 CFR
  // 273.7(b)(1)(vii) exempts from the work rules a person "earning weekly
  // wages at least equal to the Federal minimum wage multiplied by 30 hours"
  // (7 USC 2015(d)(2)(E): the FLSA "minimum hourly rate"); 273.5(b)(5),
  // 273.7(i)(3)(vii) and 273.7(j)(3) use the same wage times 20 or 30 hours.
  // At 0, $0 a week met those tests: no member of us-al/fl/ga/ma/nc/sc/tn-
  // snap was ever subject to the ABAWD time limit or the voluntary quit
  // rule, and in every SNAP program a student self-employed 20 hours a week
  // was exempt with no earnings. Each test names the Federal rate, so a
  // higher state minimum wage doesn't apply to it, whatever the slot's name
  // says.
  federal_or_state_minimum_wage: 7.25,
  federal_minimum_wage: 7.25,
  // Proration inputs (e.g. KS TANF): a full ongoing month. day=1 with 31
  // days makes the proration ratio exactly 1 for any month; defaults of 0
  // zero the benefit instead.
  days_in_month: 31,
  application_day_of_month: 1,
  // 7 CFR 273.7(a) general work requirement: the compliant judgment is a
  // conjunction of procedural facts that are administratively true for a
  // fresh applicant — the state agency registers members at application
  // (273.7(a)(2)(i)), and the "if assigned / if referred / if offered"
  // conditionals are vacuously satisfied before any assignment exists.
  // Left at false they zero every non-exempt adult's benefit in programs
  // that compose the work gate (e.g. us-ny-snap), while programs that don't
  // compose it stay unaffected — the source of cross-state $0 flakes.
  // Genuine noncompliance is still expressible by setting one false.
  member_registered_for_work_or_registered_by_state: true,
  member_participated_in_snap_et_if_assigned: true,
  member_participated_in_workfare_if_assigned: true,
  member_provided_employment_status_or_availability_information: true,
  member_reported_to_referred_suitable_employer_if_referred: true,
  member_accepted_bona_fide_suitable_employment_offer_if_offered: true,
  // Colorado's encoding spells the same 273.7(a) compliance facts its own
  // way (10 CCR 2506-1 restates the federal rule). Off the certified path
  // today, but cover them so a future artifact pin promoting them cannot
  // silently reintroduce the $0 flake, and so describe_program never shows
  // a fresh applicant as compliant and noncompliant on the same legal fact.
  member_registered_for_work_at_initial_application_or_recognition_by_required_signature: true,
  member_registered_for_work_at_recognition_by_required_signature: true,
  member_provided_eligibility_technician_sufficient_employment_status_or_availability_information: true,
  member_reported_to_employer_if_referred_by_local_office_and_potential_employment_was_suitable: true,
  member_accepted_offer_of_suitable_employment: true,
};

export const CATALOG_OVERLAY: Record<string, ProgramOverlay> = {
  "us-ca-snap": {
    default_overrides: {
      // USDA FNS BBCE chart, June 2026: California confers BBCE on all
      // households through a pamphlet (PUB 275), subject to its 200% limit.
      // The compiled MCE path retains its member and household exclusions.
      // https://fns-prod.azureedge.us/sites/default/files/resource-files/BBCE-States-Chart-June2026.pdf
      household_was_issued_pub_275: true,
    },
  },
  "us-co-snap": {
    // USDA FNS BBCE chart, June 2026, lists an application notice for all
    // Colorado households at 200%. Do not default the corresponding flag:
    // this artifact's income path ignores expanded_categorical_eligibility_barred
    // (10 CCR 2506-1 4.206(C)(2)(c)), including an active SNAP IPV exclusion.
    // The tools give no "$0" or "not eligible" for Colorado instead
    // (snap-undetermined.ts).
    // https://fns-prod.azureedge.us/sites/default/files/resource-files/BBCE-States-Chart-June2026.pdf
    // 10 CCR 2506-1, sections 4.404 to 4.410.
    hints: {
      dependent_care_expenses_paid: "Only the care that somebody needs for work, looking for work, or training or education that prepares for work, as it's billed, also if it isn't paid yet.",
      average_monthly_child_support_paid: "Only support that a court order or another legal duty requires.",
      estimated_monthly_child_support_paid: "Only support that a court order or another legal duty requires.",
      verified_higher_homeless_shelter_costs: "False if the household would rather have the State's fixed amount for homeless households.",
      temporary_absence_for_allowed_reason_with_intent_to_return: "True only if they left for work, training, illness or a disaster and plan to go back.",
      total_medical_expenses: "Only the bills of members who are 60 or over or disabled.",
      household_pays_sewer_utility_cost: "A septic tank counts like sewer.",
      nonprofit_gifts_received_in_fiscal_quarter: "Only for the month in which the gift comes.",
      vacation_sick_or_bonus_pay: "After a job has ended, only what comes in installments. A single payment counts as savings.",
      gifts_from_other_sources: "Only gifts that can be expected.",
      household_goods_personal_effects_life_insurance_and_exempt_livestock_value: "Enter each thing once in the total and at most once among what's exempt.",
      household_member_use_resource_value: "Enter each thing once in the total and at most once among what's exempt.",
      transferred_resources_sold_or_traded_at_or_near_fair_market_value: "Only if everything that was given or sold away went at about its value. If something was given away too, leave this out.",
      real_property_current_assessed_valuation: "With an assessed value alone the app needs the county's full value. Ask for the actual value on the assessment notice.",
      household_intends_to_build_permanent_home_on_property: "True only if the household owns no home. With a home, the land may count: refer the user to the county office.",
    },
  },
  "us-ma-snap": {
    notes: ["Axiom can't apply Massachusetts's broad-based categorical eligibility yet. A $0 for a household with gross income above the 130% limit but within the state's higher BBCE limit is not a determination; it may still qualify."],
  },
  "us-fl-snap": {
    notes: ["Axiom can't apply Florida's broad-based categorical eligibility yet. A $0 for a household with gross income above the 130% limit but within the state's higher BBCE limit is not a determination; it may still qualify."],
  },
  "us-al-snap": {
    notes: ["Axiom's Alabama SNAP encoding takes categorical eligibility as an unchecked input, which this assistant can't set."],
  },
  "us-tn-snap": {
    notes: ["Axiom's Tennessee SNAP encoding takes categorical eligibility as an unchecked input, which this assistant can't set."],
  },
  "us-oasdi-wage-tax": {
    // 26 USC 3121(a)(1) stops taxable wages at the contribution and benefit
    // base, which SSA set at $184,500 for 2026 (90 FR 49047). The limit applies
    // to each employer's wages, and an employer who takes over the business
    // during the year counts what the earlier one paid. Its rule is encoded for
    // single payments, and 3101(a) doesn't read it (rulespec-us#951), so
    // $250,000 from one employer gives $15,500 where the tax is $11,439.
    //
    // 26 USC 3101(c) exempts wages that an international agreement leaves
    // exclusively to the other country's social security system. The program
    // has no input for that.
    notes: [
      "Axiom doesn't apply the wage limit on Social Security tax yet. Usually, count wages from each employer only up to the annual limit for the year you ask about. In 2026 that limit is $184,500. If the business got a new owner during the year, what the old owner paid you may count toward the same limit.",
      "Axiom doesn't check whether an agreement with another country covers your job. If your pay is under that country's social security system instead of the US one, this tax may not be due.",
    ],
  },
  "us-il-scretd": {
    // 320 ILCS 30/2(a) sets a maximum household income for a "Qualified
    // Taxpayer", and 30/3 lets "a taxpayer" apply. The rule for
    // qualified_taxpayer tests the income; il_scretd_deferral_amount doesn't
    // read that rule.
    //
    // 320 ILCS 30/3: the collector "may use" eligibility for the assessment
    // freeze as qualification for items (a), 65 by June 1, and (c), three
    // years of owning and living in qualifying property in Illinois. The
    // deferral amount takes it for both. The rule for qualified_taxpayer
    // doesn't: it asks for the age and the certification themselves.
    notes: [
      "Axiom gives the deferral amount without applying Illinois's household income limit. Ask your county collector whether your income is within it.",
      "When calculating the deferral amount, Axiom takes eligibility for the senior assessment freeze as proof that you'll be 65 by June 1 and that you've owned and lived in an Illinois home for the last three years. Ask your county collector whether they accept it.",
    ],
  },
  "us-fiit": {
    // The tax by the brackets. The outputs after it hold a credit or the
    // alternative minimum tax, which the chatbot doesn't give yet
    // (withheld-results.ts).
    primary_output: "regular_tax_before_credits",
    default_overrides: {
      // §24(h) (TCJA as amended by OBBBA — $2,200/child, $400k/$200k
      // thresholds) applies to every 2026 return; the encoding models its
      // applicability as an input. Without this the defaults compute the
      // permanent-law text ($1,000/child, $75k/$110k thresholds).
      ctc_subsection_h_special_rules_apply: true,
      // A normal calendar-year return is a full 12-month taxable year; the
      // CTC full-year requirement reads taxable_year_months and the EITC
      // demographic test reads the boolean twin.
      taxable_year_months: 12,
      taxable_year_is_full_12_months: true,
      // Everyone this app answers files an individual return (Form 1040);
      // estates and trusts (Form 1041) are out of scope. 26 USC 151 and the
      // §55 domain test the taxpayer being an individual as an input; left
      // at false it withheld the senior deduction from a 70-year-old filer
      // whose compute omitted the fact.
      taxpayer_is_individual: true,
      // 26 USC 151(d)(5)(C)(i) (P.L. 119-21): the senior deduction applies
      // to "a taxable year beginning before January 1, 2029". The encoding
      // takes that date test as an input; left at false it withheld the
      // deduction from every 2026 return whose compute omitted the fact.
      taxable_year_begins_before_senior_deduction_termination: {
        before: "2029-01-01",
        value: true,
        otherwise: false,
      },
      // 26 USC 151(d)(5)(A): "In the case of a taxable year beginning after
      // December 31, 2017", the exemption amount "means zero" (no end date
      // since P.L. 119-21). The encoding takes that date test as an input;
      // left at false, exemption_amount read the $2,000 base, so lookup_value
      // gave $2,000 for 2026 and §55 added it back into amt_income.
      taxable_year_begins_after_exemption_amount_zero_start: {
        before: "2018-01-01",
        value: false,
        otherwise: true,
      },
    },
  },
};

/** Shared copy for program pages, describe_program, and computation cards.
 *  Period-dependent limitations (annual updates not encoded yet) come from
 *  the catalog instead — see src/lib/annual-updates.ts. */
export function programDisclosures(program: { slug: string; program_id: string }): string[] {
  return [...(CATALOG_OVERLAY[program.slug]?.notes ?? [])];
}
