/**
 * The federal child tax credit, with the credit for other dependents and the
 * additional child tax credit, and the earned income tax credit. The chatbot
 * gives no amount of them, whatever facts a call has: too many families' amounts
 * rest on something nobody asked them (a child's Social Security number, income
 * from investments, a credit that was denied before).
 *
 * Their results are entries in stopped-results.ts, so every tool, card and page
 * and an open chat's history lose them there. This file holds what the visitor
 * reads instead, with the limits that hold for everybody. The numbers and their
 * year come from the rules, through the catalogue.
 *
 * To give the amounts again, delete the two entries in stopped-results.ts.
 */
import { getCatalog, getProgram } from "./catalog";
import type { CREDIT_LIMITS } from "./credit-limits";

export const TAX = "us-fiit";

export interface PausedCredit {
  /** Every result of the federal income tax that is part of the credit. */
  outputs: readonly string[];
  /** The whole text for the visitor. */
  sentence: string;
  /** The names that people use for it. */
  words: RegExp;
}

const limit = (name: (typeof CREDIT_LIMITS)[number]) => getCatalog().limits[name];
const usd = (name: (typeof CREDIT_LIMITS)[number], at = 0) => `$${limit(name).values[at].toLocaleString("en-US")}`;
/** The year for which the release holds the yearly amounts. */
const YEAR = limit("eitc_maximum_credit_amounts").from.slice(0, 4);
const results = (pattern: RegExp) => getProgram(TAX)!.outputs.map(({ name }) => name).filter((name) => pattern.test(name));

export const CHILD_CREDIT: PausedCredit = {
  // The last ones only carry on what a call puts in as a credit.
  outputs: results(/^ctc_|^income_tax_non_refundable_credits$|_disallowed_credits$|^credits_allowed_after_/),
  words: new RegExp(
    "\\b(child(ren)?s?( s)? (tax )?credits?|kids?( s)? (tax )?credits?|a?ctc|additional child tax|other dependents? (tax )?credits?|" +
    "credits?( (do|does|can|could|would|will|is|are|there|i|we|you|they|get|gets|claim|have|available))* for (other |my |the |our |a |each |every |two |three |both )*(dependents?|kids?|sons?|daughters?|child(ren)?)(?! ?care)|" +
    "creditos?((?! cuidado) \\w+){0,3} (por|para|de) (mis |los |las |otros |cada |tener |dos |tres )*(hij[oa]s?|nin[oa]s?|menores|dependientes?))\\b"
  ),
  sentence: [
    "Axiom can't calculate your child tax credit at the moment, nor the credit for other dependents or the additional child tax credit. " +
      "It doesn't ask yet about each child's Social Security number, about other credits, or whether the IRS denied you the credit before.",
    `For ${YEAR}, the child tax credit takes up to ${usd("ctc_child_maximum_amount")} off your tax for each child under ${limit("ctc_child_age_ceiling_exclusive").values[0]}, ` +
      `and the credit for other dependents up to ${usd("ctc_other_dependent_amount_under_subsection_h")} for each of them. ` +
      `Both get smaller above an income of ${usd("ctc_other_phase_out_threshold_under_subsection_h")}, or ${usd("ctc_joint_phase_out_threshold_under_subsection_h")} on a joint return. ` +
      `If the child tax credit is larger than your tax, up to ${usd("ctc_refundable_child_amount")} for each child can be paid out to you, depending on what you earned: the additional child tax credit.`,
    "The IRS's online tool (https://www.irs.gov/help/ita/does-my-childdependent-qualify-for-the-child-tax-credit-or-the-credit-for-other-dependents) " +
      "says whether a child or another dependent qualifies, but not for how much. A tax preparer can tell you the amount.",
  ].join("\n\n"),
};

export const EARNED_CREDIT: PausedCredit = {
  outputs: results(/^eitc(_|$)/),
  words: /\b(eitc|eic|earned income( tax)? credits?|creditos?( \w+){0,3} (por|de|del) (el |los )?(ingresos?|trabajo)( \w+){0,3})\b/,
  sentence: [
    "Axiom can't calculate your earned income tax credit (EITC) at the moment. " +
      "It doesn't ask yet about each child's Social Security number, about income from investments, or whether the IRS denied you the credit before.",
    `The EITC is for people with low or moderate income from work. For ${YEAR} it's at most ${usd("eitc_maximum_credit_amounts")} without children, ` +
      `${usd("eitc_maximum_credit_amounts", 1)} with one child, ${usd("eitc_maximum_credit_amounts", 2)} with two, and ${usd("eitc_maximum_credit_amounts", 3)} with three or more. ` +
      `It gets smaller above an income of ${usd("eitc_threshold_phaseout_amounts_other")} without children or ${usd("eitc_threshold_phaseout_amounts_other", 1)} with children; ` +
      `on a joint return, above ${usd("eitc_threshold_phaseout_amounts_joint")} or ${usd("eitc_threshold_phaseout_amounts_joint", 1)}. ` +
      `There is none with more than ${usd("eitc_maximum_investment_income")} of income from investments. ` +
      `Without children you have to be ${limit("eitc_childless_minimum_age").values[0]} to ${limit("eitc_childless_age_ceiling_exclusive").values[0] - 1} years old.`,
    "The IRS's EITC Assistant (https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit/use-the-eitc-assistant) can tell you whether you qualify and for how much.",
  ].join("\n\n"),
};

export const PAUSED_CREDITS: readonly PausedCredit[] = [CHILD_CREDIT, EARNED_CREDIT];

/** Under a calculation of the income tax in which nobody asked for a credit. */
export const CREDITS_LEFT_OUT =
  "Axiom doesn't calculate the child tax credit and the earned income tax credit at the moment. Ask about one of them for its limits and the IRS's own tool.";

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
/** The paused credits that a text names. */
export const creditsNamed = (text: string): PausedCredit[] => PAUSED_CREDITS.filter(({ words }) => words.test(plain(text)));

/** Numbers that aren't amounts: percentages, the IRS's forms and phone lines. */
const NOT_AMOUNTS =
  /\b(form|forms|formulario|schedule|anexo|publication|publicaci[oó]n|notice)\s+\d{3,5}\b|\b(1[-. ])?\(?8\d\d\)?[-. ]\d{3}[-. ]\d{4}\b|\d[\d.,]*\s?(%|percent\b|por ciento\b)/giu;
/** The hundreds and thousands in words, English and Spanish. */
const IN_WORDS = /\b(hundred|thousand|million|grand|mil|mill[oó]n|cien|cientos?)\b|cient[oa]s\b|\bquinient[oa]s\b/iu;
const NUMBER = /(\p{Sc}\s?|\busd\s?)?(\p{Nd}(?:[\p{Nd}.,'’]*\p{Nd})?)(\s?(?:\p{Sc}|k\b|dollars?\b|bucks\b|usd\b|d[oó]lares\b))?/giu;

/** The whole dollars of the amounts that a text names, and every other number
 *  that could be one: from 100 on, unless it's a year. NaN stands for one that
 *  isn't written in plain digits. */
export function amountsIn(text: string): number[] {
  const rest = text.replace(NOT_AMOUNTS, " ");
  const found = [...rest.matchAll(NUMBER)].flatMap(([, before, digits, after]) => {
    if (/k$/i.test(after ?? "") || /[^0-9.,'’]/.test(digits)) return [NaN];
    const value = Number(digits.replace(/[.,]\d{1,2}$/, "").replace(/\D/g, ""));
    const year = /^\d{4}$/.test(digits) && value >= 1900 && value <= 2100;
    return before || after || (value >= 100 && !year) ? [value] : [];
  });
  return IN_WORDS.test(rest) ? [...found, NaN] : found;
}

/** The IRS's tools as links, for the chat. Cards and pages show the address. */
export const withLinks = (text: string): string => text.replace(/(online tool|EITC Assistant) \((https:\/\/www\.irs\.gov\/[^\s)]+)\)/g, "[$1]($2)");
