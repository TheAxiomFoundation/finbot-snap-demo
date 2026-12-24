/**
 * SNAP member slots that, when true, say the person holds a noncitizen
 * immigration status now. A member stated to hold one is sent to the rules
 * with member_is_us_citizen false (see request-builder.ts); the catalog
 * default is true in four states.
 *
 * Only slots that change what is sent are listed: those a program with a
 * true default has (AZ, CA, CO, NY), and those anywhere whose names
 * IMMIGRATION_STATUS_FACT misses, which left the citizen assumption on. Any
 * other status already gets its program's false default.
 *
 * Picked by reading slot names, not by pattern. Left out on purpose is
 * anything that can be true of a present U.S. citizen or national: past
 * events (entered, paroled, adjusted to permanent resident), documents and
 * notices, plain words such as "tourist", U.S. nationals, family of a
 * noncitizen or sponsor, trafficking victims without an HHS certification,
 * Hmong/Laotian and American Indian slots, work quarters and waiting
 * periods, and the household as a whole. A grant of asylum stays: it is how
 * SC and NC state the status itself, and it has no end date.
 */
export const NONCITIZEN_STATUS_SLOTS: ReadonlySet<string> = new Set([
  // In every SNAP program
  "member_has_deportation_or_removal_withheld",
  "member_is_amerasian_immigrant",
  "member_is_asylee",
  "member_is_conditional_entrant_under_immigration_and_nationality_act",
  "member_is_cuban_or_haitian_entrant",
  "member_is_derivative_t_visa_family_member_of_victim_under_twenty_one",
  "member_is_derivative_t_visa_spouse_or_child_of_victim_twenty_one_or_older",
  "member_is_hhs_certified_severe_trafficking_victim",
  "member_is_lawful_permanent_resident",
  "member_is_lawfully_residing_in_united_states_under_compact_of_free_association",
  "member_is_paroled_into_united_states_for_at_least_one_year",
  "member_is_qualified_alien",
  "member_is_qualified_alien_subject_to_five_year_wait",
  "member_is_qualified_alien_with_forty_qualifying_quarters",
  "member_is_refugee",
  "member_meets_battered_alien_qualified_alien_category_requirements",
  "person_is_alien",
  // Noncitizen, or an ineligible or undocumented one
  "individual_is_ineligible_non_citizen",
  "ineligible_noncitizen",
  "legal_noncitizen_of_united_states",
  "non_citizen_illegally_present_in_united_states_not_reported_to_uscis",
  "non_citizen_lawfully_present_in_us_but_not_in_qualified_status",
  "not_eligible_for_federal_food_stamp_benefits_based_solely_on_immigration_status_under_prwora_as_amended_by_food_stamp_reauthorization_act_of_2002",
  "participant_is_undocumented_noncitizen",
  "person_is_non_citizen",
  "person_is_non_citizen_found_in_united_states",
  "person_is_noncitizen",
  "undocumented_non_citizen",
  // Eligible or qualified noncitizen
  "non_citizen_is_eligible_non_citizen",
  "qualified_noncitizen_born_on_or_before_august_22_1931_and_lawfully_resided_in_united_states_on_august_22_1996",
  "qualified_noncitizen_has_eligible_military_connection",
  "qualified_noncitizen_is_blind_or_disabled_and_receives_benefits_or_assistance_for_condition",
  "qualified_noncitizen_is_under_eighteen_and_in_qualified_status",
  "qualified_noncitizen_is_under_eighteen_and_lawfully_resides_in_united_states",
  "qualified_noncitizen_under_section_63_405_11",
  // Lawful permanent resident
  "is_lpr_age_eighteen_or_older_with_forty_qualifying_work_quarters",
  "lpr_is_family_sponsored_employment_based_diversity_or_other_lpr",
  "non_citizen_lawfully_admitted_for_permanent_residence",
  "participant_is_nonqualified_noncitizen_lpr_subject_to_and_not_meeting_five_year_residency_requirement",
  "person_is_lawful_permanent_resident",
  "person_is_legal_permanent_resident",
  "person_is_lpr_with_certain_american_indian_born_abroad_i551_category_code",
  "person_is_lpr_with_former_deportation_or_removal_withheld_documentation",
  "person_is_lpr_with_former_iraqi_or_afghan_siv_i551_category_code",
  "person_is_lpr_with_former_trafficking_survivor_i551_category_code",
  "person_is_lpr_with_hmong_or_highland_laotian_tribal_member_verification",
  // Refugee, asylee, withholding of removal
  "granted_asylum_under_ina_208_b",
  "granted_political_asylum",
  "person_granted_asylum_under_ina_208_b",
  "person_has_deportation_or_removal_withheld",
  "person_has_deportation_or_removal_withheld_under_ina",
  "person_has_deportation_withheld_under_ina_243_h_or_241_b_3",
  "person_is_asylee",
  "person_is_granted_asylum_under_ina_208",
  "person_is_refugee",
  // Cuban or Haitian, Amerasian, Iraqi or Afghan special immigrant
  "person_is_cuban_or_haitian_entrant",
  "person_is_iraqi_or_afghan_special_immigrant",
  // Parolee
  "participant_is_nonqualified_noncitizen_parolee_disqualified_for_na",
  "person_is_paroled_under_ina_212_d_5_for_at_least_one_year",
  // Compact of Free Association resident
  "individual_is_cofa_migrant",
  "person_is_cofa_migrant",
  // Battered noncitizen, certified trafficking victim, T visa
  "battered_noncitizen_has_approved_or_pending_qualifying_immigration_petition",
  "person_is_battered_or_subject_to_extreme_cruelty_covered_noncitizen",
  // Temporary, pending or removable
  "person_has_deferred_action_for_childhood_arrivals",
  "applicant_for_adjustment_to_permanent_resident_status",
  "applicant_for_asylum_or_withholding_including_cat_claim",
  "has_deferred_action_or_daca",
  "has_deferred_enforced_departure",
  "has_family_unity_beneficiary_status",
  "has_temporary_protected_status",
  "individual_granted_temporary_protection_status",
  "individual_has_u_visa_including_minor_child_under_age_eighteen",
  "is_applicant_for_cancellation_of_removal_or_suspension_of_deportation",
  "non_citizen_visitor",
  "participant_is_nonqualified_noncitizen_diplomat",
  "participant_is_nonqualified_noncitizen_special_agricultural_worker_admitted_for_temporary_residence",
  "participant_is_nonqualified_noncitizen_student",
  "participant_is_nonqualified_noncitizen_tourist",
  "participant_is_nonqualified_noncitizen_visitor",
  "person_has_outstanding_order_of_deportation",
  "person_has_temporary_protected_status",
  "subject_to_final_removal_order",
]);

/** Slots other than member_is_us_citizen, in any SNAP program, that when true
 *  say the person is or became a U.S. citizen, or (Colorado, whose national
 *  slot doesn't feed the answer) is a noncitizen national. */
export const CITIZEN_OR_NATIONAL_SLOTS: ReadonlySet<string> = new Set([
  "alien_has_become_citizen",
  "certificate_of_citizenship_n_560_or_n_561",
  "certificate_of_citizenship_or_naturalization_issued_by_uscis",
  "certificate_of_naturalization_n_550_or_n_570",
  "has_certificate_of_citizenship_n_560_or_n_561",
  "has_certificate_of_naturalization_n_550_or_n_570",
  "person_is_citizen_child_under_age_18",
  "person_is_citizen_of_united_states",
  "person_is_citizen_or_national_of_united_states",
  "person_is_naturalized_us_citizen",
  "person_is_noncitizen_national",
  "person_is_united_states_citizen",
  "person_is_us_citizen",
  "signed_statement_declares_member_is_us_citizen_under_penalty_of_perjury",
  "sponsored_alien_has_gained_united_states_citizenship",
  "sponsored_non_citizen_has_obtained_citizenship",
]);
