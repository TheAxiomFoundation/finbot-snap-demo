/**
 * No SNAP answer for a household in which somebody can't get SNAP.
 *
 * The pinned rules can turn one such member into $0 for the whole family,
 * though the others may still qualify. So the tools withhold the result
 * (compute's and every looked-up one) when a fact says that a member can't get
 * it, when the rules find a member who fails the citizenship, Social Security
 * number, student or work rule, or when that can't be checked for everybody.
 * A person living alone gets the rules' answer as before.
 */
import type { CatalogOutput, CatalogProgram } from "./catalog";
import { EngineError, readOutput, runCompiled } from "./engine";
import { buildRequest, isMemberCountSlot, queryKey, type BuildOptions, type Facts, type MemberSpec } from "./request-builder";
import { memberFacts, statedAge, type ChatTurn } from "./snap-household";

/** The member rules, as California, Colorado and New York name them, and the
 *  outcome of somebody who can get SNAP. The programs of the other States test
 *  the four in one rule, snap_member_eligible. */
const MEMBER_RULES: Record<string, "holds" | "not_holds"> = {
  snap_member_citizenship_or_alien_status_eligible: "holds",
  snap_member_ssn_requirement_eligible: "holds",
  snap_member_ssn_requirement_ineligible: "not_holds",
  snap_member_student_eligible: "holds",
  snap_member_student_ineligible: "not_holds",
  snap_member_work_requirement_eligible: "holds",
  snap_member_work_requirement_ineligible: "not_holds",
  snap_member_eligible: "holds",
  // A member barred for a violation closes California's higher income limit
  // to the whole household.
  calfresh_mce_member_household_exclusion_applies: "not_holds",
};

/** The member rules of a program that decide who counts in the household. */
export function memberRules(program: CatalogProgram): CatalogOutput[] {
  const gates = new Set(
    program.relations.filter((r) => r.related_entity === program.member_entity).flatMap((r) => r.gate_judgments ?? [])
  );
  return program.outputs.filter((o) => o.entity === program.member_entity && gates.has(o.name) && Object.hasOwn(MEMBER_RULES, o.name));
}

/** Facts that say by themselves that somebody in the household can't get SNAP.
 *  The four rules don't read them; most of Colorado's reach no result at all. */
export const BARRED_MEMBER_FACTS: ReadonlySet<string> = new Set([
  // New York
  "household_member_ineligible_to_participate_in_snap",
  "household_member_disqualified_for_intentional_program_violation",
  "household_member_disqualified_for_failure_to_comply_with_periodic_reporting_requirements",
  "household_member_disqualified_for_failure_to_comply_with_work_requirements",
  "household_has_member_disqualified_under_this_subsection_during_period_of_ineligibility",
  "person_fails_to_comply_with_any_work_requirement_to_which_person_is_subject",
  // New York and California
  "household_head_disqualified_for_work_requirement_noncompliance",
  "household_member_ineligible_due_to_drug_felony_fleeing_or_sentence_noncompliance",
  "household_member_failed_monthly_reporting_requirement",
  "household_member_determined_present_in_violation_of_immigration_and_nationality_act",
  // California
  "failed_to_comply_with_work_registration_or_fset_program_requirement",
  "federal_food_stamp_program_time_limit_has_expired",
  "individual_discontinued_for_failing_to_comply_with_abawd_work_requirement",
  "individual_disqualified_for_not_meeting_food_stamp_work_requirements",
  "individual_voluntarily_quits_job_as_described_in_section_63_408_11",
  "work_registrant_voluntarily_quit_job",
  "member_disqualified_for_intentional_program_violation",
  "member_disqualified_for_work_requirement_noncompliance",
  "member_failed_monthly_reporting_requirement",
  "member_is_fleeing_felon",
  "member_is_probation_or_parole_violator",
  "member_is_institutionalized_in_nonexempt_facility",
  "not_eligible_for_federal_food_stamp_benefits_based_solely_on_immigration_status_under_prwora_as_amended_by_food_stamp_reauthorization_act_of_2002",
  // Colorado
  "household_contains_full_count_disqualified_member",
  "household_contains_prorated_count_disqualified_member",
  "household_has_certain_ineligible_individual",
  "household_includes_member_serving_ipv_or_fraud_conviction_disqualification",
  "household_member_disqualified_for_failure_to_meet_ssn_requirement",
  "ineligible_individual_applies_on_behalf_of_eligible_minors",
  "member_convicted_of_drug_related_felony_where_snap_benefits_used_to_purchase_drugs_at_application",
  "member_disqualified_for_snap_ipv_at_application",
  "nonexempt_household_member_failed_to_register_for_work",
  "only_adult_in_household_is_ineligible_individual",
  "only_adult_living_in_home_not_eligible_for_snap",
  "sponsored_non_citizen_in_household_ineligible_while_verification_missing",
  "certification_or_recertification_personnel_determine_household_member_ineligible_for_snap_because_present_in_violation_of_immigration_laws",
  "determination_person_present_in_violation_of_immigration_laws_made",
  "disqualified_for_ipv_or_fraud",
  "failed_or_refused_ssn",
  "firm_evidence_household_illegally_in_united_states",
  "fleeing_felon",
  "individual_denied_eligibility_under_abawd_time_limit",
  "individual_disqualified_after_receiving_snap_months",
  "individual_disqualified_for_failure_to_comply_with_work_requirements",
  "individual_disqualified_for_failure_to_provide_or_obtain_ssn",
  "individual_disqualified_for_ipv_or_fraud",
  "individual_is_ineligible_for_snap",
  "individual_is_ineligible_non_citizen",
  "individual_is_level_sanction_disqualified_member",
  "individual_is_within_period_of_disqualification",
  "individual_quit_most_recent_job_without_good_cause",
  "individual_reduced_work_hours_without_good_cause",
  "individual_voluntarily_quit_employment",
  "ineligible_noncitizen",
  "level_sanction_disqualified_individual_is_in_snap_household_with_other_eligible_members",
  "local_office_determined_individual_voluntarily_quit_employment",
  "local_office_determined_individual_voluntarily_quit_or_failed_to_accept_suitable_employment_without_good_cause",
  "local_office_determined_individual_voluntarily_quit_or_reduced_work_hours_without_good_cause_while_participating",
  "member_committed_act_of_voluntary_quit",
  "member_refused_to_supply_ssn_at_application_or_failed_to_provide_proof_of_ssn_application",
  "non_citizen_illegally_present_in_united_states_not_reported_to_uscis",
  "person_determined_ineligible_non_citizen_for_snap",
  "person_failed_to_participate_with_ef_program",
  "sanctioned_abawd",
  "undocumented_non_citizen",
  "work_requirement_disqualification_imposed_because_of_ef_nonparticipation",
  "work_requirement_sanctioned",
  "disqualified_or_sanctioned_member_count",
]);

export const MEMBER_CANNOT_GET_SNAP =
  "Axiom can't calculate SNAP yet for a household where one member can't get it. The others may still qualify, so please ask your SNAP office.";

export type MemberRefusal = {
  error: string;
  kind: "member_cannot_get_snap" | "members_missing" | "student_facts_missing";
  program: string;
  ask?: string;
  hint: string;
};

/** How many people the household has, by the largest number stated: a count
 *  that leaves a member out still has that member in the list. Null when
 *  nothing says. */
export function householdSize({ facts, members }: Pick<BuildOptions, "facts" | "members">): number | null {
  const counts = Object.entries(facts ?? {})
    .filter(([name]) => isMemberCountSlot({ name, dtype: "integer" }) || name === "household_size_including_disqualified_members")
    .map(([, value]) => Math.floor(Number(value)));
  const stated = [...counts, members?.length ?? 0].filter((count) => count >= 1);
  return stated.length > 0 ? Math.max(...stated) : null;
}

const COLLEGE = "enrolled_in_college_or_university_degree_program";
const TRADE_SCHOOL = "enrolled_in_business_technical_trade_or_vocational_school_requiring_high_school_diploma";
const HALF_TIME = "enrolled_at_least_half_time";
const MONTHS_USED = "snap_abawd_countable_months_in_three_year_period";

/** Whether the facts put a person in college under any of the inputs' names;
 *  the student rule reads only two of them. */
const inCollege = (facts: Facts) =>
  Object.entries(facts).some(
    ([name, value]) =>
      value === true &&
      (name === TRADE_SCHOOL || (/higher_education|college|university/.test(name) && !/is_not_institution|^other_household_member/.test(name)))
  );
const fullTimeStudent = (facts: Facts) => facts.member_is_full_time_student === true || facts.student_is_full_time_student === true;

/** What a member's facts leave open that would hide a rule the person fails.
 *  An unstated age is 0, which exempts from the student and work rules; "in
 *  college" without "at least half time" passes the student rule; and the work
 *  rule refuses only more than three months, so somebody whose three months
 *  are used up passes it. */
export function readStrictly(facts: Facts): Facts {
  const added: Facts = {};
  const age = statedAge(facts) ?? (facts.member_is_under_age_eighteen === true ? 0 : 18);
  if (facts.member_age === undefined) added.member_age = age;
  if (facts.student_age === undefined) added.student_age = age;
  const halfTime = facts[HALF_TIME] === true || fullTimeStudent(facts);
  if (inCollege(facts) || (halfTime && age >= 18)) {
    if (facts[COLLEGE] === undefined && facts[TRADE_SCHOOL] !== true) added[COLLEGE] = true;
    if (facts[HALF_TIME] === undefined) added[HALF_TIME] = true;
  }
  const months = Math.max(Number(facts[MONTHS_USED] ?? 0), Number(facts.abawd_snap_benefit_months_in_36_month_period ?? 0));
  if (months >= 3) added[MONTHS_USED] = Math.max(months, 4);
  return added;
}

/** Whether every listed member passes the member rules, on the facts as sent
 *  or with what they leave open filled in (readStrictly). Null when the rules
 *  gave no answer for one of them. */
export async function everybodyPasses(options: BuildOptions, size: number | null, strictly = true): Promise<boolean | null> {
  const { program } = options;
  const rules = memberRules(program);
  const known = new Set((program.inputs[program.member_entity ?? ""] ?? []).map((s) => s.name));
  // A household given only by its size shares its facts: one check covers it.
  const listed: MemberSpec[] = options.members?.length ? options.members : Array.from({ length: Math.min(size ?? 1, 20) }, () => ({}));
  const everyone = memberFacts({ facts: options.facts, members: listed });
  const members = listed.map((member, i) => ({
    ...member,
    facts: {
      ...member.facts,
      ...(strictly && Object.fromEntries(Object.entries(readStrictly(everyone[i])).filter(([name]) => known.has(name)))),
    },
  }));
  const built = buildRequest({ ...options, members, extraOutputs: undefined, outputsOverride: [], memberChecks: rules.map((r) => r.name), mode: "fast" });
  try {
    const { results } = await runCompiled(program.slug, built.request);
    let all = rules.length > 0;
    for (const id of members.map((_, i) => built.memberCheckIds[i])) {
      for (const rule of rules) {
        const found = results.find((r) => r.entity_id === id && r.outputs?.[queryKey(rule)] !== undefined)?.outputs[queryKey(rule)];
        const outcome = found && readOutput(found).outcome;
        if (outcome !== "holds" && outcome !== "not_holds") return null;
        if (outcome !== MEMBER_RULES[rule.name]) all = false;
      }
    }
    return all;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return null;
  }
}

/** One yes or no for the whole household, though it holds for one person or for
 *  everybody. Residents of a shelter for battered women may count twice. */
export const COUNTED_TWICE = "household_contains_individual_participating_in_more_than_one_household_or_project_area";
export const IN_SHELTER = "resident_of_battered_women_and_children_shelter_and_prior_abusive_household_member";
export const COUNTED_ELSEWHERE =
  "Somebody in your household seems to count in another SNAP case too, so please tell me which it is. " +
  "If someone already gets SNAP this month in another household, I can leave out that person and their income. If that's true for everyone, you can't get SNAP a second time for this month. " +
  "If you moved within the State and your case moved with you, I count everyone. " +
  "I also count everyone if you're staying in a shelter for battered women and children and your old household with the person who abused you still counts you.";
export const NOBODY_LEFT =
  "If everyone in your household already gets SNAP this month in another household, you can't get it a second time for this month. If not, how many people should I calculate it for?";

/** The question which SNAP case it is, when the call says that somebody counts
 *  in another one or that the user isn't sure. After it, or with a no, a call
 *  with everybody left out has no answer either: the rules would count one
 *  person. */
export function countedElsewhere(options: BuildOptions, chat?: readonly ChatTurn[]): MemberRefusal | null {
  const { program, facts = {}, members } = options;
  const size = householdSize(options);
  if (program.program_id !== "snap" || size === 1 || facts[IN_SHELTER] === true) return null;
  const refusal = (error: string, hint: string): MemberRefusal =>
    ({ error, kind: "member_cannot_get_snap", program: program.slug, hint: `Reply with the sentences in \`error\`, word for word, and give no amount. ${hint}` });
  const asked = chat?.findLast((turn) => turn.role === "assistant")?.text.includes(COUNTED_ELSEWHERE);
  if (size === null && (asked || (facts[COUNTED_TWICE] === false && (members?.length === 0 || facts.household_size === 0)))) {
    return refusal(NOBODY_LEFT, "Call again only with household_size and one members[] entry for every person to count.");
  }
  if (facts[COUNTED_TWICE] !== true && !/^\s*(not sure|unsure|unknown)\s*$/i.test(String(facts[COUNTED_TWICE]))) return null;
  return refusal(
    COUNTED_ELSEWHERE,
    "Add nothing about a shelter or abuse. If everybody counts elsewhere, don't call again: say they can't get SNAP a second time for this month. " +
      "Otherwise call again after the user's next message, as the sentences say: without the person who counts elsewhere and their income, " +
      `or with everybody after a move, and ${COUNTED_TWICE} false; in the shelter with everybody, and both that and ${IN_SHELTER} true.`
  );
}

/** Why a SNAP result may not be given for this household, or null. */
export async function memberRefusal(options: BuildOptions): Promise<MemberRefusal | null> {
  const { program, facts, members } = options;
  if (program.program_id !== "snap") return null;
  const size = householdSize(options);
  const everyone = memberFacts({ facts, members });
  if (size === 1) {
    const student = everyone[0];
    if (!inCollege(student) || typeof student[HALF_TIME] === "boolean") return null;
    const ask = "Is the student enrolled at least half time?";
    return {
      error: `Axiom needs one more answer before it calculates SNAP. ${ask}`,
      kind: "student_facts_missing",
      program: program.slug,
      ask,
      hint: `Nothing was calculated. If the user already said it, send ${HALF_TIME} true or false on that member, with ${COLLEGE} or ${TRADE_SCHOOL}, and call again. Otherwise ask and wait; give no amount or eligibility opinion meanwhile.`,
    };
  }
  if (members?.length && size !== null && size > members.length) {
    const ask = "Who lives in the household, and is there anybody in it who can't get SNAP?";
    return {
      error: `Axiom needs to know about everybody in the household before it calculates SNAP. ${ask}`,
      kind: "members_missing",
      program: program.slug,
      ask,
      hint: `Nothing was calculated: the household has ${size} people, but members[] lists ${members.length}. Call again with one entry for every person, also one who can't get SNAP, each with what the user said about that person. Ask the user only if you can't tell who the others are.`,
    };
  }
  const barred = everyone.some((own) =>
    Object.entries(own).some(([name, value]) => BARRED_MEMBER_FACTS.has(name) && (value === true || (typeof value === "number" && value > 0)))
  );
  if (!barred && (await everybodyPasses(options, size)) === true) return null;
  if (size === null) {
    const ask = "How many people live in your household?";
    return {
      error: `Axiom needs one more answer before it calculates SNAP. ${ask}`,
      kind: "members_missing",
      program: program.slug,
      ask,
      hint: "Nothing was calculated. If the user already said it, call again with household_size: 1 if they live alone, otherwise with one members[] entry for every person. Otherwise ask and wait; give no amount or eligibility opinion meanwhile.",
    };
  }
  return {
    error: MEMBER_CANNOT_GET_SNAP,
    kind: "member_cannot_get_snap",
    program: program.slug,
    hint:
      "Reply with the sentences in `error`, word for word. Give no amount, not for part of the household either, and don't say who can or can't get it. Don't call again without that member or without the fact.",
  };
}
