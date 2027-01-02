/**
 * What a SNAP result took as given, in one line for the visitor.
 *
 * It is read from the request as it goes to the rules engine, after rounding,
 * defaults and each member's own facts, never from what the model says it
 * sent. So a fact the visitor never stated is in sight under the amount that
 * rests on it.
 */
import type { CatalogProgram } from "./catalog";
import type { InputRecord } from "./engine";
import { buildRequest, isMemberCountSlot, labelFor, PAYS_FOR_CARE, type BuildOptions } from "./request-builder";
import { LINE_SENTENCES, medicalCounts } from "./snap-cases";
import { memberFacts } from "./snap-household";
import { WEEKLY_PAY } from "./snap-members";

type Value = string | number | boolean;

const dollars = (n: number) =>
  `$${n.toLocaleString("en-US", Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const listed = (items: string[], last: string) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`);

/** Amounts with a name of their own: the inputs that carry each one, for the
 *  three States. Those that are 0 stand together at the end ("no savings,
 *  child care ..."). Colorado's liquid resources count less what is owed, it
 *  takes child support as an average or an estimate, and other income by kind:
 *  each kind that isn't 0 is named on its own. */
const AMOUNTS: Array<{ slots: string[]; less?: string; or?: string; kinds?: string[]; some: (amount: string) => string; none: string }> = [
  { slots: ["snap_gross_monthly_earned_income", "snap_countable_earned_income"], some: (a) => `${a} a month in earnings, before personal taxes and payroll deductions`, none: "earnings" },
  {
    slots: ["snap_total_monthly_unearned_income"],
    kinds: [
      "assistance_payments", "retirement_disability_payments", "direct_support_and_alimony_payments", "other_gain_or_benefit_payments",
      "gifts_from_other_sources", "available_trust_dividends", "trust_fund_withdrawals", "sponsor_income_deemed_to_household",
      "rental_property_gross_income", "vacation_sick_or_bonus_pay", "household_member_allocated_lottery_or_gambling_winnings",
    ],
    some: (a) => `${a} a month in other income`, none: "other income",
  },
  { slots: ["household_shelter_costs_incurred"], some: (a) => `${a} a month in rent or mortgage`, none: "rent or mortgage" },
  {
    slots: ["snap_countable_financial_resources", "liquid_resource_current_redemption_rate"], less: "liquid_resource_encumbrances",
    some: (a) => `${a} in savings`, none: "savings",
  },
  { slots: ["snap_allowable_monthly_dependent_care_expenses", "dependent_care_expenses_paid"], some: (a) => `${a} a month in child care`, none: "child care" },
  {
    slots: ["snap_allowable_monthly_child_support_payments", "average_monthly_child_support_paid"], or: "estimated_monthly_child_support_paid",
    some: (a) => `${a} a month in child support paid`, none: "child support paid",
  },
  { slots: ["snap_total_medical_expenses", "total_medical_expenses"], some: (a) => `${a} a month in medical costs`, none: "medical costs" },
];
const HEATING = [
  "household_has_heating_and_cooling_costs_separate_from_rent_or_mortgage",
  "household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage",
];
const STATE = "household_lives_in_application_state";
const CITY = "household_resides_in_new_york_city";
const NASSAU_SUFFOLK = "household_resides_in_nassau_or_suffolk_county";

const CITIZEN = "member_is_us_citizen";
const EVERYBODY_CITIZEN = "everybody is a U.S. citizen";
const FIVE_YEARS = "qualified_alien_five_year_status_period_met";
const STATUS = /refugee|asylee|alien|permanent_resident|paroled|entrant|immigrant|noncitizen|non_citizen|national|deportation|trafficking|hmong|indian/;
/** The work rules' facts about a person: duties taken as met, and a job quit
 *  without good reason. */
const WORK = [
  "member_registered_for_work_or_registered_by_state", "member_participated_in_snap_et_if_assigned", "member_participated_in_workfare_if_assigned",
  "member_provided_employment_status_or_availability_information", "member_reported_to_referred_suitable_employer_if_referred",
  "member_accepted_bona_fide_suitable_employment_offer_if_offered", "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause",
];
const STUDENT_UNFIT = "student_physically_or_mentally_unfit";
/** A disability, a benefit for one, or being unfit for work, under any of the inputs' names. Colorado's amount
 *  of retirement and disability payments isn't one: it doesn't say which. */
const DISABLED = /^(?!.*(_without_|non_ssi)).*(disab|unfit|blind|elderly|sixty|(^|_)ssi(_|$)|condition_preventing|unable_to_maintain_employment)/;
const saysDisabled = (options: BuildOptions) =>
  memberFacts(options).some((own) => Object.entries(own).some(([name, value]) => value === true && DISABLED.test(name)));
const MONTHS_USED = ["snap_abawd_countable_months_in_three_year_period", "abawd_snap_benefit_months_in_36_month_period"];
/** Any other fact, about a person or the household, that says a work rule
 *  wasn't met. */
const WORK_FAILED = /^(?!student).*(work|abawd|employment).*(disqualified|noncompliance|sanctioned|failed)|(disqualified|failed|sanctioned|quit).*(work|abawd|employment|job)/;
/** New York's facts about a person's cash assistance or SSI. */
const CASH = /family_assistance|safety_net|ssi_benefits/;

/** Beside a disability in other words: the rules go by the one input. */
const NOT_COUNTED = "nobody is counted as 60 or over or disabled for the income, savings and shelter rules";

/** Facts about each person, and what it means when they hold. */
const PEOPLE: Array<{ when: (is: (slot: string) => boolean) => boolean; one: string; all: string; none: string }> = [
  {
    when: (is) => is("snap_member_is_elderly_or_disabled"),
    one: "is 60 or over or disabled", all: "everybody is 60 or over or disabled", none: "nobody is 60 or over or disabled",
  },
  { when: (is) => !is(CITIZEN), one: "isn't a U.S. citizen", all: "nobody is a U.S. citizen", none: EVERYBODY_CITIZEN },
  {
    when: (is) => is("member_refused_or_failed_to_provide_or_apply_for_ssn"),
    one: "has no Social Security number", all: "nobody has a Social Security number", none: "everybody has a Social Security number",
  },
  {
    when: (is) =>
      is("enrolled_in_college_or_university_degree_program") ||
      is("enrolled_in_business_technical_trade_or_vocational_school_requiring_high_school_diploma"),
    one: "is in college", all: "everybody is in college", none: "nobody is in college",
  },
];

/** The facts a SNAP calculation used, as they were sent: "you live in Colorado,
 *  3 people, $1,800 a month in earnings, before personal taxes and payroll
 *  deductions, ...". */
export function takenAsGiven(options: BuildOptions): string {
  const { program } = options;
  const sent = new Map<string, Map<string, Value>>();
  const slotOf = (record: InputRecord) => record.name.split("#input.").pop()!;
  for (const record of buildRequest(options).request.dataset.inputs) {
    const byId = sent.get(slotOf(record)) ?? new Map<string, Value>();
    if (!byId.has(record.entity_id)) byId.set(record.entity_id, record.value.value as Value);
    sent.set(slotOf(record), byId);
  }
  const household = `${program.primary_entity.toLowerCase()}:1`;
  const value = (slot: string) => sent.get(slot)?.get(household);
  const amount = (slot: string | undefined) => Number((slot && value(slot)) ?? 0);
  // The builder sets the last two itself, from the earnings and the care costs.
  const named = new Set<string>([STATE, CITY, NASSAU_SUFFOLK, ...HEATING, "household_has_earned_income_budgeted_for_snap", PAYS_FOR_CARE]);

  const state = program.display_name.replace(/ SNAP$/, "");
  const places = [
    value(CITY) === true && "New York City",
    value(NASSAU_SUFFOLK) === true && "Nassau or Suffolk County",
    value(CITY) === false && value(NASSAU_SUFFOLK) !== true && "New York State outside New York City, Nassau and Suffolk",
  ].filter((place) => place !== false);
  const facts = [
    value(STATE) === false ? `you don't live in ${state}` : `you live in ${places.length > 0 ? listed(places, "and") : state}`,
  ];

  const people = [...new Set([...sent.values()].flatMap((byId) => [...byId.keys()]))].filter((id) => id.startsWith(`${program.member_entity?.toLowerCase()}:`));
  const size = amount("household_size") || people.length;
  facts.push(size === 1 ? "1 person" : `${size} people`);

  const zeros: string[] = [];
  for (const { slots, less, or, kinds = [], some, none } of AMOUNTS) {
    const present = slots.filter((slot) => sent.has(slot));
    if (present.length === 0) {
      if (kinds.some((slot) => sent.has(slot)) && kinds.every((slot) => amount(slot) === 0)) zeros.push(none);
      continue;
    }
    for (const slot of [...present, ...(less ? [less] : [])]) named.add(slot);
    const sum = present.reduce((total, slot) => total + amount(slot), 0) - amount(less);
    // Two different amounts for one thing: the second is named below.
    if (or && (sum === 0 || amount(or) === sum)) named.add(or);
    const total = sum || amount(or);
    // Costs that the calculation leaves out aren't taken as given (snap-cases.ts has the sentence on them).
    if (total > 0 && none === "medical costs" && !medicalCounts((slot) => [...(sent.get(slot)?.values() ?? [])])) continue;
    // Pay that was stated for a week and with 0 for the month, such as a pupil's.
    if (total === 0 && none === "earnings" && WEEKLY_PAY.some((slot) => [...(sent.get(slot)?.values() ?? [])].some((pay) => Number(pay) > 0))) facts.push("none of the weekly pay counted as income");
    else if (total === 0) zeros.push(none);
    else facts.push(some(dollars(total)));
  }
  const heating = HEATING.filter((slot) => sent.has(slot));
  if (heating.length > 0) {
    facts.push(heating.some((slot) => value(slot) === true) ? "heating or cooling paid separately" : "no heating or cooling paid separately");
  }
  const memberSlots = (program.inputs[program.member_entity ?? ""] ?? []).filter((slot) => !slot.aux);
  const holds = (id: string, slot: string) => sent.get(slot)?.get(id) === true;
  for (const { when, one, all, none } of PEOPLE) {
    const count = people.filter((id) => when((slot) => holds(id, slot))).length;
    if (count === 0) facts.push(none === PEOPLE[0].none && saysDisabled(options) ? NOT_COUNTED : none);
    else if (count === people.length && count > 1) facts.push(all);
    else facts.push(people.length === 1 ? `the person ${one}` : count === 1 ? `1 person ${one}` : `${count} people: each ${one}`);
    if (none !== EVERYBODY_CITIZEN || count === 0) continue;
    // The immigration facts sent for each of them.
    const statuses = people.filter((id) => !holds(id, CITIZEN)).map((id) => {
      const status = memberSlots
        .filter((slot) => slot.name !== CITIZEN && slot.name !== FIVE_YEARS && STATUS.test(slot.name) && holds(id, slot.name))
        .map((slot) => labelFor(slot.name).toLowerCase().replace(/^member (is|has) (an? )?/, ""));
      return `${status.length > 0 ? listed(status, "and") : "no immigration status given"} (five years in that status: ${holds(id, FIVE_YEARS) ? "yes" : "no"})`;
    });
    facts.push(`${facts.pop()}: ${statuses.join("; ")}`);
  }
  // What a student's amount rests on, if the line on age and disability doesn't say it.
  if (people.length === 1 && holds(people[0], STUDENT_UNFIT) && !holds(people[0], "snap_member_is_elderly_or_disabled")) facts.push("the person is disabled or too ill to work");
  // Whatever else was sent for the household in place of its default.
  for (const slot of program.inputs[program.primary_entity] ?? []) {
    const used = value(slot.name);
    if (slot.aux || used === undefined || named.has(slot.name) || isMemberCountSlot(slot) || used === slot.default) continue;
    if (typeof used === "boolean") {
      if (used !== Boolean(slot.default)) facts.push(`${labelFor(slot.name).toLowerCase()}: ${used ? "yes" : "no"}`);
    } else if (slot.dtype === "date" || slot.dtype === "text") {
      facts.push(`${labelFor(slot.name).toLowerCase()}: ${used}`);
    } else if (Number(used) !== Number(slot.default)) {
      const count = /(^|_)(months|hours|rate|percentage|count|size)(_|$)/.test(slot.name);
      facts.push(`${labelFor(slot.name).toLowerCase()}: ${count ? Number(used).toLocaleString("en-US") : dollars(Number(used))}`);
    }
  }
  if (zeros.length > 0) facts.push(`no ${listed(zeros, "or")}`);
  // What nobody was asked: the work rules, and in New York cash assistance.
  const changed = (id: string, slots: typeof memberSlots) =>
    slots.filter((slot) => {
      const used = sent.get(slot.name)?.get(id);
      return used !== undefined && (typeof used === "boolean" ? used !== slot.default : Number(used) !== Number(slot.default));
    });
  // The first is said only where nothing that was sent speaks against it.
  const work = people.flatMap((id) => {
    const months = Math.max(...MONTHS_USED.map((slot) => Number(sent.get(slot)?.get(id) ?? 0)));
    return [
      ...(months > 0 ? [`${months} ${months === 1 ? "month" : "months"} already used without meeting the work rule`] : []),
      ...changed(id, memberSlots.filter((slot) => WORK.includes(slot.name) || (slot.dtype === "bool" && WORK_FAILED.test(slot.name))))
        .map((slot) => `${labelFor(slot.name).toLowerCase()}: ${holds(id, slot.name) ? "yes" : "no"}`),
    ];
  });
  const householdFailed = [...sent.keys()].some((slot) => WORK_FAILED.test(slot) && value(slot) === true);
  if (work.length > 0) facts.push(...new Set(work));
  else if (!householdFailed) facts.push("the work rules are met");
  const cash = memberSlots.filter((slot) => CASH.test(slot.name));
  if (cash.length > 0) {
    const count = people.filter((id) => changed(id, cash).length > 0).length;
    facts.push(count === 0 ? "nobody gets cash assistance or SSI" : `${count === 1 ? "1 person gets" : `${count} people get`} cash assistance or SSI`);
  }
  return facts.join(", ");
}

/** One SNAP result with the facts it used, as the tools return it. */
export interface Given {
  /** The result in a word, to tell two of them apart: "$571". */
  result: string;
  facts: string;
  /** What no input asks, said after the facts (snap-cases.ts). */
  not_asked?: string;
  /** For a student whom the rules refuse, what the benefit says of the exemptions: no other student shares the line. */
  student?: string;
  /** Sentences that fit this result; givenLines says where they stand. */
  sentences?: string[];
  /** Sentences that belong to this result (snap-cases.ts). */
  printed_notes?: string[];
  /** What nobody was asked, in a sentence of its own: once, after all others. */
  closing?: string;
  /** It's an amount for a full month (missing-number.ts). */
  full_month?: true;
}

/** The result of a first month whose amount is withheld. */
export const FIRST_MONTH = "The first month";

/** The line under an answer: one for each calculation whose facts differ, and
 *  for each of two students if the rules refuse one of them. Of
 *  the sentences that fit, an answer has at most two. One that fits every
 *  amount stands once, at the end, unless the assistant wrote it (`said`);
 *  one that fits only some stands beside those. */
export function givenLines(given: readonly Given[], said: (words: string) => boolean = () => false): string {
  const all = (group: readonly Given[]) => [group[0].facts, ...new Set(group.flatMap(({ not_asked }) => not_asked ?? []))].join(", ");
  const together = (parts: Given[][], by: (part: Given[]) => string) => {
    const groups = new Map<string, Given[]>();
    for (const part of parts) groups.set(by(part), [...(groups.get(by(part)) ?? []), ...part]);
    return [...groups.values()];
  };
  const groups = together(together(given.map((one) => [one]), ([{ facts, student = "" }]) => `${facts}\n${student}`), all);
  const notesOn = (group: Given[]) => [...new Set(group.flatMap((one) => one.printed_notes ?? []))].join(" ");
  const fits = (group: Given[], words: string) => group.some((one) => one.sentences?.includes(words));
  // A first month without an amount isn't one that a sentence could fit.
  const amounts = groups.filter((group) => group.some(({ result }) => result !== FIRST_MONTH));
  const notes = new Set(given.flatMap((one) => one.printed_notes ?? []));
  const sentences = LINE_SENTENCES.filter((words) => amounts.some((group) => fits(group, words))).slice(0, Math.max(0, 2 - notes.size));
  const everywhere = sentences.filter((words) => amounts.every((group) => fits(group, words)));
  const beside = (group: Given[]) => [notesOn(group), ...sentences.filter((words) => !everywhere.includes(words) && fits(group, words))].filter(Boolean).join(" ");
  const lines = groups.length === 1
    ? [`This takes as given: ${all(groups[0])}.`]
    : groups.map((group) => `${listed([...new Set(group.map(({ result }) => result))], "and")} takes as given: ${all(group)}.${beside(group) && ` ${beside(group)}`}`);
  // With one line its sentences come last, with several each beside its line.
  const closing = [...new Set(given.flatMap((one) => one.closing ?? []))];
  const last = [groups.length === 1 ? notesOn(groups[0]) : "", ...[...everywhere, ...closing].filter((words) => !said(words))].filter(Boolean).join(" ");
  return lines.length > 0 ? `${lines.join("\n\n")} If one of these is wrong, tell me.${last && `\n\n${last}`}` : "";
}

/** The rule's evaluation month isn't necessarily the unit of the amount. */
export function resultValue(program: CatalogProgram, name: string, value: unknown, frequency = true): string {
  if (typeof value !== "number") return value === "holds" || value === true ? "yes" : value === "not_holds" || value === false ? "no" : "no result";
  const meta = program.outputs.find((one) => one.name === name);
  if (meta?.unit !== "USD") return value.toLocaleString("en-US", { maximumFractionDigits: 12 });
  const period = !frequency || /asset|resource|equity|value|funds|lump_sum/.test(name) ? ""
    : /hourly/.test(name) ? " an hour" : /weekly/.test(name) ? " a week"
    : meta.period === "Month" ? " a month" : meta.period === "Year" ? " a year" : "";
  return dollars(value) + period;
}

export const resultOf = (program: CatalogProgram, name: string, value: unknown): string => {
  const shown = resultValue(program, name, value, false);
  return name === "snap_benefit" ? shown : `${labelFor(name)} (${shown})`;
};
