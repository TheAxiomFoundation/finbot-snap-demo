/**
 * Results that rest on a number which the pinned release doesn't have, or has
 * in a table that the calculation doesn't read. It is an input that nobody
 * states, and its default makes them wrong:
 *
 * - Cash assistance in Arizona, Connecticut and Delaware, whose rules measure
 *   against the poverty level, and in California, Florida, Indiana and Utah,
 *   whose payment or income test leaves out a figure of the State.
 * - Cash assistance in Alaska and Georgia for a family with income: the rules
 *   take the deductions from earnings as an input.
 * - SNAP's first month in California and New York, when a household may get
 *   only a part: the rules take that share as an input.
 *
 * Such an output goes out without a value, and with the reason. Every other
 * output of the same calculation goes out as it is. Which outputs rest on a
 * number is read from the compiled rules by scripts/missing-numbers.ts, which
 * also says how a number comes off the list.
 */
import lists from "./missing-number-outputs.json";
import { formatValue } from "./money";
import { computeProgram as calculate, type BuildOptions, type Facts, type ShapedOutput, type ShapedResult } from "./request-builder";

const OUTPUTS: Record<string, Record<string, string[]>> = lists;
interface Missing {
  input: string;
  /** What the rules need the number for. */
  basis?: string;
  /** Or the whole reason, where "don't have that number" wouldn't be true. */
  says?: string;
  /** Only when one of these facts is stated as yes or above 0. */
  when?: string[];
}
const CASH: Record<string, { state: string; office?: string; numbers: Missing[] }> = {
  "us-ak-tanf": {
    state: "Alaska",
    numbers: [{
      input: "applicable_deductions_and_disregards_from_income_under_7_aac_45_475_to_45_500",
      says: "Axiom can't calculate cash assistance in Alaska for a family with income yet. Axiom's rules don't have the deductions from wages, so the amount could come out too low.",
      when: ["total_gross_monthly_income", "total_nonexempt_gross_monthly_income"],
    }],
  },
  "us-az-tanf": {
    state: "Arizona",
    numbers: [
      { input: "federal_poverty_level_for_payment_standard_base_year", basis: "The payment standard is a share of the 1992 poverty level" },
      { input: "current_federal_poverty_level_for_caretaker_relative_family_size", basis: "The income limit is a share of the current poverty level" },
    ],
  },
  "us-ct-tanf": {
    state: "Connecticut",
    numbers: [
      { input: "federal_poverty_level", basis: "The need standard is 55 percent of the poverty level" },
      // The rules read it for such a family only.
      { input: "payment_standard_for_family", basis: "In subsidized housing, 8 percent of the payment standard counts as income. That calculation needs a figure of its own", when: ["family_living_in_subsidized_housing"] },
    ],
  },
  "us-ca-tanf": {
    state: "California",
    office: "The county's CalWORKs office",
    numbers: [
      { input: "cost_of_living_adjustment_to_monthly_aid_payment_under_section_11453_and_paragraph_2", says: "Axiom can't calculate cash assistance in California yet. The calculation leaves out the cost-of-living adjustments to the payment." },
      { input: "maximum_aid_payment_under_section_11450", says: "Axiom's income test for new applicants leaves out the State's maximum aid payment." },
      { input: "income_reporting_threshold_under_sections_11265_3_and_11265_47", says: "Axiom's income test for families already on aid leaves out the State's reporting threshold." },
    ],
  },
  "us-de-tanf": { state: "Delaware", numbers: [{ input: "applicable_tanf_standard_of_need", basis: "The need standard is 75 percent of the poverty level" }] },
  "us-fl-tca": {
    state: "Florida",
    numbers: [
      { input: "applicable_budget_standard", says: "Axiom can't calculate cash assistance in Florida yet. The payment depends on what the family pays for housing, and the calculation leaves that out." },
      { input: "appropriate_eligibility_standard", says: "Axiom's gross income test for Florida leaves out the State's limit." },
    ],
  },
  "us-ga-tanf": {
    state: "Georgia",
    numbers: [{
      input: "allowable_earned_income_deductions",
      says: "Axiom can't calculate cash assistance in Georgia for a family with income yet. The calculation leaves out the deduction for earnings, so the amount could come out too low.",
      when: ["assistance_unit_included_income", "income_deemed_from_non_assistance_unit_members", "assistance_unit_has_employed_individual", "individual_is_employed", "earned_income_from_primary_job", "earned_income_from_additional_jobs"],
    }],
  },
  "us-in-tanf": {
    state: "Indiana",
    numbers: [
      // Taken as unstated too for a size that the table lacks (withoutSize).
      { input: "participating_members", says: "Axiom can't calculate cash assistance in Indiana yet. Its payment table in Axiom's rules leaves out most family sizes." },
      { input: "monthly_work_expense_disregard_amount", says: "Axiom's calculation for Indiana leaves out the deduction for work expenses, so an amount for a family with earnings could come out too low.", when: ["non_exempt_gross_earned_income", "gross_income"] },
      { input: "federal_income_poverty_level", says: "Axiom's income test for Indiana leaves out the State's limit." },
    ],
  },
  "us-ut-tanf": {
    state: "Utah",
    numbers: [{ input: "standard_needs_budget_for_household_size", says: "Axiom's income test for Utah leaves out the State's limit, so it can't say yet whether a family with income passes.", when: ["household_gross_countable_income"] }],
  },
};
/** Stated facts that settle cash assistance whatever the missing number is, so
 *  it stays as calculated, unless one of the other groups is stated too. */
const SETTLED: Record<string, { input: string; unless?: string[][] }> = {
  "us-az-tanf": {
    input: "all_members_of_caretaker_relative_family_registered_to_case",
    // The State doesn't run the test that asks for the registration here.
    unless: [
      ["kinship_foster_care_child_only_case"],
      ["kinship_foster_care_case", "adult_caretaker_is_nonparent_caretaker_relative_applying_for_child_only"],
      ["tribal_tanf_budgetary_unit_for_which_ca_needy_family_test_is_not_conducted"],
    ],
  },
  "us-de-tanf": { input: "household_has_minor_or_pregnant_member" },
};
/** What such a fact doesn't settle, and what is said then. */
const STILL_OPEN: Record<string, { outputs: string[]; what: string; then: string }> = {
  "us-az-tanf": {
    outputs: [
      "az_tanf_monthly_unrounded_payment", "az_tanf_payment_standard", "ca_annual_payment_standard", "ca_needy_family_income_limit",
      "ca_payment_standard_net_unrounded_payment", "ca_payment_standard_test_met", "ca_payment_under_minimum_issuance_amount",
    ],
    what: "this part of Arizona's cash assistance",
    then: "The State can run its income test only once the whole family is registered to the case. Until then the rules don't find it eligible.",
  },
  "us-de-tanf": {
    outputs: ["de_tanf"],
    what: "Delaware's grant before the test for a child or a pregnant member",
    then: "Without a child or a pregnant member the benefit is $0 all the same.",
  },
};
const FIRST_MONTH = {
  programs: ["us-ca-snap", "us-ny-snap"],
  flag: "household_initial_month",
  share: "snap_initial_month_prorated_allotment",
  /** The rule that reads the share. Only an eligible household's benefit does. */
  issued: "snap_initial_month_issued_allotment",
  /** What New York's own figure rests on. That figure needs more facts that
   *  nobody states, so its $0 never counts. */
  own: "first_full_month_benefit_level",
};

/** Delaware's payment standards are encoded as they stood until September 2026
 *  (rulespec-us#4036). */
const OLD_TABLE = { program: "us-de-tanf", output: "de_tanf_payment_standard" };

interface Gap { outputs: string[]; inputs: string[]; reason: string; hint: string }

/** A stated amount, as the engine reads it, or null. It would also read true as
 *  $1, and false or an empty text as $0. */
const amount = (value: unknown): number | null =>
  (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value)) ? Number(value) : null;

const settled = (slug: string, facts: Facts): boolean => {
  const { input, unless = [] } = SETTLED[slug] ?? {};
  return input !== undefined && facts[input] === false && !unless.some((names) => names.every((name) => facts[name] === true));
};

function cashGap(slug: string, facts: Facts, outputs: ShapedOutput[]): Gap | null {
  if (!CASH[slug]) return null;
  const { state, office = "The State's cash assistance office", numbers } = CASH[slug];
  const open = settled(slug, facts) ? STILL_OPEN[slug] : null;
  const resting = (input: string) =>
    outputs.map((o) => o.name).filter((name) => OUTPUTS[slug][input].includes(name) && (!open || open.outputs.includes(name)));
  const above0 = (name: string) => (amount(facts[name]) ?? 0) > 0;
  const missing = numbers.filter(({ input, when }) => !above0(input) && (!when || when.some((name) => facts[name] === true || above0(name))) && resting(input).length > 0);
  if (missing.length === 0) return null;
  const inputs = missing.map(({ input }) => input);
  const says = missing.flatMap((number) => number.says ?? []);
  return {
    outputs: [...new Set(inputs.flatMap(resting))],
    inputs,
    // Beside a result that holds, the sentence names no figure: another one may stand on the same card.
    reason: open
      ? `Axiom can't calculate ${open.what} yet, because a number for it is missing in Axiom's rules. ${open.then}`
      : (says.length > 0
          ? says.join(" ")
          : `Axiom can't calculate cash assistance in ${state} yet. ${missing.map(({ basis }) => basis).join(". ")}, and Axiom's rules don't have ${missing.length > 1 ? "these numbers" : "that number"}.`) +
        ` ${office} can say whether a family qualifies and for how much.`,
    hint:
      `The outputs listed here have no value${says.length > 0 ? "" : `: No amount above 0 was given for ${inputs.join(" or ")}`}. Say so in your own words, with the reason from applied.disclosures, ` +
      (open
        ? "and give no amount for them. The other outputs hold: answer with those. "
        : "and name the State's office. Give no amount and no eligibility verdict for them, also not from the other outputs. ") +
      `Send ${inputs.join(" or ")} only with a figure that the user stated.`,
  };
}

/** The $0 of an amount for the first month that rests on a number nobody stated.
 *  A household that isn't eligible keeps its $0, which holds for any month. */
function firstMonthGap(slug: string, facts: Facts, { outputs, provenance }: ShapedResult): Gap | null {
  const { programs, flag, share, issued, own } = FIRST_MONTH;
  if (!programs.includes(slug) || (amount(facts[share]) ?? -1) >= 0) return null;
  const eligible = outputs.find((o) => o.name === "snap_eligible");
  if (eligible && eligible.value !== "holds") return null;
  // A lookup has no snap_eligible. For the benefit the engine's trace says it.
  const first = facts[flag] === true && (eligible !== undefined || provenance.snap_benefit?.rule_path.some((id) => id.endsWith(`#${issued}`)));
  const open = Object.entries(OUTPUTS[slug]).flatMap(([input, names]) => (input === own || (amount(facts[input]) ?? -1) < 0 ? names : []));
  const names = outputs.filter((o) => o.value === 0 && open.includes(o.name) && (o.name !== "snap_benefit" || first)).map((o) => o.name);
  if (names.length === 0) return null;
  return {
    outputs: names,
    inputs: [share],
    reason: "Axiom can't calculate the part of the first month yet.",
    hint:
      `${names.join(" and ")} ${names.length > 1 ? "have" : "has"} no value for the first month. Say so in your own words, with the reason from applied.disclosures, and give no amount for the first month. ` +
      `Send ${share} only with an amount that the user stated, and calculate snap_benefit with it. ` +
      `For a full month's amount, calculate snap_benefit without ${flag}, and say that it is a full month's.`,
  };
}

/** The results by age, for an age that nobody stated: the ages that are eligible
 *  have no amount either. The note beside them names it once. */
function withoutAmounts({ unstated_ages, notes }: ShapedResult["applied"], names: string[]) {
  if (!unstated_ages) return { notes };
  return {
    unstated_ages: unstated_ages.map((entry) => ({
      ...entry,
      results: entry.results.map(({ ages, outputs }) => ({
        ages,
        outputs: outputs.snap_eligible === "not_holds" ? outputs : Object.fromEntries(Object.entries(outputs).map(([name, value]) => [name, names.includes(name) ? null : value])),
      })),
    })),
    notes: notes.map((note) => names.reduce((text, name) => text.replace(`: don't present ${name} 0 as their amount.`, "."), note)),
  };
}

/** Indiana's table for a parent with children has the amounts for one and for
 *  six people. At any other size the engine stops, so the calculation goes on
 *  without the size, and the amounts are withheld. */
function withoutSize(options: BuildOptions): BuildOptions {
  const { participating_members: size, ...facts } = options.facts ?? {};
  if (options.program.slug !== "us-in-tanf" || facts.assistance_group_has_recipient_parent_children_only === true || [1, 6].includes(amount(size) ?? 1)) return options;
  return { ...options, facts };
}

/** The request builder's calculation, for the tools. */
export async function computeProgram(asked: BuildOptions): Promise<ShapedResult> {
  const options = withoutSize(asked);
  return withholdMissing(options, await calculate(options));
}

export function withholdMissing({ program, facts = {} }: BuildOptions, result: ShapedResult): ShapedResult {
  const gap = cashGap(program.slug, facts, result.outputs) ?? firstMonthGap(program.slug, facts, result);
  const old = program.slug === OLD_TABLE.program && result.outputs.find((o) => o.name === OLD_TABLE.output)?.value;
  const disclosures = [
    ...(typeof old === "number"
      ? [`${formatValue(old, "USD")} is Delaware's payment standard through September 2026. The State raised its payment standards on October 1, 2026, so from then on this amount is too low.`]
      : []),
    ...(gap ? [gap.reason] : []),
  ];
  if (disclosures.length === 0) return result;
  const applied = { ...result.applied, disclosures: [...result.applied.disclosures, ...disclosures] };
  if (!gap) return { ...result, applied };
  return {
    ...result,
    outputs: result.outputs.map((o) => {
      if (!gap.outputs.includes(o.name)) return o;
      const { name, label, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id } = o;
      return { name, label, value: null, unit, semantics, entity, published_output, acknowledged_incomplete, legal_id };
    }),
    // The request builder's warning on a $0 headline states the value.
    applied: {
      ...applied,
      ...withoutAmounts({ ...applied, notes: applied.notes.filter((note) => !gap.outputs.some((name) => note.startsWith(`WARNING: ${name} is $0`))) }, gap.outputs),
    },
    provenance: Object.fromEntries(Object.entries(result.provenance).filter(([name]) => !gap.outputs.includes(name))),
    not_calculated: { outputs: gap.outputs, missing_inputs: gap.inputs, hint: gap.hint },
  };
}
