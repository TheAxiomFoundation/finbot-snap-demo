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
 * Picked by reading slot names, not by pattern. Left out on purpose,
 * because each can be true of a U.S. citizen or national: U.S. nationals,
 * family of a noncitizen or sponsor, trafficking victims without an HHS
 * certification, Hmong/Laotian and American Indian slots, citizens of a
 * compact country, past statuses, work quarters and waiting periods,
 * paperwork other than a permanent resident card, stamp or notice, and
 * anything about the household as a whole.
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
  "member_received_derivative_t_visa",
  "person_is_alien",
  // Noncitizen, or an ineligible or undocumented one
  "individual_is_ineligible_non_citizen",
  "ineligible_noncitizen",
  "legal_noncitizen_of_united_states",
  "non_citizen_illegally_present_in_united_states_not_reported_to_uscis",
  "non_citizen_lawfully_present_in_us_but_not_in_qualified_status",
  "not_eligible_for_federal_food_stamp_benefits_based_solely_on_immigration_status_under_prwora_as_amended_by_food_stamp_reauthorization_act_of_2002",
  "participant_is_undocumented_noncitizen",
  "person_determined_ineligible_non_citizen_for_snap",
  "person_is_non_citizen",
  "person_is_non_citizen_found_in_united_states",
  "person_is_noncitizen",
  "undocumented_non_citizen",
  // Eligible or qualified noncitizen
  "individual_adjusted_to_qualified_non_citizen_status",
  "non_citizen_is_eligible_non_citizen",
  "qualified_noncitizen_born_on_or_before_august_22_1931_and_lawfully_resided_in_united_states_on_august_22_1996",
  "qualified_noncitizen_has_eligible_military_connection",
  "qualified_noncitizen_is_blind_or_disabled_and_receives_benefits_or_assistance_for_condition",
  "qualified_noncitizen_is_under_eighteen_and_in_qualified_status",
  "qualified_noncitizen_is_under_eighteen_and_lawfully_resides_in_united_states",
  "qualified_noncitizen_under_section_63_405_11",
  // Lawful permanent resident
  "adjusted_status_to_lpr",
  "has_unexpired_permanent_resident_card_i_551",
  "person_has_unexpired_i_551_stamp_in_foreign_passport",
  "received_uscis_permanent_resident_card",
  "held_listed_status_and_since_obtained_lpr_status",
  "is_lpr_age_eighteen_or_older_with_forty_qualifying_work_quarters",
  "lpr_is_family_sponsored_employment_based_diversity_or_other_lpr",
  "non_citizen_lawfully_admitted_for_permanent_residence",
  "participant_is_nonqualified_noncitizen_lpr_subject_to_and_not_meeting_five_year_residency_requirement",
  "person_adjusted_status_to_lpr",
  "person_adjusted_to_lpr_after_status_without_additional_condition",
  "person_has_i_551_permanent_resident_card",
  "person_has_i_797_notice_showing_lpr_status",
  "person_is_lawful_permanent_resident",
  "person_is_legal_permanent_resident",
  "person_is_lpr_with_certain_american_indian_born_abroad_i551_category_code",
  "person_is_lpr_with_former_deportation_or_removal_withheld_documentation",
  "person_is_lpr_with_former_iraqi_or_afghan_siv_i551_category_code",
  "person_is_lpr_with_former_trafficking_survivor_i551_category_code",
  "person_is_lpr_with_hmong_or_highland_laotian_tribal_member_verification",
  "person_status_adjusted_to_lpr",
  // Refugee, asylee, withholding of removal
  "deportation_or_removal_withheld_under_ina",
  "granted_asylum_under_ina_208_b",
  "granted_political_asylum",
  "person_deportation_or_removal_withheld_under_ina",
  "person_granted_asylum_under_ina_208_b",
  "person_has_deportation_or_removal_withheld",
  "person_has_deportation_or_removal_withheld_under_ina",
  "person_has_deportation_withheld_under_ina_243_h_or_241_b_3",
  "person_is_asylee",
  "person_is_granted_asylum_under_ina_208",
  "person_is_refugee",
  "person_was_granted_withholding_of_deportation_or_removal",
  // Cuban or Haitian, Amerasian, Iraqi or Afghan special immigrant
  "person_is_cuban_or_haitian_entrant",
  "person_is_iraqi_or_afghan_special_immigrant",
  // Conditional entrant, parolee
  "afghan_granted_parole_under_afghanistan_supplemental_appropriations_act_2022",
  "granted_conditional_entry_under_ina_203_a_7_as_in_effect_before_april_1980",
  "granted_conditional_entry_under_ina_203_a_7_before_cutoff",
  "granted_ukrainian_parole_under_additional_ukraine_supplemental_appropriations_act_section_401",
  "paroled_into_us_under_ina_212_d_5_for_at_least_one_year",
  "paroled_under_ina_212_d_5_for_at_least_one_year",
  "participant_is_nonqualified_noncitizen_parolee_disqualified_for_na",
  "person_granted_conditional_entry_before_applicable_1980_date",
  "person_granted_parole_under_additional_ukraine_supplemental_appropriations_act",
  "person_granted_parole_under_afghanistan_supplemental_appropriations_act",
  "person_is_paroled_under_ina_212_d_5_for_at_least_one_year",
  "person_paroled_into_united_states_for_at_least_one_year",
  "person_paroled_under_ina_212_d_5_for_at_least_one_year",
  // Compact of Free Association resident
  "compact_of_free_association_admittee_from_palau_micronesia_or_marshall_islands",
  "individual_is_cofa_migrant",
  "person_is_cofa_migrant",
  // Battered noncitizen, certified trafficking victim, T visa
  "battered_noncitizen_has_approved_or_pending_qualifying_immigration_petition",
  "derivative_t_visa_relative_of_trafficking_victim_under_age_twenty_one",
  "derivative_t_visa_spouse_or_child_of_trafficking_victim_age_twenty_one_or_older",
  "person_is_battered_or_subject_to_extreme_cruelty_covered_noncitizen",
  "trafficked_minor_has_interim_assistance_letter",
  "trafficking_victim_certification_or_eligibility_letter_present",
  "trafficking_victim_certified_by_hhs",
  // Temporary, pending or removable
  "diplomat",
  "person_has_deferred_action_for_childhood_arrivals",
  "tourist",
  "applicant_for_adjustment_to_permanent_resident_status",
  "applicant_for_asylum_or_withholding_including_cat_claim",
  "has_deferred_action_or_daca",
  "has_deferred_enforced_departure",
  "has_family_unity_beneficiary_status",
  "has_temporary_protected_status",
  "individual_granted_temporary_protection_status",
  "individual_has_u_visa_including_minor_child_under_age_eighteen",
  "is_applicant_for_cancellation_of_removal_or_suspension_of_deportation",
  "is_special_agricultural_worker",
  "is_under_order_of_supervision",
  "non_citizen_visitor",
  "participant_is_nonqualified_noncitizen_diplomat",
  "participant_is_nonqualified_noncitizen_special_agricultural_worker_admitted_for_temporary_residence",
  "participant_is_nonqualified_noncitizen_student",
  "participant_is_nonqualified_noncitizen_tourist",
  "participant_is_nonqualified_noncitizen_visitor",
  "person_admitted_for_specific_purpose_other_than_permanent_residence",
  "person_entered_us_temporarily_without_intent_to_abandon_foreign_residence",
  "person_has_outstanding_order_of_deportation",
  "person_has_short_term_visa",
  "person_has_temporary_protected_status",
  "person_temporarily_admitted_to_united_states",
  "student_entered_us_temporarily_with_no_intention_of_abandoning_foreign_residence",
  "subject_to_final_removal_order",
]);

/** Slots other than member_is_us_citizen that, when true, say the person is
 *  a U.S. citizen or became one. Listed where the default is true. */
export const OWN_CITIZENSHIP_SLOTS: ReadonlySet<string> = new Set([
  "person_is_united_states_citizen",
  "sponsored_alien_has_gained_united_states_citizenship",
  "sponsored_non_citizen_has_obtained_citizenship",
]);
