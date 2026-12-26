/**
 * When the chatbot names the federal child tax credit.
 *
 * 26 USC 24(d) pays out only a part of what is left of the credit after the
 * tax, and the program doesn't hold that step. So the full credit is given
 * only where all of it is certain to be paid, and everything the check doesn't
 * know counts against it:
 *
 * - Every fact in the call is on a closed list: who files how, who is in the
 *   family, wages, taxable income, total income. Any other fact with a value
 *   stops the credit. So does a visitor who wrote of other income or another
 *   credit (`otherMoneyIn`), whether or not the call has it.
 * - What is left after the tax is no more than the law pays out at least: an
 *   amount per child, and a share of the earnings above a threshold. The
 *   amounts come from the rule files of the release, through the catalogue.
 * - The tax is counted low: the regular tax alone, less `TABLE_ROUNDING`, and
 *   less the top rate on income that isn't wages, which may be taxed at 0%.
 * - 24(d)(1)(B)(ii) can pay more to a family with three or more children. The
 *   check doesn't know it, so such a family may be stopped although it gets
 *   the full credit.
 *
 * Neither this credit nor the earned income credit is given to somebody whose
 * credit was denied before. That doesn't rest on the model: the app reads the
 * visitor's own words for it (`deniedIn`), and a "no" from the model counts as
 * nothing said.
 *
 * Where the check doesn't pass, no tool result holds the credit, and the app
 * writes the whole answer itself (`heldAnswer`): none of the model's text goes
 * out, so no amount of its own can.
 */
import { formatValue } from "./money";

export const TAX = "us-fiit";
export const CREDIT = "ctc_after_advance_payments";
/** The credit, and the most that these children could bring. A family that
 *  can't get the one can't be given the other either. */
export const CREDIT_OUTPUTS: readonly string[] = [
  CREDIT, "ctc_before_advance_payments", "ctc_maximum_before_phaseout", "ctc_maximum_before_phase_out_under_subsection_h",
];
/** Raised with every change of the check: an open chat keeps a credit only if
 *  today's check has passed it. */
export const CREDIT_CHECK = 1;

export const EITC = "eitc";
/** The earned income credit, and the step before its conditions. */
export const EITC_OUTPUTS: readonly string[] = [EITC, "eitc_before_eligibility"];
const REGULAR_TAX = "regular_tax_before_credits";
const NEEDED = {
  tax: REGULAR_TAX,
  children: "ctc_qualifying_children_under_subsection_h",
  phaseOut: "ctc_phaseout_amount",
  earnings: "earned_income",
  limit: "ctc_phaseout_threshold",
  topRate: "income_tax_bracket_7_rate",
  eitcChildren: "eitc_child_count",
} as const;
/** What the check reads, in one calculation of its own. */
export const CHECK_OUTPUTS: readonly string[] = [...CREDIT_OUTPUTS, ...Object.values(NEEDED)];

const PER_CHILD = "us:policies/irs/rev-proc-2025-32/child-tax-credit#ctc_refundable_child_amount";
const RATE = "us:statutes/26/24/d#ctc_refundable_phase_in_rate";
const ABOVE = "us:statutes/26/24/h#ctc_refundable_phase_in_threshold_under_subsection_h";
const DEDUCTION = "us:policies/irs/rev-proc-2025-32/standard-deduction#";
/** The standard deduction by the filing status's code. */
const DEDUCTIONS: Readonly<Record<string, string>> = {
  0: `${DEDUCTION}unmarried_individual_standard_deduction_amount`,
  1: `${DEDUCTION}joint_or_surviving_spouse_standard_deduction_amount`,
  2: `${DEDUCTION}married_filing_separately_standard_deduction_amount`,
  3: `${DEDUCTION}head_of_household_standard_deduction_amount`,
  4: `${DEDUCTION}joint_or_surviving_spouse_standard_deduction_amount`,
};
/** The legal ids that the generator reads for the check. */
export const RULE_AMOUNTS: readonly string[] = [...new Set([PER_CHILD, RATE, ABOVE, ...Object.values(DEDUCTIONS)])];
export type RuleAmounts = Readonly<Record<string, { value: number; from: string; to?: string }>>;

/** The tax table gives the tax for the middle of a $50 step, so it can be a few
 *  dollars below the rate schedule that the program calculates. */
const TABLE_ROUNDING = 10;

// -- The closed list of facts ------------------------------------------------

const STATUS = "filing_status";
const WAGES = "employee_compensation_includible_in_gross_income";
const TAXABLE = "taxable_income";
const TOTAL = "adjusted_gross_income";
const AMOUNTS = [WAGES, TAXABLE, TOTAL];
/** Who is in the family, and what makes somebody a qualifying child or another
 *  dependent. The rules count them; none of these facts lowers the tax. */
const PEOPLE = new Set([
  "age", "individual_age_at_close_of_calendar_year", "is_taxpayer", "is_spouse_of_taxpayer", "taxpayer_married_at_close_of_taxable_year",
  "individual_is_citizen_of_united_states",
  "ctc_child_satisfies_subsection_c", "ctc_child_satisfies_dependency_rules", "ctc_child_deduction_allowed", "ctc_person_satisfies_dependency_rules",
  "individual_is_child_of_taxpayer_or_descendant_of_such_child", "individual_is_sibling_stepsibling_or_descendant_of_such_relative",
  "individual_is_younger_than_taxpayer", "individual_is_student", "individual_is_permanently_and_totally_disabled",
  "individual_principal_place_of_abode_with_taxpayer_fraction", "individual_own_support_fraction_provided_by_individual",
  "child_principal_abode_fraction_of_taxable_year", "taxpayer_household_is_child_principal_place_of_abode",
  "taxpayer_is_parent_of_individual", "taxpayer_entitled_to_section_151_deduction_for_child_or_would_be_but_for_section_152_e",
  "person_is_child_within_federal_tax_child_definition", "qualifying_child_principal_place_of_abode_is_in_united_states",
  "qualifying_child_name_age_and_tin_included_on_return", "qualifying_child_name_included_on_return",
  "qualifying_child_ssn_included_on_return", "qualifying_child_ssn_is_valid_for_subsection_h",
  "qualifying_child_tin_included_on_return", "qualifying_child_tin_issued_on_or_before_return_due_date", "tin_included_on_return_claiming_exemption",
  "taxpayer_or_spouse_ssn_included_on_return", "taxpayer_or_spouse_ssn_is_valid_for_subsection_h",
  "taxpayer_includes_required_social_security_number_on_return", "spouse_includes_required_social_security_number_on_return",
  "qualified_individual_social_security_number_included_on_return",
  "childless_taxpayer_or_spouse_age_eligible_for_eitc", "childless_taxpayer_principal_place_of_abode_in_united_states_more_than_half_year",
]);
export const LISTED_FACTS: ReadonlySet<string> = new Set([STATUS, ...AMOUNTS, ...PEOPLE]);

type Facts = Readonly<Record<string, unknown>>;
type Members = ReadonlyArray<{ facts?: Facts }>;
type Slots = Readonly<Record<string, ReadonlyArray<{ name: string; default?: unknown }>>>;

const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && value.trim() === "");
/** A finite number, also written as text; null for anything else. */
function numeric(value: unknown): number | null {
  if (blank(value) || (typeof value !== "number" && typeof value !== "string")) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
/** An amount somebody gave: a finite number that isn't below $0. */
const amountOf = (facts: Facts, name: string) => {
  const value = numeric(facts[name]);
  return value !== null && value >= 0 ? value : null;
};
const same = (a: unknown, b: unknown) =>
  a === b || (numeric(a) !== null && numeric(a) === numeric(b)) || String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** The facts in a call that aren't on the list and have a value. A default
 *  says nothing; a name the program doesn't have always counts. */
export function otherFacts(inputs: Slots, facts: Facts = {}, members: Members = []): Record<string, unknown> {
  const slots = Object.values(inputs).flat();
  const says = (name: string, value: unknown) => {
    if (blank(value)) return false;
    const defaults = slots.filter((slot) => slot.name === name).map((slot) => slot.default);
    return defaults.length === 0 || !defaults.some((usual) => same(value, usual));
  };
  return Object.fromEntries([
    ...Object.entries(facts).filter(([name, value]) => !LISTED_FACTS.has(name) && says(name, value)),
    // An amount or a filing status of one person isn't the family's.
    ...members.flatMap((member) => Object.entries(member.facts ?? {}).filter(([name, value]) => !PEOPLE.has(name) && says(name, value))),
  ]);
}

/** Whether somebody of 17 or more is entered as a child for the credit. */
const tooOld = (facts: Facts, members: Members) =>
  [facts, ...members.map((member) => member.facts ?? {})].some(
    (f) => same(f.ctc_child_satisfies_subsection_c, true) && ["age", "individual_age_at_close_of_calendar_year"].some((name) => (numeric(f[name]) ?? 0) >= 17)
  );

// -- A credit that was denied before ------------------------------------------

/** The facts that say so, for either credit. Only "true" counts. */
export const DENIAL_FACTS: readonly string[] = [
  "prior_deficiency_denial_without_required_eligibility_information", "eitc_disallowance_period_applies",
  "ctc_fraud_disallowance_period_applies", "ctc_reckless_or_intentional_disregard_disallowance_period_applies",
];
/** The words for it in English and Spanish, without accents: denied,
 *  disallowed, rejected, banned and their like, the IRS's form for claiming
 *  again, and its notices. They need nothing beside them: a refund that was
 *  denied stops the credits too. */
const DENIAL = new RegExp(`\\b(${[
  "den(y|ies|ied|yed|ying|ial|ials)", "dis+al+ow\\w*", "(not|never|t)( \\w+)? al+ow\\w*", "reject\\w*", "ban(s|ned|ning)?", "bar(red|ring)", "refus(ed|al|als)",
  "revok\\w*", "revocation", "disqualif\\w*", "turned( \\w+){0,3} down", "(took|taken)( \\w+){0,3} away", "8862", "cp[- ]?79[ab]?",
  "neg(ar|aron|ado|ada|ados|adas|aba|aban|acion|aciones|o)", "nieg(a|an|ue|uen)", "deneg\\w*", "denieg\\w*", "rechaz\\w*", "rechac\\w*",
  "desautoriz\\w*", "desestim\\w*", "descalific\\w*", "prohib\\w*", "vet(ado|ada|aron)", "inhabilit\\w*", "revoc\\w*", "quit(aron|ado|ada|o)",
  "no( \\w+)? (permit\\w*|dej(aron|o|an)|aprob\\w*|acept\\w*)",
].join("|")})\\b`);
type Turns = ReadonlyArray<{ role: string; text: string }>;
/** Whether the visitor wrote one of these words, anywhere in the chat. */
const wrote = (turns: Turns, words: RegExp): boolean =>
  turns.some((turn) => turn.role === "user" && words.test(turn.text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, " ")));
export const deniedIn = (turns: Turns): boolean => wrote(turns, DENIAL);

// -- Other income and other credits ------------------------------------------

/** The words for income that isn't wages, and for what comes off the income, in
 *  English and Spanish. */
const OTHER_INCOME = [
  "interest", "dividends?", "stocks?", "shares", "bonds", "(capital )?gains?", "crypto\\w*", "bitcoin", "invest\\w*", "royalt\\w+", "rental\\w*", "rent(ed|ing|s)? (it |them )?out",
  "landlord", "tenants?", "self[- ]employ\\w*", "freelanc\\w*", "contractor", "gig", "uber", "lyft", "doordash", "1099\\w*", "k-1", "business\\w*", "farm\\w*", "partnership",
  "pensions?", "annuit\\w+", "retire\\w*", "social security(?! (numbers?|nos?|cards?))", "ssdi", "unemployment", "alimony", "gambl\\w*", "lotter\\w+", "winnings", "scholarships?",
  "abroad", "overseas", "foreign\\w*", "expat\\w*", "puerto rico", "exclu(de|des|ded|ding|sion|sions)", "iras?", "401 ?k", "403 ?b", "hsa",
  "interes(es)?", "dividendos?", "acciones", "ganancias?", "inversion(es)?", "criptomonedas?", "cobro( \\w+)? (alquiler|renta)", "alquilo", "por (mi )?cuenta propia", "autonom[oa]",
  "independiente", "negocios?", "extranjer\\w+", "otro pais", "pension", "pensiones", "jubila\\w+", "(?<!numeros? de )seguro social", "desempleo", "loteria", "excluy\\w*", "exclusion",
];
/** The words for other credits. */
const OTHER_CREDITS = [
  "savers?( s)? (tax )?credit", "child ?care", "day ?care", "(dependent|care)( \\w+){0,2} (care|credit)", "babysit\\w*", "nanny", "tuition", "college", "university", "education\\w*",
  "student loans?", "opportunity (tax )?credit", "lifetime learning", "solar", "energy", "electric (car|vehicle)s?", "ev credit", "adoption", "adopt(ed|ing)?", "premium tax credit",
  "marketplace", "obamacare", "guarderia", "ninera", "matricula", "universidad", "credito( \\w+){0,3} (ahorr\\w+|cuidado|educacion|adopcion)", "adopcion", "energia",
];
const anyOf = (words: readonly string[]) => new RegExp(`\\b(${words.join("|")})\\b`);
const [ANY_INCOME, ANY_MONEY] = [anyOf(OTHER_INCOME), anyOf([...OTHER_INCOME, ...OTHER_CREDITS])];
/** The child tax credit isn't given to somebody who wrote one of them all:
 *  whether the model passes the fact on doesn't matter. */
export const otherMoneyIn = (turns: Turns): boolean => wrote(turns, ANY_MONEY);
/** The earned income credit falls with the total income. So for somebody who
 *  wrote of other income it waits for that one; another credit changes nothing. */
export const otherIncomeIn = (turns: Turns): boolean => wrote(turns, ANY_INCOME);
/** Income from abroad: with some of its rules there is no earned income credit
 *  either. */
const ABROAD = /\b(abroad|overseas|foreign\w*|expat\w*|puerto rico|extranjer\w+|otro pais|exclu\w+)\b/;
export const abroadIn = (turns: Turns): boolean => wrote(turns, ABROAD);
/** Whether the visitor asked for the earned income credit. */
export const asksForEitc = (turns: Turns): boolean => wrote(turns, /\b(eitc|eic|earned income( tax)? credits?|credito( \w+){0,2} (por|de) (ingreso|trabajo)\w*)\b/);

// -- The check ---------------------------------------------------------------

/** What the check says, as the tools return it (`child_tax_credit`). */
export interface CheckedCredit {
  check: number;
  /** "asks" waits for a fact; "stopped" holds whatever comes next in the turn. */
  state: "shown" | "asks" | "stopped";
  /** What the visitor reads in place of the credit. */
  sentence?: string;
  waits_for?: string[];
  /** What the visitor reads beside the credit. */
  assumes?: string;
  /** Which of the other results the app may write into the answer itself. */
  may_say?: string[];
  /** The earned income credit is stopped, too: one of them was denied before. */
  both?: true;
  /** The earned income credit isn't given either: it waits for the total
   *  income, or it can't be calculated here. */
  eitc?: "waits" | "stops";
  /** Only the earned income credit is held, not the child tax credit. */
  only?: true;
}

const PREPARER = "The IRS or a tax preparer can tell you the amount.";
export const SENTENCES = {
  larger: `The child tax credit may be larger than your tax here, and then you may get only part of the rest. Axiom can't calculate that part yet. ${PREPARER}`,
  // $500 for another dependent is never paid out.
  noChild: `The credit for other dependents may be larger than your tax here, and then you don't get the rest. Axiom can't calculate the amount yet. ${PREPARER}`,
  special: `Axiom can calculate the child tax credit so far only in simple cases: income from wages, and no other credits, adjustments or special rules. ${PREPARER}`,
  failed: `Axiom couldn't check the child tax credit just now, so it isn't shown. ${PREPARER}`,
  total: "What is your total income for the year before deductions (your adjusted gross income)? The credit gets smaller for high incomes.",
  eitcTotal: "What is your total income for the year before deductions (your adjusted gross income)? Axiom needs it for your earned income tax credit.",
  eitcStops: "Axiom can't give your earned income tax credit here either.",
  eitcAbroad: `Axiom can't calculate the earned income tax credit yet for somebody with income from abroad. ${PREPARER}`,
  investments: "This assumes that your income from investments is within the limit for this credit.",
  noOther: "This assumes that you have no other income, and that the IRS hasn't denied you this credit in an earlier year.",
  why: "Axiom needs this for the child tax credit: when the credit is larger than your tax, you may get only part of the rest.",
  earlier:
    "A fact from earlier in this chat keeps Axiom from calculating the child tax credit. If it no longer applies, please ask again in a new chat. " +
    "The IRS or a tax preparer can tell you the amount.",
  notDenied: "This assumes that the IRS hasn't denied you this credit in an earlier year.",
  unchecked: "I have to calculate your child tax credit again before I can name an amount. Please ask me for it once more.",
} as const;
const yearOnly = (year: string) => `Axiom can calculate the child tax credit only for ${year} so far. ${PREPARER}`;
const QUESTIONS = [
  { fact: STATUS, words: "how do you file: single, jointly, separately or as head of household" },
  { fact: WAGES, words: "how much did you earn from work in the year" },
  { fact: TAXABLE, words: "what is your taxable income, after deductions" },
];
const askFor = (open: typeof QUESTIONS): string => {
  const words = open.map((question) => question.words).join(", and ");
  return `${words[0].toUpperCase()}${words.slice(1)}? ${SENTENCES.why}`;
};
/** The question where nothing was calculated for the credit yet. */
export const askForAll = (): string => askFor(QUESTIONS);

export const stoppedCredit = (sentence: string, both = false): CheckedCredit => ({ check: CREDIT_CHECK, state: "stopped", sentence, ...(both && { both }) });

export interface CreditCall {
  inputs: Slots;
  facts?: Facts;
  members?: Members;
  /** The first day of the period that was calculated. */
  start: string;
  /** `CHECK_OUTPUTS` from a calculation with the same facts; null if it failed. */
  results: ReadonlyArray<{ name: string; value?: unknown }> | null;
  amounts: RuleAmounts;
  /** Facts from earlier calls in this chat that this one leaves out. */
  leftOut?: Facts;
  /** The visitor wrote of other income or another credit, and of one abroad. */
  said?: boolean;
  abroad?: boolean;
  /** Among it, other income. */
  income?: boolean;
}

/** Whether a fact that isn't on the list says nothing about other income: other
 *  credits, a credit that was denied, deductions. */
const noIncome = (name: string) => /credit|^cdcc$|^(standard|salt|misc)_deduction$|^tax_unit_itemizes$/.test(name) || DENIAL_FACTS.includes(name);
const isAbroad = (name: string) => /foreign|abroad|911|puerto_rico|possession/.test(name);

/** Whether the earned income credit in a calculation can be given: what stands
 *  beside it, or what stands in its place. The credit falls with the total
 *  income, and without one the program goes by the earnings alone. So it waits
 *  for the total income where the visitor's words, a fact in the call or an
 *  earlier one speak of other income. */
export function checkEitc({ inputs, facts = {}, members = [], leftOut = {}, income = false, abroad = false }: Omit<CreditCall, "start" | "results" | "amounts" | "said">):
  { assumes: string } | { held: CheckedCredit } {
  const names = Object.keys({ ...otherFacts(inputs, facts, members), ...otherFacts(inputs, leftOut) });
  if (abroad || names.some(isAbroad)) return { held: { ...stoppedCredit(SENTENCES.eitcAbroad), eitc: "stops", only: true } };
  const other = income || names.some((name) => !noIncome(name));
  const total = numeric(facts[TOTAL]);
  if (total !== null && total > 0) {
    return { assumes: [SENTENCES.notDenied, ...(other && blank(facts.eitc_relevant_investment_income) ? [SENTENCES.investments] : [])].join(" ") };
  }
  if (!other && blank(leftOut[TOTAL])) return { assumes: SENTENCES.noOther };
  return { held: { check: CREDIT_CHECK, state: "asks", sentence: SENTENCES.eitcTotal, waits_for: [TOTAL], eitc: "waits", only: true } };
}

/** Whether the credit in a calculation can be given. */
export function checkCredit({ inputs, facts = {}, members = [], start, results, amounts, leftOut = {}, said = false, abroad = false, income = false }: CreditCall): CheckedCredit {
  const perChild = amounts[PER_CHILD];
  // The amount per child is set for one year.
  if (!perChild) return stoppedCredit(SENTENCES.failed);
  if (start.slice(0, 4) !== perChild.from.slice(0, 4)) return { ...stoppedCredit(yearOnly(perChild.from.slice(0, 4))), eitc: "stops" };
  const inForce = (id: string | undefined) => {
    const found = id === undefined ? undefined : amounts[id];
    return found && found.from <= start && (!found.to || start <= found.to) ? found.value : NaN;
  };
  const others = Object.keys(otherFacts(inputs, facts, members));
  const before = Object.keys(otherFacts(inputs, leftOut));

  const read = (name: string) => {
    const value = results?.find((result) => result.name === name)?.value;
    return typeof value === "number" ? value : NaN;
  };
  const got = Object.fromEntries(Object.entries(NEEDED).map(([key, name]) => [key, read(name)])) as Record<keyof typeof NEEDED, number>;
  const [wages, taxable] = [amountOf(facts, WAGES), amountOf(facts, TAXABLE)];
  const given = numeric(facts[TOTAL]);
  // Not a family with wages alone: only the earned income credit may be said,
  // with other income only from the total income.
  if (said || others.length > 0 || before.length > 0 || tooOld(facts, members)) {
    const stop = stoppedCredit(said || before.length === 0 || others.length > 0 ? SENTENCES.special : SENTENCES.earlier);
    const eitc = checkEitc({ inputs, facts, members, leftOut, income, abroad });
    if ("held" in eitc) return { ...stop, eitc: eitc.held.eitc };
    return wages !== null && got.eitcChildren >= got.children ? { ...stop, may_say: [EITC] } : stop;
  }
  const credit = Math.max(read(CREDIT), read("ctc_before_advance_payments"));
  const status = numeric(facts[STATUS]);
  const deduction = status === null ? 0 : inForce(DEDUCTIONS[String(status)]);
  const [each, rate, above] = [inForce(PER_CHILD), inForce(RATE), inForce(ABOVE)];
  // A number that is missing here can't count for the credit.
  if (![...Object.values(got), credit, ...CREDIT_OUTPUTS.map(read), deduction, each, rate, above].every(Number.isFinite)) return stoppedCredit(SENTENCES.failed);

  const may_say = [
    ...(got.eitcChildren >= got.children && wages !== null ? [EITC] : []),
    ...(status !== null && taxable !== null ? [REGULAR_TAX] : []),
  ];
  const asks = (sentence: string, waits_for: string[]): CheckedCredit => ({ check: CREDIT_CHECK, state: "asks", sentence, waits_for, may_say });
  const stops = (sentence: string): CheckedCredit => ({ ...stoppedCredit(sentence), may_say });

  // A total income below the wages can't be right, apart from adjustments.
  const total = given !== null && given >= (wages ?? 0) ? given : null;
  const high = Math.max(wages ?? 0, taxable ?? 0) > got.limit / 2;
  if (total === null && (high || !blank(leftOut[TOTAL]))) {
    return given !== null && given !== 0 ? stops(SENTENCES.special) : asks(SENTENCES.total, [TOTAL]);
  }
  const open = QUESTIONS.filter(({ fact }) => (fact === STATUS ? status === null : amountOf(facts, fact) === null));
  if (open.length > 0) return asks(askFor(open), open.map((question) => question.fact));

  // Income that isn't wages, at least: it may be taxed at 0%.
  const other = Math.max(0, (total ?? 0) - wages!, taxable! - Math.max(0, wages! - deduction));
  const tax = Math.max(0, got.tax - TABLE_ROUNDING - got.topRate * other);
  // What a high income takes off comes off the part for the children first.
  const paidOut = Math.min(Math.max(0, each * got.children - got.phaseOut), rate * Math.max(0, got.earnings - above));
  // Half a cent for the binary fractions of the comparison itself.
  if (credit - tax > Math.max(0, paidOut) + 0.005) return stops(got.children > 0 ? SENTENCES.larger : SENTENCES.noChild);
  // What the call may have left out, in words the visitor can check.
  const assumed = [
    ...(total === null ? [`a total income of no more than ${formatValue(got.limit, "USD")}`] : []), ...(other === 0 ? ["no income but wages"] : []), "no other tax credits",
  ];
  return {
    check: CREDIT_CHECK,
    state: "shown",
    ...(credit > 0 && { assumes: `This assumes ${assumed.slice(0, -1).join(", ")}${assumed.length > 2 ? "," : ""}${assumed.length > 1 ? " and " : ""}${assumed.at(-1)}.` }),
  };
}

/** The check over the calls of one answer. A stop holds for all of them: a
 *  call that leaves the inconvenient fact out doesn't bring the credit back.
 *  A question holds until a call has the fact and keeps the others. */
export function creditTurn() {
  let stopped: CheckedCredit | null = null;
  let asked: { credit: CheckedCredit; facts: Facts } | null = null;
  return (credit: CheckedCredit | null, facts: Facts = {}): CheckedCredit | null => {
    if (credit?.state === "stopped" && (!stopped || credit.both)) stopped = credit;
    if (stopped) return stopped;
    if (credit?.state === "asks") {
      asked = { credit, facts };
      return credit;
    }
    if (!asked) return credit;
    const { credit: question, facts: before } = asked;
    const keeps = Object.entries(before).every(([name, value]) => blank(value) || question.waits_for!.includes(name) || same(value, facts[name]));
    if (!keeps || question.waits_for!.some((name) => numeric(facts[name]) === null)) return question;
    asked = null;
    return credit ?? { check: CREDIT_CHECK, state: "shown" };
  };
}

// -- The results of an answer ------------------------------------------------

interface Call {
  toolName: string;
  args?: unknown;
  result?: unknown;
}
const fields = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
const list = (value: unknown) => (Array.isArray(value) ? value.map(fields) : []);
const taxCall = ({ toolName, args, result }: Call) =>
  (toolName === "compute" || toolName === "lookup_value") && [fields(args).program, fields(result).program].includes(TAX);

/** The check in a tool's result, or null. */
export function creditIn(result: unknown): CheckedCredit | null {
  const credit = fields(fields(result).child_tax_credit);
  return typeof credit.state === "string" ? (credit as unknown as CheckedCredit) : null;
}

/** Where the credit stands after these calls: a stop anywhere counts. */
export function creditAfter(calls: readonly Call[]): CheckedCredit | null {
  const credits = calls.flatMap((call) => creditIn(call.result) ?? []);
  return credits.find((credit) => credit.both) ?? credits.find((credit) => credit.state === "stopped") ?? credits.at(-1) ?? null;
}
/** One that isn't given: its sentence stands in the credit's place. */
export type HeldCredit = CheckedCredit & { state: "asks" | "stopped"; sentence: string };
export const isHeld = (credit: CheckedCredit | null): credit is HeldCredit => credit !== null && credit.state !== "shown";

/** Whether a call's result holds an amount for the credit; with `either`, for
 *  the earned income credit too. */
export function holdsCredit(call: Call, either = false): boolean {
  const { name, value, outputs } = fields(call.result);
  const credits = either ? [...CREDIT_OUTPUTS, ...EITC_OUTPUTS] : CREDIT_OUTPUTS;
  return taxCall(call) && [{ name, value }, ...list(outputs)].some((output) => credits.includes(String(output.name)) && !blank(output.value) && output.value !== 0);
}

/** Whether a call said that a credit was denied before. */
export const saysDenied = (call: Call): boolean => {
  const { facts, members } = fields(call.args);
  return taxCall(call) && [fields(facts), ...list(members).map((member) => fields(member.facts))].some((f) => DENIAL_FACTS.some((name) => same(f[name], true)));
};

/** The results that aren't given where this credit is held. */
export const heldOutputs = (credit: HeldCredit): readonly string[] =>
  [...(credit.only ? [] : CREDIT_OUTPUTS), ...(credit.both || credit.eitc ? EITC_OUTPUTS : [])];

/** The calls as the page shows them: one that gave the credit loses it once
 *  another call in the same answer has stopped it. */
export function withoutHeldCredit<T extends Call>(calls: readonly T[]): T[] {
  const credit = creditAfter(calls);
  if (!isHeld(credit)) return [...calls];
  const gone = heldOutputs(credit);
  return calls.map((call): T => {
    if (!holdsCredit(call, credit.both || credit.eitc !== undefined)) return call;
    const result = fields(call.result);
    if (!Array.isArray(result.outputs)) return !gone.includes(String(result.name)) ? call : { ...call, result: { error: credit.sentence, program: TAX } } as T;
    return {
      ...call,
      result: {
        ...result,
        outputs: list(result.outputs).filter((output) => !gone.includes(String(output.name))),
        not_calculated: [...list(result.not_calculated), { outputs: gone, reason: credit.sentence }],
      },
    } as T;
  });
}

/** Under a name the program doesn't have: the year, or a "yes" about who is in
 *  the family. It says nothing against the credit. */
const harmless = (name: string, value: unknown) =>
  (/year|period/.test(name) && /^20\d\d$/.test(String(value))) ||
  (same(value, true) && !/income|credit|care|gain|foreign|exclu|self|interest/.test(name) &&
    /(^|_)(child|children|kids?|dependents?|head|household|single|married|jointly|spouse|parent|ssns?|social_security_numbers?|tin|citizens?|resident|live[sd]?)(_|$)/.test(name));

/** What earlier calls of the chat said against the credit and this one
 *  doesn't. A fact that isn't on the list counts for the rest of the chat: a
 *  model that writes 0 for it hasn't heard the visitor say so. Under a name the
 *  program doesn't have, it counts until its number comes under another name.
 *  The total income counts until a call gives one again. */
export function leftOutOf(inputs: Slots, calls: readonly Call[], facts: Facts = {}, members: Members = []): Facts {
  const known = new Set(Object.values(inputs).flat().map((slot) => slot.name));
  const now = [facts, ...members.map((member) => member.facts ?? {})];
  const numbers = new Set([members.length, ...now.flatMap((f) => Object.entries(f)).flatMap(([name, value]) => (known.has(name) ? [numeric(value)] : []))]);
  const said: Record<string, unknown> = {};
  for (const call of calls.filter(taxCall)) {
    const before = fields(fields(call.args).facts);
    const others = otherFacts(inputs, before, list(fields(call.args).members).map((member) => ({ facts: fields(member.facts) })));
    for (const [name, value] of Object.entries(others)) {
      const number = numeric(value);
      const counts = known.has(name) ? !LISTED_FACTS.has(name) : !same(value, false) && number !== 0 && !(number !== null && numbers.has(number)) && !harmless(name, value);
      if (counts) said[name] = value;
    }
    if (numeric(before[TOTAL])) said[TOTAL] = before[TOTAL];
  }
  if (numeric(facts[TOTAL])) delete said[TOTAL];
  return said;
}

/** The whole answer where the credit is held, from the results that may be
 *  given. `sentence` is what stands in the credit's place, `reasons` what else
 *  is missing from the tax. */
export function heldAnswer(calls: readonly Call[], credit: CheckedCredit | null, sentence: string, reasons: readonly string[], asked = true): string {
  const taxes = calls.filter((call) => taxCall(call) && !("error" in fields(call.result)));
  const outputs = taxes.flatMap((call) => {
    const result = fields(call.result);
    return (Array.isArray(result.outputs) ? list(result.outputs) : [result]).map((output) => ({ ...output, call, year: String(result.period ?? fields(result.applied).period ?? "").slice(0, 4) }));
  }) as Array<Record<string, unknown> & { call: Call; year: string }>;
  /** A result that every call gives the same, or null. */
  const only = (name: string) => {
    const found = outputs.filter((output) => output.name === name);
    const allowed = credit?.may_say?.includes(name) && found.length > 0 && found.every((output) => output.value === found[0].value && output.year === found[0].year);
    return allowed && typeof found[0].value === "number" ? { value: found[0].value, year: found[0].year, output: found[0] } : null;
  };
  const lines: string[] = [];
  const eitc = only(EITC);
  if (credit?.both) {
    // Neither credit, and no question for the other one.
  } else if (eitc && eitc.value > 0) {
    const assumes = fields(fields(eitc.output.call.result).earned_income_credit).assumes;
    lines.push(`**Your earned income tax credit for ${eitc.year} is ${formatValue(eitc.value, "USD")}.** ${typeof assumes === "string" ? assumes : SENTENCES.noOther}`);
  } else if (!asked || credit?.eitc || !outputs.some((output) => output.name === EITC)) {
    // Nobody asked for it, it's said below after the reason, or no call gave it.
  } else if (eitc && !eitc.output.zero_because) {
    lines.push("With this income there is no earned income tax credit.");
  } else if (!credit?.waits_for?.some((name) => name === WAGES || name === STATUS)) {
    lines.push("Please ask for your earned income tax credit in a separate question, with each child's age, how long the child lived with you, and whether all of you have Social Security numbers.");
  }
  const tax = only(REGULAR_TAX);
  if (tax) lines.push(`Your regular tax for ${tax.year}, before credits, is ${formatValue(tax.value, "USD")}.`);
  lines.push(sentence);
  if (asked && credit?.eitc && !credit.only) lines.push(credit.eitc === "waits" ? SENTENCES.eitcTotal : SENTENCES.eitcStops);
  lines.push(...reasons);
  const programs = calls.filter((call) => (call.toolName === "compute" || call.toolName === "lookup_value") && !taxCall(call) && !("error" in fields(call.result)));
  if (programs.length > 0) lines.push("Please ask about the other program in a separate question.");
  return [...new Set(lines)].join("\n\n");
}

/** Numbers that aren't amounts: the IRS's forms and phone lines. */
const NOT_AMOUNTS = /\b(form|forms|formulario|schedule|anexo|publication|publicaci[oó]n|notice)\s+\d{3,5}\b|\b(1[-. ])?\(?8\d\d\)?[-. ]\d{3}[-. ]\d{4}\b/giu;
/** The hundreds and thousands in words, English and Spanish. */
export const IN_WORDS = /\b(hundred|thousand|mil|cien|cientos?)\b|cient[oa]s\b|\bquinient[oa]s\b/iu;
const MONEY = String.raw`\p{Sc}|k\b|dollars?\b|bucks\b|usd\b|d[oó]lares\b`;
const NUMBER = new RegExp(String.raw`(\p{Sc}\s?|\busd\s?)?(\d(?:[\d.,'’\u00a0\u202f]*\d)?)(\s?(?:${MONEY}))?`, "giu");
/** The most that six children could bring. A larger family's is a multiple of
 *  the amount per child, in full or as paid out. */
const LARGEST = 13_200;

/** The credit's name, in English and Spanish. */
export const NAMES_CREDIT = /child tax credits?|\bctc\b|cr[eé]ditos?( tributarios?| fiscal(es)?| de impuestos)? (por|para|de) (hijos?|hij[oa]s|ni[nñ]os|menores)/i;

/** Whether a text without a calculation of its own names an amount that could
 *  be the credit, in whatever language. In words it knows English and Spanish.
 *  With another `largest` it finds other amounts, too. */
export function namesAmount(text: string, known: Iterable<number>, largest = LARGEST): boolean {
  const plain = text.replace(NOT_AMOUNTS, " ");
  if (/[^\P{Nd}0-9]/u.test(plain) || IN_WORDS.test(plain)) return true;
  const allowed = new Set(known);
  return [...plain.matchAll(NUMBER)].some(([, before, digits, after]) => {
    const value = Number(digits.replace(/[.,]\d{1,2}$/, "").replace(/\D/g, ""));
    if (/k\s*$/i.test(after ?? "")) return true;
    if (value === 0 || allowed.has(value) || (value > largest && value % 2200 !== 0 && value % 1700 !== 0)) return false;
    return Boolean(before || after) || (value >= 100 && !(digits.length === 4 && value >= 2010 && value <= 2035));
  });
}
