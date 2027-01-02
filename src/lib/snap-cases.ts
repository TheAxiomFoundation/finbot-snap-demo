/**
 * What the SNAP rules here can't count yet, for each State: the sentence that
 * the app writes under the amount, and what the line on the facts adds for
 * something that no input asks. The amount stays as it is.
 */
import type { BuildOptions, Facts } from "./request-builder";
import { withoutEnergyAid } from "./snap-allowance";
import { memberFacts } from "./snap-household";
import { aloneWithoutSnap, fullMonth, householdSize, inCollege, liftedCauses, readResults } from "./snap-members";
import { partlyExempt } from "./snap-undetermined";

const RETURNS = "temporary_absence_for_allowed_reason_with_intent_to_return";
const LEFT_HOME = ["all_household_members_experiencing_homelessness", "homeless_household_free_shelter_all_month"];
const yes = (facts: Facts, names: readonly string[]) => names.every((name) => facts[name] === true);
/** In whole dollars, as the rules read these inputs. */
const some = (facts: Facts, name: string) => Math.round(Number(facts[name] ?? 0)) > 0;

interface Case {
  when: (facts: Facts) => boolean;
  under: string;
}

const CASES: Record<string, readonly Case[]> = {
  "us-co-snap": [
    {
      // Two pieces of land (4.408.1.B, 4.409.B). The rules read one of the two values.
      when: (facts) => some(facts, "real_property_county_assessor_actual_value") && some(facts, "real_property_current_assessed_valuation"),
      under: "This counts one of the two land values. If they belong to two pieces of land, the answer may be different. Your county office can tell you.",
    },
    {
      // The cost of a home counts during an absence for one of these reasons (4.407.3.D). The rules leave it out beside free shelter.
      when: (facts) => yes(facts, LEFT_HOME) && some(facts, "household_shelter_costs_incurred") && facts[RETURNS] === undefined,
      under: "If you left a home that you pay for because of work, training, illness or a disaster and plan to go back, its costs may count. Your county office can tell you.",
    },
  ],
};

/** The results that are the benefit itself, or whether there is one. */
export const THE_BENEFIT = /^snap_(benefit|allotment|monthly_allotment|regular_month_allotment|eligible)$/;

/** The sentences under a benefit, for the line on what it took as given. A $0
 *  or a "no" gets none: it can have a reason that no other count changes. */
export function sentencesUnder({ program, facts = {} }: BuildOptions, name: string, value: unknown): string[] {
  if (!THE_BENEFIT.test(name) || !(value === "holds" || Number(value) > 0)) return [];
  return (CASES[program.slug] ?? []).filter((one) => one.when(facts)).map((one) => one.under);
}

/** A household as the rules engine gets it, with its benefit for a full month
 *  and the maximum for its size. */
interface Household {
  /** Heating or cooling is paid apart from the rent. */
  heating: boolean;
  /** Somebody is 60 or over or disabled. */
  older: boolean;
  /** The homeless shelter deduction is claimed. */
  homeless: boolean;
  /** Medical costs a month, and whether the calculation counts them. */
  medical: number;
  medical_counted: boolean;
  benefit: number;
  maximum: number;
  /** A heating allowance hangs on energy assistance, and there was none. */
  without_aid: boolean;
  /** Whether a fact is sent as yes, and the highest number sent for one, 0 if none is. */
  yes: (slot: string) => boolean;
  number: (slot: string) => number;
  /** Whether somebody stated it, whatever the value. */
  stated: (slot: string) => boolean;
}

/** A sentence under the benefit, or a piece of the line on what it took as
 *  given. Each stands by itself, and none asks for a fact that isn't so. */
export interface Line {
  when: (household: Household) => boolean;
  under?: string;
  given?: string;
  /** What nobody was asked, in a sentence after those under each amount above $0. It doesn't count among them. */
  closing?: string;
  /** One of these facts has to be stated for the line to stand: without them nothing is calculated for it. */
  about?: readonly string[];
  /** The piece goes with the benefit, or whether there is one, and with no other figure. */
  for_benefit?: true;
}

/** Whether a request counts medical costs: California and New York ask whether the
 *  household can deduct them, Colorado goes by who is 60 or over or disabled. */
export const medicalCounts = (sent: (slot: string) => unknown[]): boolean => {
  const entitled = sent("household_entitled_to_excess_medical_deduction");
  return (entitled.length > 0 ? entitled : sent("snap_member_is_elderly_or_disabled")).includes(true);
};

const belowMaximum = ({ benefit, maximum }: Household) => benefit < maximum;
const isPaid = ({ benefit }: Household) => benefit > 0;
const HOMELESS = "all_household_members_experiencing_homelessness";
/** A homeless household with shelter costs, under the State's own fact or as an amount. The rules may count neither
 *  those nor the fixed deduction, which isn't for a household with free shelter all month. */
const homelessWithCosts = (one: Household, stated: string) =>
  one.yes(HOMELESS) && (one.yes(stated) || (one.number("household_shelter_costs_incurred") > 0 && !one.yes("homeless_household_free_shelter_all_month"))) && belowMaximum(one);
/** Colorado's rules count the fixed deduction for a homeless household that pays for a place to stay, unless it has verified higher costs. */
const fixedCounts = (one: Household) =>
  one.yes(HOMELESS) && one.yes("homeless_household_has_shelter_costs") && !one.yes("homeless_household_free_shelter_all_month") && !one.yes("verified_higher_homeless_shelter_costs");
const COMPARE_FIXED = "Ask your county to compare the fixed deduction for homeless households with your actual shelter costs.";
const SUPPORT = ["average_monthly_child_support_paid", "estimated_monthly_child_support_paid"];
/** Medical costs over $35 a month that the calculation doesn't count (7 U.S.C. 2014(e)(5)(A); 7 CFR 273.9(d)(3)). */
const uncounted = (one: Household) => !one.medical_counted && one.medical > 35 && belowMaximum(one);
const medicalCosts = (office: string, program = "SNAP") =>
  `If someone is 60 or older or has a disability, ask your ${office} about medical costs you pay yourself. Verified costs over $35 a month may increase your ${program}.`;

/** In the order in which they stand. */
const LINES: Record<string, readonly Line[]> = {
  "us-ca-snap": [
    {
      // One or the other: 7 U.S.C. 2014(e)(6)(D); 7 CFR 273.9(d)(6)(i); MPP 63-502.351 to .354.
      when: (one) => one.homeless && belowMaximum(one),
      under: "Ask your county to compare the homeless shelter deduction with your actual shelter costs and any utility allowance.",
    },
    {
      // Heating or cooling: MPP 63-502.363(a)(1). Two kinds of utilities, or a phone: (d) and (e).
      when: (one) => !one.heating && !one.homeless && belowMaximum(one),
      under: "Do you pay for heating or cooling separately from rent or your mortgage? Either can count. If neither applies, a phone bill or two different kinds of qualifying utility costs may help.",
    },
    {
      // MPP 63-502.33. Costs that are counted may still get California's standard deduction, up to $185 a month.
      when: (one) => uncounted(one) || (one.older && one.medical > 35 && one.medical < 185 && belowMaximum(one)),
      under: medicalCosts("county", "CalFresh"),
    },
    {
      // Energy assistance: MPP 63-502.363(a)(2); 7 U.S.C. 2014(e)(6)(C)(iv)(I).
      when: (one) => one.older && !one.heating && !one.homeless && belowMaximum(one),
      under: "If someone is 60 or older or has a disability, ask your county about energy assistance. It may increase your CalFresh even when heat is included in rent.",
    },
    { when: (one) => one.without_aid && !one.homeless && belowMaximum(one), given: "no help with heating or cooling costs of more than $20 from a program such as LIHEAP this month or in the 12 months before" },
    {
      // 7 CFR 273.1(e), 273.11(j) and (r); MPP 63-402.82, 63-503.71 and 63-504.13.
      when: () => true,
      given: "no strike, no large cash lottery or gambling win, and no end or cut of CalWORKs that counts for CalFresh",
    },
  ],
  "us-co-snap": [
    {
      // The fixed deduction or the actual costs: 7 CFR 273.9(d)(6)(i); 10 CCR 2506-1, 4.407.3(C).
      when: (one) => homelessWithCosts(one, "verified_higher_homeless_shelter_costs") && !fixedCounts(one),
      about: [HOMELESS],
      under: `${COMPARE_FIXED} This calculation may leave out both.`,
    },
    { when: (one) => fixedCounts(one) && belowMaximum(one), about: [HOMELESS], under: `${COMPARE_FIXED} This calculation counts the fixed one.` },
    { when: uncounted, under: medicalCosts("county office"), about: ["total_medical_expenses"] },
    {
      // Costs count in the month in which they're billed or due: 7 CFR 273.10(d)(2); 10 CCR 2506-1, 4.407.4.
      when: (one) => one.yes("dependent_care_expense_necessary_for_work_or_training") && one.number("dependent_care_expenses_paid") === 0 && belowMaximum(one),
      about: ["dependent_care_expense_necessary_for_work_or_training"],
      under: "If you owe an outside provider for dependent care billed or due this month, ask your county to count it even before you pay.",
    },
    {
      // One that nobody stated is 0 and says nothing.
      when: (one) => SUPPORT.every(one.stated) && one.number(SUPPORT[0]) !== one.number(SUPPORT[1]) && isPaid(one),
      about: SUPPORT,
      under: "If your child support order has changed, ask your county which amount counts from now on.",
    },
    {
      when: (one) => one.yes("household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage") && one.yes("household_pays_electricity_utility_cost") && isPaid(one),
      about: ["household_pays_electricity_utility_cost"],
      under: "A space heater used for extra heat doesn't qualify you for the heating allowance by itself. If it's your main heat, ask your county.",
    },
    {
      when: (one) => one.number("average_rental_property_management_hours_per_week") >= 20 && isPaid(one),
      about: ["average_rental_property_management_hours_per_week"],
      under: "If you rent out more than one property, ask your county whether the 20 hours a week are needed for each one. That can change your SNAP.",
    },
    {
      when: (one) => one.number("gifts_from_other_sources") > 0 && isPaid(one),
      about: ["gifts_from_other_sources"],
      under: "Some cash gifts count even if they're unexpected. Tell your county who gave them, how much and how often.",
    },
    { when: () => true, closing: "Rent for a home that your household has left for good isn't a shelter cost. A strike may also affect your SNAP." },
  ],
  "us-ny-snap": [
    {
      // The fixed deduction or the actual costs: 7 CFR 273.9(d)(6)(i).
      when: (one) => homelessWithCosts(one, "homeless_household_has_shelter_costs"),
      under: "Ask your local SNAP office to compare the fixed deduction for homeless households with your actual shelter costs. This calculation may leave out both.",
    },
    { when: uncounted, under: medicalCosts("local SNAP office") },
    {
      // 7 CFR 273.1(e) and 273.11(r); 18 NYCRR 387.16(j).
      when: () => true,
      given: "no strike and no large cash lottery or gambling win that counts for SNAP",
    },
  ],
};

/** Beside the $0 of a student who lives alone: who counts in the household even if nobody spoke of them. A spouse, a
 *  child under 22 and, for somebody under 22, a parent always count; others do who buy and make food together (7 CFR 273.1(a) and (b)(1)). */
export const WHO_COUNTS =
  "A child of yours under 22 who lives with you counts in your household, and so do your spouse, a parent while you're under 22 and anybody you buy and make food with: with any of them the answer can change.";

/** The sentences under a benefit, in their order. */
export const LINE_SENTENCES = [WHO_COUNTS, ...Object.values(LINES).flat().flatMap(({ under }) => under ?? [])];

/** What exempts a student at any age (7 CFR 273.5(b)), with the inputs under which somebody has spoken about it. */
const EXEMPTIONS: ReadonlyArray<{ words: string; about: RegExp }> = [
  { words: "at least 20 hours of paid work a week", about: /^(member_weekly_work_hours|student_paid_employment_hours_per_week)$/ },
  { words: "work-study", about: /work_study/ },
  { words: "a disability", about: /unfit|disabled|disability/ },
];

/** What a $0 takes as given that a student who lives alone gets by the student
 *  rule, and who else would count. The rule isn't asked for anybody else. */
async function studentLine(options: BuildOptions): Promise<Line[]> {
  const [own] = memberFacts(options);
  if (householdSize(options) !== 1 || !inCollege(own) || own.enrolled_at_least_half_time !== true) return [];
  // Beside a fact that can lift the student rule nothing is said of the exemptions.
  if (liftedCauses(options, 1).has("student_rule")) return [];
  if ((await readResults(options, ["snap_member_student_eligible"]))?.values.snap_member_student_eligible !== "not_holds") return [];
  const open = partlyExempt(own, options.facts ?? {}) ? [] : EXEMPTIONS.filter(({ about }) => !Object.keys(own).some((name) => about.test(name))).map(({ words }) => words);
  return [{ when: () => true, under: WHO_COUNTS }, { when: () => true, given: open.length > 0 ? `no exemption for students applies, such as ${open.join(", ").replace(/, ([^,]*)$/, " or $1")}` : "no other exemption for students applies", for_benefit: true }];
}

/** The lines that hold for a household. None where the engine gives no amount,
 *  and none for somebody who lives alone and can't get SNAP, but the closing
 *  one, which goes by the result itself (withLines). */
export async function linesFor(options: BuildOptions): Promise<Line[]> {
  const student = await studentLine(options);
  const all = LINES[options.program.slug] ?? [];
  const closing = all.filter((line) => line.closing);
  const lines = all.filter((line) => !line.closing && (!line.about || memberFacts(options).some((own) => line.about!.some((name) => some(own, name)))));
  const month = lines.length > 0 && student.length === 0 ? await fullMonth(options) : null;
  if (!month || (await aloneWithoutSnap(options, month.benefit))) return [...student, ...closing];
  const sent = (slot: string) => month.request.dataset.inputs.filter(({ name }) => name.endsWith(`#input.${slot}`)).map(({ value }) => value.value);
  const isYes = (slot: string) => sent(slot).includes(true);
  const household: Household = {
    without_aid: withoutEnergyAid(options),
    yes: isYes,
    number: (slot) => Math.max(0, ...sent(slot).map(Number)),
    stated: (slot) => memberFacts(options).some((own) => String(own[slot] ?? "").trim() !== ""),
    heating: isYes("household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage"),
    older: isYes("snap_member_is_elderly_or_disabled"),
    homeless: sent("snap_claimed_homeless_shelter_deduction").some((value) => Number(value) > 0),
    medical: Math.max(0, ...["snap_total_medical_expenses", "total_medical_expenses"].flatMap(sent).map(Number)),
    medical_counted: medicalCounts(sent),
    benefit: month.benefit,
    maximum: month.maximum,
  };
  return [...lines.filter((line) => line.when(household)), ...closing];
}

/** The part of the lines that goes with one result: the sentences that fit, for
 *  the benefit only or whether there is one, and what the line on the facts adds
 *  wherever it stands; for a student whom the rules refuse, also what is said of
 *  the exemptions. givenLines (snap-given.ts) puts them in the answer. */
export function withLines(lines: readonly Line[], name: string, value: unknown): { sentences: string[]; not_asked: string; student?: string; closing?: string } {
  const benefit = THE_BENEFIT.test(name) && value !== undefined && value !== null;
  const student = lines.find(({ for_benefit }) => for_benefit)?.given;
  const paid = benefit && (typeof value === "number" ? value > 0 : value === "holds");
  const closing = paid ? lines.find((line) => line.closing)?.closing : undefined;
  return { ...(student && { student }), ...(closing && { closing }), sentences: benefit ? lines.flatMap(({ under }) => under ?? []) : [], not_asked: lines.flatMap(({ given, for_benefit }) => (given && (benefit || !for_benefit) ? [given] : [])).join(", ") };
}
