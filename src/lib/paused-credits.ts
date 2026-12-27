/**
 * The federal child tax credit, with the credit for other dependents and the
 * additional child tax credit, and the earned income tax credit. The chatbot
 * gives no amount of them, whatever facts a call has: too many families' amounts
 * rest on something nobody asked them (a child's Social Security number, income
 * from investments, a credit that was denied before).
 *
 * Their results are entries in stopped-results.ts, so every tool, card and page
 * and an open chat's calculations lose them there. The model reads `sentence`,
 * without a number that it could work with. The app prints `creditNotice` under
 * the answer, with the limits that hold for everybody: their numbers and year
 * come from the rules, through the catalogue. It doesn't read the answer, so
 * the notice has to be true beside whatever the model wrote.
 *
 * To give the amounts again, delete the two entries in stopped-results.ts and
 * PAUSED_LINE in copy.ts.
 */
import { getCatalog, getProgram } from "./catalog";
import type { TAX_NUMBERS } from "./tax-numbers";

export const TAX = "us-fiit";

export interface PausedCredit {
  /** Every result of the federal income tax that is part of the credit. */
  outputs: readonly string[];
  /** Why there is no amount, for the model, the cards and the pages. */
  sentence: string;
  /** The limits and the IRS's own tool, for the visitor. */
  limits: string;
}

const limit = (name: (typeof TAX_NUMBERS)[number]) => getCatalog().tax_numbers[name];
const usd = (name: (typeof TAX_NUMBERS)[number], at = 0) => `$${limit(name).values[at].toLocaleString("en-US")}`;
/** The year for which the release holds the yearly amounts. */
const YEAR = limit("eitc_maximum_credit_amounts").from.slice(0, 4);
const results = (pattern: RegExp) => getProgram(TAX)!.outputs.map(({ name }) => name).filter((name) => pattern.test(name));

export const CHILD_CREDIT: PausedCredit = {
  // The last ones only carry on what a call puts in as a credit.
  outputs: results(/^ctc_|^income_tax_non_refundable_credits$|_disallowed_credits$|^credits_allowed_after_/),
  sentence:
    "Axiom can't calculate the child tax credit at the moment, nor the credit for other dependents or the additional child tax credit: " +
    "it doesn't ask yet about each child's Social Security number, about other credits, or whether the IRS denied the credit before. A tax preparer can tell you the amount.",
  limits: [
    `For ${YEAR}, the child tax credit takes up to ${usd("ctc_child_maximum_amount")} off your tax for each child under ${limit("ctc_child_age_ceiling_exclusive").values[0]}, ` +
      `and the credit for other dependents up to ${usd("ctc_other_dependent_amount_under_subsection_h")} for each of them. ` +
      `Both get smaller above an income of ${usd("ctc_other_phase_out_threshold_under_subsection_h")}, or ${usd("ctc_joint_phase_out_threshold_under_subsection_h")} on a joint return. ` +
      `If the child tax credit is larger than your tax, up to ${usd("ctc_refundable_child_amount")} for each child can be paid out to you, depending on what you earned: the additional child tax credit.`,
    "The IRS's [online tool](https://www.irs.gov/help/ita/does-my-childdependent-qualify-for-the-child-tax-credit-or-the-credit-for-other-dependents) " +
      "says whether a child or another dependent qualifies, but not for how much. A tax preparer can tell you the amount.",
  ].join("\n\n"),
};

export const EARNED_CREDIT: PausedCredit = {
  outputs: results(/^eitc(_|$)/),
  sentence:
    "Axiom can't calculate the earned income tax credit (EITC) at the moment: " +
    "it doesn't ask yet about each child's Social Security number, about income from investments, or whether the IRS denied the credit before. " +
    "The IRS's EITC Assistant can tell you whether you qualify and for how much.",
  limits: [
    `The EITC is for people with low or moderate income from work. For ${YEAR} it's at most ${usd("eitc_maximum_credit_amounts")} without children, ` +
      `${usd("eitc_maximum_credit_amounts", 1)} with one child, ${usd("eitc_maximum_credit_amounts", 2)} with two, and ${usd("eitc_maximum_credit_amounts", 3)} with three or more. ` +
      `It gets smaller above an income of ${usd("eitc_threshold_phaseout_amounts_other")} without children or ${usd("eitc_threshold_phaseout_amounts_other", 1)} with children; ` +
      `on a joint return, above ${usd("eitc_threshold_phaseout_amounts_joint")} or ${usd("eitc_threshold_phaseout_amounts_joint", 1)}. ` +
      `There is none with more than ${usd("eitc_maximum_investment_income")} of income from investments. ` +
      // 26 USC 32(c)(1)(A)(ii)(II): either spouse, at the close of the year.
      `Without children you have to be ${limit("eitc_childless_minimum_age").values[0]} to ${limit("eitc_childless_age_ceiling_exclusive").values[0] - 1} years old at the end of the year; on a joint return it's enough if one of you is.`,
    "The IRS's [EITC Assistant](https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit/use-the-eitc-assistant) can tell you whether you qualify and for how much.",
  ].join("\n\n"),
};

export const PAUSED_CREDITS: readonly PausedCredit[] = [CHILD_CREDIT, EARNED_CREDIT];

/** Where a calculation of the income tax left the credits out and no call asked
 *  for one. */
export const CREDITS_LEFT_OUT = "Axiom doesn't calculate the child tax credit and the earned income tax credit at the moment.";

const PAUSED_FOR_NOW =
  "**Paused for now: amounts of the child tax credit and the earned income tax credit.** " +
  "If the answer above names an amount for one of them, it doesn't come from Axiom's rules and may be wrong. " +
  "Axiom doesn't ask yet about each child's Social Security number, other credits, income from investments, or whether the IRS denied you a credit before.";
const ASK = "Ask about one of them for its limits and the IRS's own tool.";

/** The reasons of an answer's calls as the visitor reads them: what they say on
 *  the credits becomes one notice, with the limits of those that a call asked
 *  for, and stands last. */
export function forVisitor(reasons: Iterable<string>): string[] {
  const all = [...new Set(reasons)];
  const asked = PAUSED_CREDITS.filter(({ sentence }) => all.includes(sentence));
  const others = all.filter((reason) => reason !== CREDITS_LEFT_OUT && !asked.some(({ sentence }) => sentence === reason));
  if (others.length === all.length) return others;
  return [...others, [PAUSED_FOR_NOW, ...(asked.length > 0 ? asked.map(({ limits }) => limits) : [ASK])].join("\n\n")];
}

/** An earlier answer as the model reads it: without the limits, so that it has
 *  no number to multiply. */
export const forModel = (text: string): string =>
  [CHILD_CREDIT.limits, EARNED_CREDIT.limits, ASK].reduce((rest, part) => rest.replaceAll(`\n\n${part}`, ""), text).replaceAll(PAUSED_FOR_NOW, CREDITS_LEFT_OUT);
