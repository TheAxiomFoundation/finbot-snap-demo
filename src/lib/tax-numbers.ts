/** The parameters of the federal income tax whose numbers the app reads itself:
 *  the limits that it prints on the paused credits (paused-credits.ts), and the
 *  tax brackets, by which it knows the steps of a regular tax in an answer
 *  (paused-answer.ts). scripts/generate-catalog.ts takes them from the release
 *  into the catalogue. */
export const TAX_NUMBERS = [
  "ctc_child_maximum_amount", "ctc_child_age_ceiling_exclusive", "ctc_other_dependent_amount_under_subsection_h", "ctc_refundable_child_amount",
  "ctc_other_phase_out_threshold_under_subsection_h", "ctc_joint_phase_out_threshold_under_subsection_h",
  "eitc_maximum_credit_amounts", "eitc_threshold_phaseout_amounts_other", "eitc_threshold_phaseout_amounts_joint", "eitc_maximum_investment_income",
  "eitc_childless_minimum_age", "eitc_childless_age_ceiling_exclusive",
  "income_tax_bracket_rates", "income_tax_bracket_thresholds_single", "income_tax_bracket_thresholds_joint",
  "income_tax_bracket_thresholds_separate", "income_tax_bracket_thresholds_head_of_household",
] as const;
