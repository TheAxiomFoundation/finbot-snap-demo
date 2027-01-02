import { describe, expect, it } from "vitest";

import { answers, engineAvailable, numericOutput, SNAP_TEST_PERIOD } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { describeProgramPayload } from "./describe";
import { computeProgram, type Facts, type ShapedResult } from "./request-builder";
import { ENERGY_AID } from "./snap-added-facts";
import { CITY_QUESTION, SNAP_QUESTION, STATE_QUESTION } from "./snap-household";
import { hasUnlistedFact, MEMBER_FACTS, statedFacts, stoppedBy, unusedInputs } from "./snap-member-facts";
import expected from "./snap-member-facts.expected.json";
import households from "./snap-members.alone.json";
import { homeKey, MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { WITHOUT_AGES } from "./snap-questions";
import { createTools, tools } from "./tools";

// The pinned rules, with exactly the fact a visitor would state on a member
// and nothing else: the defaults beside it must not cancel it.
const STATED: Record<string, Facts> = {
  "a refugee without a green card": { member_is_refugee: true, member_is_us_citizen: false },
  "not a citizen": { member_is_us_citizen: false },
  "won't give a Social Security number": { member_refused_or_failed_to_provide_or_apply_for_ssn: true },
  "in college": { enrolled_in_college_or_university_degree_program: true },
  "in a trade school": { enrolled_in_business_technical_trade_or_vocational_school_requiring_high_school_diploma: true },
  "used up three months without work": { snap_abawd_countable_months_in_three_year_period: 3 },
  "quit a job without a good reason": { member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause: true },
};
const EARNED = { "us-ca-snap": "snap_gross_monthly_earned_income", "us-co-snap": "snap_countable_earned_income", "us-ny-snap": "snap_gross_monthly_earned_income" } as const;
const slugs = Object.keys(EARNED) as Array<keyof typeof EARNED>;
/** Colorado's rules take longest, so what goes through a whole list has three parts there. */
const parts = slugs.flatMap((slug) => (slug === "us-co-snap" ? [1, 2, 3] : [1]).map((part, _, all) => [slug, part, all.length] as const));
const inPart = <T>(list: T[], part: number, of: number) => list.filter((_, i) => i % of === part - 1);
const context = { toolCallId: "snap-members-engine-test", messages: [] };

const call = (program: keyof typeof EARNED, members: Facts[]) => {
  const given = answers(program);
  return {
    program, period: SNAP_TEST_PERIOD,
    facts: { ...given.facts, household_size: members.length, [EARNED[program]]: 1000 },
    members: members.map((facts) => ({ facts })),
  };
};
const compute = async (...args: Parameters<typeof call>) =>
  (await tools.compute.execute!(call(...args), context)) as ShapedResult & { kind?: string };
/** The calculation without the tools' checks. */
const plain = (...args: Parameters<typeof call>) => {
  const { program, period, facts, members } = call(...args);
  return computeProgram({ program: getProgram(program)!, period, facts, members });
};

describe.skipIf(!engineAvailable())("a member who can't get SNAP, on the real engine", () => {
  const SAYS: Record<string, string> = {
    member: "Axiom can't calculate SNAP yet for a household where one member may not qualify. The others may still qualify, so please ask your SNAP office.",
    cannot_tell: "I can't tell from these answers whether you qualify for SNAP right now. Your local SNAP office can check your eligibility and any exceptions that apply.",
    missing_report: "A missing report can affect your SNAP benefits. Please ask your local SNAP office whether you can still submit it or have your benefits continued.",
  };

  it.each(slugs)("%s: no answer for a family with one, whichever rule it is", async (slug) => {
    for (const [who, facts] of Object.entries(STATED)) {
      const result = await compute(slug, [{ member_age: 40 }, facts, { member_age: 8 }]);
      expect(result.kind, who).toBe("member_cannot_get_snap");
      expect(result, who).not.toHaveProperty("outputs");
    }
  }, 60_000);

  it.each(slugs)("%s: the same amount as before for a family in which everybody can", async (slug) => {
    for (const members of [
      [{ member_age: 40 }, { member_age: 8 }, { member_age: 5 }],
      [{}, {}],
      [{ member_age: 40 }, { member_age: 20, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: false }],
      [{ member_age: 40 }, { member_age: 16, member_is_full_time_student: true }],
    ] as Facts[][]) {
      const before = numericOutput(await plain(slug, members), "snap_benefit");
      expect(before).toBeGreaterThan(0);
      expect(numericOutput(await compute(slug, members), "snap_benefit"), JSON.stringify(members)).toBe(before);
    }
  }, 60_000);

  it.each(slugs)("%s: no answer for a family in which somebody counts in another SNAP household too, in a shelter either, but the rules' own for one person", async (slug) => {
    const TWICE = "household_contains_individual_participating_in_more_than_one_household_or_project_area";
    const SHELTER = "resident_of_battered_women_and_children_shelter_and_prior_abusive_household_member";
    const family: Facts[] = [{ member_age: 40 }, { member_age: 42 }, { member_age: 16 }];
    const both = async (facts: Facts, members?: Facts[]) => {
      const args = { program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: members?.length ?? 3, ...facts }, members: members?.map((own) => ({ facts: own })) };
      const live = await computeProgram({ ...args, program: getProgram(slug)! });
      return { live, results: [await tools.compute.execute!(args, context), await tools.lookup_value.execute!({ ...args, output: "snap_benefit" }, context)] as unknown as [ShapedResult & { kind?: string }, Record<string, unknown>] };
    };
    for (const [members, facts] of [[family, {}], [undefined, {}], [family, { [SHELTER]: true }]] as Array<[Facts[] | undefined, Facts]>) {
      for (const result of (await both({ [TWICE]: true, ...facts }, members)).results) {
        expect(result).toMatchObject({ kind: "member_cannot_get_snap", error: MEMBER_CANNOT_GET_SNAP });
        expect(result).not.toHaveProperty("outputs");
        expect(result).not.toHaveProperty("value");
      }
    }
    for (const [facts, members] of [[{ [TWICE]: true, [SHELTER]: true }, [{ member_age: 40 }]], [{ [TWICE]: false }, family]] as Array<[Facts, Facts[]]>) {
      const { live, results: [computed, looked] } = await both(facts, members);
      const amount = numericOutput(live, "snap_benefit");
      expect(amount).toBeGreaterThan(0);
      expect([numericOutput(computed, "snap_benefit"), looked.value], JSON.stringify(facts)).toEqual([amount, amount]);
    }
    // The shelter speaks for this fact alone, not for another one on the list.
    const listed = {
      "us-ca-snap": "member_disqualified_for_intentional_program_violation",
      "us-co-snap": "individual_is_ineligible_for_snap",
      "us-ny-snap": "household_member_ineligible_to_participate_in_snap",
    }[slug];
    expect(MEMBER_FACTS.programs[slug].stops.map(({ fact }) => fact)).toContain(listed);
    for (const result of (await both({ [TWICE]: true, [SHELTER]: true, [listed]: true }, [{ member_age: 40 }])).results) expect(result).toHaveProperty("kind", "member_cannot_get_snap");
    const [alone, looked] = (await both({ [TWICE]: true }, [{ member_age: 40 }])).results;
    if (slug === "us-co-snap") expect([alone.kind, looked.kind]).toEqual(["snap_not_determined", "snap_not_determined"]);
    else expect([numericOutput(alone, "snap_benefit"), looked.value]).toEqual([0, 0]);
  }, 60_000);

  it.each(slugs)("%s: no answer where somebody has no number and only lacks the papers, unless a fact of that person beside it excuses it", async (slug) => {
    const NUMBER = "member_refused_or_failed_to_provide_or_apply_for_ssn";
    const PAPERS = { [NUMBER]: true, member_unable_to_obtain_documents_required_for_ssn_application_with_caseworker_assistance_needed: true };
    const HELP = { "us-co-snap": ["household_not_at_fault_for_not_providing_proof_of_application_with_ssa", "member_unable_to_obtain_documents_required_by_ssa_for_ssn_application"], "us-ca-snap": [], "us-ny-snap": [] }[slug];
    const excused: Facts[] = [
      { member_later_provided_ssn_ending_disqualification: true },
      { member_has_documentary_or_collateral_evidence_of_ssn_application_or_every_effort: true },
      { state_agency_fault_in_ssn_application_processing: true },
      { member_ssn_application_filed_pending_state_agency_notification: true },
      ...(slug === "us-co-snap" ? [{ member_later_provided_ssn_or_verification_of_ssn_application_to_local_office: true }, { member_refuses_to_provide_ssn_based_on_sincere_religious_objection: true }] : []),
    ];
    const NEWBORN = { member_is_newborn_child: true, household_unable_to_provide_proof_of_ssn_application_for_newborn: true };
    for (const facts of [PAPERS, ...HELP.map((name) => ({ ...PAPERS, [name]: true })), ...(slug === "us-co-snap" ? [{ ...PAPERS, ...NEWBORN }, { ...PAPERS, household_unable_to_provide_proof_of_ssn_application_for_newborn: true }] : [])]) {
      const about = JSON.stringify(facts);
      expect(await compute(slug, [{ member_age: 40 }, { member_age: 36, ...facts }]), about).toMatchObject({ kind: "member_cannot_get_snap", error: MEMBER_CANNOT_GET_SNAP });
      const alone = await compute(slug, [{ member_age: 36, ...facts }]);
      expect(alone, about).toMatchObject({ kind: "member_cannot_get_snap", error: SAYS.cannot_tell });
      expect(alone, about).not.toHaveProperty("outputs");
    }
    for (const facts of excused) {
      for (const members of [[{ member_age: 40 }, { member_age: 36, ...PAPERS, ...facts }], [{ member_age: 36, ...PAPERS, ...facts }]] as Facts[][]) {
        const amount = numericOutput(await plain(slug, members), "snap_benefit");
        expect(amount).toBeGreaterThan(0);
        expect(numericOutput(await compute(slug, members), "snap_benefit"), JSON.stringify(members)).toBe(amount);
      }
    }
    if (slug === "us-co-snap") {
      const family = [{ member_age: 40 }, { member_age: 0, ...PAPERS, ...NEWBORN }];
      expect(numericOutput(await compute(slug, family), "snap_benefit")).toBe(numericOutput(await plain(slug, family), "snap_benefit"));
    }
    // One person's excuse isn't another's.
    expect(await compute(slug, [{ member_age: 40, ...excused[1] }, { member_age: 36, ...PAPERS }])).toHaveProperty("kind", "member_cannot_get_snap");
  }, 60_000);

  /** Somebody who lives alone, with one more fact. */
  const single = (slug: string, fact: Facts, more: Facts = {}) => {
    const [name] = Object.keys(fact);
    const own = name !== undefined && getProgram(slug)!.inputs.Person.some((slot) => slot.name === name);
    return {
      program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...more, ...(!own && fact) },
      members: [{ facts: { member_age: 36, member_is_us_citizen: true, ...(own && fact) } }],
    };
  };
  const refusal = (slug: string, says: string) => ({ error: SAYS[says], kind: "member_cannot_get_snap", program: slug });
  const benefitOf = (result: unknown) => numericOutput(result as ShapedResult, "snap_benefit");

  const withOther = (call: ReturnType<typeof single>) => ({ ...call, facts: { ...call.facts, household_size: 2 }, members: [{ facts: { member_age: 40, member_is_us_citizen: true } }, ...call.members] });

  // The answers stand in a file of their own and aren't worked out from the lists: a fact that is new or gone, or has another answer, fails here.
  it.each(parts)("%s: every fact that stops an amount has the answer that is written down, for a person living alone and for one of two, part %i of %i", async (slug, part, of) => {
    const program = getProgram(slug)!;
    const slots = Object.values(program.inputs).flat();
    const { stops, adverse } = MEMBER_FACTS.programs[slug];
    const written: Record<string, string[]> = expected[slug];
    expect(Object.values(written).flat().sort()).toEqual([...stops.map(({ fact, value = true }) => (value ? fact : `${fact}: no`)), ...adverse].sort());
    // What somebody alone gets and what one of two does: an amount, the rules' $0, or a sentence.
    const ANSWERS: Record<string, [number | string, number | string]> = {
      amount: [298, 546], amount_for_one_alone: [298, "member"], amount_only_for_one_alone: [298, "cannot_tell"], nothing_for_one_alone: [0, "member"], missing_report: ["missing_report", "member"], member: ["cannot_tell", "member"], cannot_tell: ["cannot_tell", "cannot_tell"],
    };
    for (const [outcome, facts] of Object.entries(written)) {
      for (const entry of inPart(facts, part, of)) {
        const [fact, no] = entry.split(": ");
        const call = single(slug, { [fact]: slots.find(({ name }) => name === fact)!.dtype !== "bool" ? 1 : no !== "no" });
        for (const [i, args] of [call, withOther(call)].entries()) {
          const result = (await tools.compute.execute!(args, context)) as ShapedResult & { kind?: string };
          const answer = ANSWERS[outcome][i];
          if (typeof answer === "string") {
            expect(result, entry).toMatchObject(refusal(slug, answer));
            expect(result, entry).not.toHaveProperty("outputs");
          } else if (result.kind === "snap_not_determined") expect([answer, slug], entry).toEqual([0, "us-co-snap"]);
          else expect(benefitOf(result), entry).toBe(answer);
        }
      }
    }
    // A missing report has a sentence of its own only while nothing else stops the amount.
    const [report] = written.missing_report ?? [];
    expect(report === undefined).toBe(slug === "us-co-snap");
    if (report) expect(await tools.compute.execute!(single(slug, { [report]: true, [adverse[0]]: true }), context)).toMatchObject(refusal(slug, "cannot_tell"));
  }, 60_000);

  it.each(slugs)("%s: the other answer to such a fact leaves the rules' amount, unless the lists have it too", async (slug) => {
    const program = getProgram(slug)!;
    const slots = Object.values(program.inputs).flat();
    let tried = 0;
    for (const { fact, value = true, harmless } of MEMBER_FACTS.programs[slug].stops) {
      const other = single(slug, { [fact]: slots.find(({ name }) => name === fact)!.dtype === "bool" ? !value : 0 });
      const said = { ...other.facts, ...other.members[0].facts };
      // The good answers that the list names leave it for one of two people too.
      if (harmless !== undefined) for (const [call, amount] of [[other, 298], [withOther(other), 546]] as const) expect(benefitOf(await tools.compute.execute!(call, context)), fact).toBe(amount);
      if (stoppedBy(program, said, true).length > 0 || statedFacts(other).some((stated) => hasUnlistedFact(program, stated, 1))) continue;
      tried += 1;
      expect(benefitOf(await tools.compute.execute!(other, context)), fact).toBe(benefitOf(await computeProgram({ ...other, program })));
    }
    expect(tried).toBeGreaterThan(MEMBER_FACTS.programs[slug].stops.length / 2);
  }, 60_000);

  it("Colorado: a quit, a cut in hours or a refused job for which the office found good cause leaves the amount, for the same person only", async () => {
    const slug = "us-co-snap";
    const CAUSE = { local_office_determined_good_cause: true };
    const QUITS = ["individual_voluntarily_quit_employment", "local_office_determined_individual_voluntarily_quit_employment", "member_committed_act_of_voluntary_quit", "individual_quit_job", "work_effort_reduced", "individual_appears_to_have_failed_to_accept_offer_of_suitable_employment"];
    const call = (own: Facts, second?: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: second ? 2 : 1 }, members: [own, ...(second ? [second] : [])].map((facts) => ({ facts: { member_age: 32, member_is_us_citizen: true, ...facts } })) });
    for (const quit of QUITS) {
      expect(benefitOf(await tools.compute.execute!(call({ [quit]: true, ...CAUSE }), context)), quit).toBe(298);
      expect(benefitOf(await tools.compute.execute!(call({ [quit]: true, ...CAUSE }, {}), context)), quit).toBe(546);
      expect(await tools.compute.execute!(call({ [quit]: true, local_office_determined_good_cause: false }), context), quit).toMatchObject(refusal(slug, "cannot_tell"));
      expect(await tools.compute.execute!(call({ [quit]: true }, CAUSE), context), quit).toHaveProperty("kind", "member_cannot_get_snap");
    }
    // The other work rules have it too: 7 CFR 273.7(i)(1).
    for (const fact of ["member_accepted_offer_of_suitable_employment", "member_reported_to_employer_if_referred_by_local_office_and_potential_employment_was_suitable", "member_provided_eligibility_technician_sufficient_employment_status_or_availability_information", "member_registered_for_work_at_initial_application_or_recognition_by_required_signature", "member_registered_for_work_at_recognition_by_required_signature"]) {
      expect([benefitOf(await tools.compute.execute!(call({ [fact]: false, ...CAUSE }), context)), benefitOf(await tools.compute.execute!(call({ [fact]: false, ...CAUSE }, {}), context))], fact).toEqual([298, 546]);
      expect(await tools.compute.execute!(call({ [fact]: false }), context), fact).toMatchObject(refusal(slug, "cannot_tell"));
    }
    // Not where it's said that there was none, or that somebody is barred for it.
    for (const fact of ["individual_quit_most_recent_job_without_good_cause", "work_requirement_sanctioned"]) expect(await tools.compute.execute!(call({ [fact]: true, ...CAUSE }), context), fact).toMatchObject(refusal(slug, "cannot_tell"));
  }, 60_000);

  it.each(slugs)("%s: a sanction or a quit leaves the amount for somebody of 67, somebody unfit for work or a carer, alone or as one of two, and one of a child leaves the household's", async (slug) => {
    const isPerson = (fact: string) => getProgram(slug)!.inputs.Person.some(({ name }) => name === fact);
    const call = (fact: Facts, own: Facts, size: number) => {
      const [name] = Object.keys(fact);
      return { program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: size, ...(!isPerson(name) && fact) }, members: ([{ ...own, ...(isPerson(name) && fact) }, { member_age: 40 }] as Facts[]).slice(0, size).map((facts) => ({ facts: { member_is_us_citizen: true, ...facts } })) };
    };
    const FACTS: Record<string, Facts[]> = {
      "us-ca-snap": [{ work_registrant_voluntarily_quit_job: true }, { member_disqualified_for_work_requirement_noncompliance: true }, { individual_fulfilling_food_stamp_work_registration_requirement: false }, { individual_discontinued_for_failing_to_comply_with_abawd_work_requirement: true }],
      "us-co-snap": [{ individual_voluntarily_quit_employment: true }, { work_requirement_sanctioned: true }, { member_accepted_offer_of_suitable_employment: false }, { individual_denied_eligibility_under_abawd_time_limit: true }],
      "us-ny-snap": [{ person_fails_to_comply_with_any_work_requirement_to_which_person_is_subject: true }],
    };
    const OLDER = { member_age: 67, snap_member_is_elderly_or_disabled: true };
    const outside: Facts[] = [OLDER, { member_age: 40, member_medically_certified_physically_or_mentally_unfit_for_employment: true }, { member_age: 40, member_responsible_for_dependent_child_under_six_or_incapacitated_person: true }];
    for (const fact of FACTS[slug]) {
      for (const own of outside) for (const size of [1, 2]) expect([JSON.stringify([fact, own]), benefitOf(await tools.compute.execute!(call(fact, own, size), context))]).toEqual([JSON.stringify([fact, own]), size === 1 ? 298 : 546]);
      if (isPerson(Object.keys(fact)[0])) expect(benefitOf(await tools.compute.execute!(call(fact, { member_age: 12 }, 2), context)), JSON.stringify(fact)).toBe(546);
      for (const size of [1, 2]) expect(await tools.compute.execute!(call(fact, { member_age: 40 }, size), context), JSON.stringify(fact)).toHaveProperty("kind", "member_cannot_get_snap");
    }
    // Said of the household it may be about the other one.
    const [head] = ["us-co-snap"].includes(slug) ? [] : ["household_head_disqualified_for_work_requirement_noncompliance"];
    if (head) expect(await tools.compute.execute!(call({ [head]: true }, OLDER, 2), context)).toHaveProperty("kind", "member_cannot_get_snap");
  }, 60_000);

  it("Colorado: the procedure, and an exemption that lasts until the next certification, leave the amount", async () => {
    for (const fact of ["certification_period_expired", "household_failed_to_timely_apply_for_recertification", "household_voluntarily_withdrew_application_or_terminated_participation", "household_failed_to_appear_for_first_interview", "pa_recertification_delinquent", "member_required_to_provide_ssn", "abawd_lost_exemption_status_during_certification_period", "individual_loses_work_requirement_exemption_status_during_certification_period"]) {
      const call = single("us-co-snap", { [fact]: true });
      expect([fact, benefitOf(await tools.compute.execute!(call, context)), benefitOf(await tools.compute.execute!(withOther(call), context))]).toEqual([fact, 298, 546]);
    }
  }, 60_000);

  it("California: beside a fact that stops an amount the rules' $0 stands, and no allotment above it", async () => {
    const slug = "us-ca-snap";
    const [BARRED, ALLOTMENT] = ["member_disqualified_for_intentional_program_violation", "snap_monthly_allotment"];
    const person = (own: Facts) => single(slug, own, { snap_total_monthly_unearned_income: 1209, household_shelter_costs_incurred: 800, snap_countable_financial_resources: 9000, household_was_issued_pub_275: false });
    const look = async (output: string, own: Facts) => (await tools.lookup_value.execute!({ ...person(own), output }, context)) as { value?: unknown; error?: string; kind?: string };
    expect([(await look("snap_benefit", {})).value, (await look(ALLOTMENT, {})).value]).toEqual([0, 88]);
    expect([(await look("snap_benefit", { [BARRED]: true })).value, (await look("snap_eligible", { [BARRED]: true })).value, (await look("snap_net_income", { [BARRED]: true })).value]).toEqual([0, "not_holds", 700]);
    for (const output of [ALLOTMENT, "snap_allotment_before_minimum", "snap_regular_month_allotment", "snap_calculated_monthly_allotment_before_minimums"]) {
      const looked = await look(output, { [BARRED]: true });
      expect([looked.value ?? 0, looked.kind], output).toEqual([0, undefined]);
    }
    expect((await look(ALLOTMENT, { [BARRED]: true })).error).toContain("The SNAP benefit is $0 here.");
    const both = (await tools.compute.execute!({ ...person({ [BARRED]: true }), extra_outputs: [ALLOTMENT, "snap_net_income"] }, context)) as unknown as ShapedResult & { extra_outputs_errors: Array<{ name: string }> };
    expect([benefitOf(both), both.outputs.map(({ name }) => name), both.extra_outputs_errors.map(({ name }) => name)]).toEqual([0, expect.not.arrayContaining([ALLOTMENT]), [ALLOTMENT]]);
    // The table by household size stays.
    expect((await look("snap_maximum_allotment", { [BARRED]: true })).value).toBe(298);
  }, 60_000);

  /** What is shown, without the time that a call took and the facts and warnings that name the input. */
  const shown = (results: unknown[]) => results.map((result) => { const { kind, error, value } = result as Record<string, unknown>; return [kind, error, value, error ? null : (result as ShapedResult).outputs?.map((output) => output.value)]; });
  const everywhere = async (call: ReturnType<typeof single>) =>
    Promise.all([call, withOther(call)].flatMap((one) => [tools.compute.execute!(one, context), tools.lookup_value.execute!({ ...one, output: "snap_benefit" }, context)]));
  const unlistedIn = (slug: string, dtype: string) => {
    const { stops, adverse, harmless, harmless_numbers = [], use_instead = {} } = MEMBER_FACTS.programs[slug];
    const listed = [...[...stops, ...harmless, ...harmless_numbers].map(({ fact }) => fact), ...adverse, ...Object.keys(use_instead)];
    const slots = Object.values(getProgram(slug)!.inputs).flat();
    return [...unusedInputs(getProgram(slug)!).keys()].find((name) => !listed.includes(name) && slots.find((slot) => slot.name === name)!.dtype === dtype)!;
  };

  it.each(slugs)("%s: beside a fact that the calculation doesn't use: neither amount nor $0, or no amount, or both as calculated", async (slug) => {
    const { stops, adverse, harmless, harmless_numbers } = MEMBER_FACTS.programs[slug];
    const TOO_MUCH = { [EARNED[slug]]: 9000 };
    const [amount, nothing] = [await everywhere(single(slug, {})), await everywhere(single(slug, {}, TOO_MUCH))];
    const stopped = Array(4).fill(expect.objectContaining(refusal(slug, "cannot_tell")));
    const plainly = harmless.find(({ only_if, lifts, fact }) => !only_if && !lifts && !stops.some((one) => one.fact === fact))!.fact;
    const lifting = harmless.find(({ only_if, lifts, lifts_if }) => !only_if && !lifts_if && lifts && !lifts.includes("limits"))!.fact;
    for (const [fact, withAmount, withNothing] of [
      [{ [unlistedIn(slug, "bool")]: true }, false, false], [{ [adverse[0]]: true }, false, true], [{ [plainly]: true }, true, true], [{ [lifting]: true }, true, true],
      [{ [unlistedIn(slug, "decimal")]: 40 }, !harmless_numbers, !harmless_numbers],
    ] as Array<[Facts, boolean, boolean]>) {
      const [a, b] = [await everywhere(single(slug, fact)), await everywhere(single(slug, fact, TOO_MUCH))];
      if (withAmount) expect(shown(a), JSON.stringify(fact)).toEqual(shown(amount));
      else expect(a, JSON.stringify(fact)).toEqual(stopped);
      // For several people a named fact withholds the $0 too.
      if (withNothing && !withAmount) expect([shown(b.slice(0, 2)), b.slice(2)], JSON.stringify(fact)).toEqual([shown(nothing.slice(0, 2)), stopped.slice(2)]);
      else if (withNothing) expect(shown(b), JSON.stringify(fact)).toEqual(shown(nothing));
      else expect(b, JSON.stringify(fact)).toEqual(stopped);
    }
    // With the answer that the calculation takes anyway.
    for (const name of [unlistedIn(slug, "bool"), unlistedIn(slug, "decimal")]) expect(shown(await everywhere(single(slug, { [name]: unusedInputs(getProgram(slug)!).get(name)! }, TOO_MUCH))), name).toEqual(shown(nothing));
  }, 60_000);

  it.each(slugs)("%s: a $0 stands unless a stated fact lifts everything that it rests on", async (slug) => {
    const { harmless } = MEMBER_FACTS.programs[slug];
    const lifting = (cause: string) => harmless.filter(({ only_if, lifts_if, lifts = [] }) => !only_if && !lifts_if && lifts.includes(cause));
    const [months, status] = [{ snap_abawd_countable_months_in_three_year_period: 5 }, { member_is_us_citizen: false }];
    const alone = async (person: Facts, facts: Facts = {}) => tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...facts }, members: [{ facts: { member_age: 36, member_is_us_citizen: true, ...person } }] }, context);
    for (const person of [months, status]) expect(benefitOf(await alone(person))).toBe(0);
    expect(lifting("time_limit").length).toBeGreaterThan(0);
    // One fact for each set of rules.
    for (const { fact, lifts = [] } of new Map(lifting("time_limit").map((one) => [String(one.lifts), one])).values()) {
      const person = getProgram(slug)!.inputs.Person.some(({ name }) => name === fact);
      const [own, shared] = person ? [{ [fact]: true }, {}] : [{}, { [fact]: true }];
      expect(await alone({ ...months, ...own }, shared), fact).toMatchObject(refusal(slug, "cannot_tell"));
      if (lifts.includes("status_rule")) continue;
      for (const more of [status, { ...months, ...status }]) expect(benefitOf(await alone({ ...more, ...own }, shared)), fact).toBe(0);
    }
    // Too much income besides: the $0 rests on that as well. Colorado's rules leave its higher limit open for everybody.
    const [{ fact }] = lifting("time_limit").filter(({ fact: name, lifts = [] }) => !lifts.includes("limits") && getProgram(slug)!.inputs.Person.some((slot) => slot.name === name));
    const rich = await alone({ ...months, [fact]: true }, { [EARNED[slug]]: 9000 });
    if (slug === "us-co-snap") expect(rich).toMatchObject({ kind: "snap_not_determined" });
    else expect(benefitOf(rich)).toBe(0);
    // Savings over a limit that counts only for somebody who can't get SNAP lift nothing else: no number, no status.
    const savings = Object.keys(answers(slug).facts).find((name) => /^(snap_countable_financial_resources|liquid_resource_current_redemption_rate)$/.test(name))!;
    for (const more of [status, { member_refused_or_failed_to_provide_or_apply_for_ssn: true }] as Facts[]) expect(benefitOf(await alone({ ...months, ...more, [fact]: true }, { [savings]: 5000 })), JSON.stringify(more)).toBe(0);
  }, 60_000);

  it.each(slugs)("%s: a result on how the office handles a case stands beside a fact that the calculation doesn't use, and not beside a named one", async (slug) => {
    const program = getProgram(slug)!;
    const { other_results, adverse } = MEMBER_FACTS.programs[slug];
    const result = other_results.find((name) => name.startsWith("expedited_service")) ?? other_results[0];
    const call = single(slug, { [unlistedIn(slug, "bool")]: true });
    const rules = (await computeProgram({ ...call, program, outputsOverride: [result] })).outputs.find(({ name }) => name === result)!.value;
    // Asked for by itself, asked for beside the benefit, and with another amount.
    expect(await tools.lookup_value.execute!({ ...call, output: result }, context)).toMatchObject({ name: result, value: rules });
    const both = (await tools.compute.execute!({ ...call, extra_outputs: [result, "snap_net_income"] }, context)) as unknown as { other_results: Array<{ name: string; value: unknown }> };
    expect(both).toMatchObject(refusal(slug, "cannot_tell"));
    expect(both.other_results.map(({ name, value }) => [name, value])).toEqual([[result, rules]]);
    expect(await tools.compute.execute!({ ...call, extra_outputs: ["snap_net_income"] }, context)).not.toHaveProperty("other_results");
    for (const output of ["snap_benefit", "snap_eligible", "snap_net_income"]) expect(await tools.lookup_value.execute!({ ...call, output }, context), output).toMatchObject(refusal(slug, "cannot_tell"));
    // For the rest of an answer too.
    const chat = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const inChat = createTools(undefined, chat);
    expect(await inChat.compute.execute!(call, context)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(await inChat.lookup_value.execute!({ ...single(slug, {}), output: "snap_net_income" }, context)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(await inChat.lookup_value.execute!({ ...single(slug, {}), output: result }, context)).toMatchObject({ name: result });
    expect(await inChat.compute.execute!({ ...single(slug, {}), extra_outputs: [result] }, context)).toMatchObject({ ...refusal(slug, "cannot_tell"), other_results: [{ name: result }] });
    const named = single(slug, { [adverse[0]]: true });
    for (const tool of [tools, createTools(undefined, chat)]) {
      expect(await tool.compute.execute!({ ...named, extra_outputs: [result] }, context)).not.toHaveProperty("other_results");
      expect(await tool.lookup_value.execute!({ ...named, output: result }, context)).toMatchObject(refusal(slug, "cannot_tell"));
    }
  }, 60_000);

  it.each(slugs)("%s: names the input that the calculation reads before anything is calculated, and carries no value over", async (slug) => {
    const { use_instead = {} } = MEMBER_FACTS.programs[slug];
    const isPerson = (fact: string) => getProgram(slug)!.inputs.Person.some(({ name }) => name === fact);
    expect(Object.keys(use_instead).length).toBeGreaterThan(0);
    for (const [fact, { reads, also_no }] of Object.entries(use_instead)) {
      const isNumber = Object.values(getProgram(slug)!.inputs).flat().find(({ name }) => name === fact)!.dtype !== "bool";
      const send = (stated: Facts) => {
        const base: Facts = { ...answers(slug).facts, member_age: 36, member_is_us_citizen: true, household_size: 1 };
        delete base[reads];
        const all = Object.entries({ ...base, ...stated });
        return { program: slug, period: SNAP_TEST_PERIOD, facts: Object.fromEntries(all.filter(([name]) => !isPerson(name))), members: [{ facts: Object.fromEntries(all.filter(([name]) => isPerson(name))) }] };
      };
      const value = isNumber ? 36 : true;
      for (const said of also_no ? [true, false] : [value]) {
        const call = send({ [fact]: said });
        for (const result of [await tools.compute.execute!(call, context), await tools.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)]) {
          expect(result, fact).toMatchObject({ error: `This calculation reads \`${reads}\`.`, suggestions: [reads] });
          expect(result, fact).not.toHaveProperty("kind");
        }
      }
      expect(await tools.compute.execute!(send({ [fact]: value, [reads]: isNumber ? 41 : false }), context), fact).toMatchObject({ ...refusal(slug, "cannot_tell"), hint: expect.stringContaining(`\`${reads}\``) });
      // The same value: as with the used name alone.
      expect(shown([await tools.compute.execute!(send({ [fact]: value, [reads]: value }), context)]), fact).toEqual(shown([await tools.compute.execute!(send({ [reads]: value }), context)]));
    }
  }, 60_000);

  /** The result of a call in a chat. One without an age, after one that named it, brings the word to send the ages first. Made once more it counts as it stands. */
  const asItStands = async (args: { members: Array<{ facts: Facts }> }, run: (step: { toolCallId: string; messages: never[] }) => unknown) => {
    const result = await run(context) as { error?: string };
    if (result.error !== WITHOUT_AGES) return result;
    expect(args.members.every(({ facts }) => facts.member_age === undefined && facts.person_age === undefined), JSON.stringify(args)).toBe(true);
    return await run({ ...context, messages: [{}] as never[] });
  };

  it.each(parts)("%s: in a chat, a call gives SNAP after that only with the same value under the name that is read, for the same person, part %i of %i", async (slug, part, of) => {
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const { use_instead = {}, stops } = MEMBER_FACTS.programs[slug];
    const isPerson = (fact: string) => getProgram(slug)!.inputs.Person.some(({ name }) => name === fact);
    const NO_NUMBER = "member_refused_or_failed_to_provide_or_apply_for_ssn";
    const person: Facts = { member_age: 41, member_is_us_citizen: true };
    /** Somebody alone, or the first of two people, with the facts stated, and without `reads` unless it's one of them. */
    const callFor = (reads: string) => (stated: Facts, size = 1, second: Facts = {}) => {
      const { household_size: _, [reads]: __, ...facts } = answers(slug).facts;
      const { [reads]: ___, ...own } = person;
      const [mine, home] = [true, false].map((of) => Object.fromEntries(Object.entries(stated).filter(([name]) => isPerson(name) === of)));
      return { program: slug, period: SNAP_TEST_PERIOD, facts: { ...facts, household_size: size, ...home }, members: [{ facts: { ...own, ...mine } }, ...(size > 1 ? [{ facts: { ...person, ...second } }] : [])] };
    };
    const open = { kind: "member_cannot_get_snap", error: SAYS.cannot_tell, until_corrected: true };
    /** A call outside a chat. Several facts are read under one name, and the call without them is the same one. */
    const outside = new Map<string, Promise<unknown>>();
    const alone = (one: ReturnType<ReturnType<typeof callFor>>) => {
      const key = JSON.stringify(one);
      if (!outside.has(key)) outside.set(key, Promise.resolve(tools.compute.execute!(one, context)));
      return outside.get(key)!;
    };
    for (const [fact, { reads }] of inPart(Object.entries(use_instead), part, of)) {
      const isNumber = Object.values(getProgram(slug)!.inputs).flat().find(({ name }) => name === fact)!.dtype !== "bool";
      // With three months used up a person of two would fail the work rule.
      const [value, another] = isNumber ? (reads === "snap_abawd_countable_months_in_three_year_period" ? [2, 1] : [36, 30]) : [true, false];
      const call = callFor(reads);
      const after = async (first: object, ...calls: ReturnType<typeof call>[]) => {
        const inChat = createTools(undefined, turns);
        expect(await inChat.compute.execute!(first as never, context), fact).toMatchObject({ suggestions: [reads] });
        const results = [];
        for (const one of calls) results.push(await asItStands(one, (step) => inChat.compute.execute!(one as never, step)));
        return [...results, await asItStands(calls.at(-1)!, (step) => inChat.lookup_value.execute!({ ...calls.at(-1)!, output: "snap_benefit" } as never, step))];
      };
      const first = call({ [fact]: value });
      const byItself = benefitOf(await alone(call({ [reads]: value })));
      for (const right of [value, ...(isNumber ? [String(value)] : [])]) {
        const [result, looked] = await after(first, call({ [reads]: right }));
        expect([benefitOf(result), (looked as { value?: unknown }).value], fact).toEqual([byItself, byItself]);
      }
      expect(benefitOf((await after(first, call({ [fact]: value, [reads]: value })))[0]), fact).toBe(byItself);
      // An age change describes a different household. Its result should
      // agree with a fresh call for those people, including a missing age.
      const check = async (before: ReturnType<typeof call>, next: ReturnType<typeof call>, result: unknown) => {
        if (homeKey(before) === homeKey(next)) expect(result, fact).toMatchObject(open);
        else expect(benefitOf(result), fact).toBe(benefitOf(await alone(next)));
      };
      for (const wrong of [call({ [reads]: another }), call({}), call({ [fact]: another, [reads]: another })]) {
        const [computed, looked] = await after(first, wrong);
        await check(first, wrong, computed);
        if (homeKey(first) === homeKey(wrong)) expect(looked, fact).toMatchObject(open);
        else expect((looked as { value?: unknown }).value).toBe(benefitOf(computed));
      }
      // After the call that named the value another one may be stated under that name, and leaving it out leaves it open.
      const next = await after(first, call({ [reads]: value }), call({ [reads]: another }), call({}), call({ [reads]: another }));
      expect([next[0], next[1], next[3]].map(benefitOf), fact).toEqual([byItself, benefitOf(await tools.compute.execute!(call({ [reads]: another }), context)), benefitOf(next[1])]);
      await check(first, call({}), next[2]);
      // Two values asked about, each under the wrong name: each counts under the right one. (A "no" under such a name says nothing.)
      if (isNumber) {
        const both = createTools(undefined, turns);
        for (const one of [value, another]) expect(await both.compute.execute!(call({ [fact]: one }), context), fact).toMatchObject({ suggestions: [reads] });
        await check(first, call({}), await asItStands(call({}), (step) => both.compute.execute!(call({}), step)));
        for (const one of [another, value]) expect(benefitOf(await both.compute.execute!(call({ [reads]: one }), context)), fact).toEqual(benefitOf(await alone(call({ [reads]: one }))));
      }
      // A right call goes through after a wrong one too.
      expect(benefitOf((await after(first, call({ [reads]: another }), call({ [reads]: value })))[1]), fact).toBe(byItself);
      // What else in the call stops SNAP does so as beside the right name: its sentence comes at once, and for the rest of the answer.
      if (fact === "person_age") for (const [stop, size] of [[stops.find(({ alone, value: no }) => alone && no === undefined)!.fact, 1], [unlistedIn(slug, "bool"), 1], [NO_NUMBER, 2]] as const) {
        const refused = await tools.compute.execute!(call({ [reads]: value, [stop]: true }, size), context);
        expect(refused, stop).toMatchObject({ kind: "member_cannot_get_snap" });
        for (const later of [call({ [reads]: value }, size), call({ [reads]: value, [stop]: true }, size)]) {
          for (const name of ["compute", "lookup_value"] as const) {
            const inChat = createTools(undefined, turns);
            const use = (args: object) => (inChat[name].execute as unknown as (args: object, context: object) => Promise<unknown>)(name === "compute" ? args : { ...args, output: "snap_benefit" }, context);
            for (const result of [await use(call({ [fact]: value, [stop]: true }, size)), await use(later)]) expect(result, `${fact} ${stop}`).toMatchObject({ kind: "member_cannot_get_snap", error: (refused as { error?: string }).error });
          }
        }
        // A refusal that came before stands beside a wrong name too.
        const inChat = createTools(undefined, turns);
        for (const args of [call({ [reads]: value, [stop]: true }, size), call({ [fact]: value }, size)]) expect(await inChat.compute.execute!(args, context), `${fact} ${stop}`).toMatchObject({ error: (refused as { error?: string }).error });
      }
      // Beside another value under the name that is read nothing is said until one call states the value alone.
      const twice = createTools(undefined, turns);
      expect(await twice.compute.execute!(call({ [fact]: value, [reads]: another }), context), fact).toMatchObject(open);
      await check(call({ [fact]: value, [reads]: another }), call({ [reads]: another }), await twice.compute.execute!(call({ [reads]: another }), context));
      expect(benefitOf(await twice.compute.execute!(call({ [reads]: value }), context)), fact).toBe(byItself);
      if (!isPerson(fact)) continue;
      expect(benefitOf((await after(call({ [fact]: value }, 2), call({ [reads]: value }, 2)))[0]), fact).toEqual(expect.any(Number));
      for (const moved of [call({ [reads]: another }, 2, { [reads]: value }), call({}, 2)]) await check(call({ [fact]: value }, 2), moved, (await after(call({ [fact]: value }, 2), moved))[0]);
    }
  }, 60_000);

  it.each(slugs)("%s: in a chat, each name to correct has to be corrected, and a result on how the office handles a case asks for none", async (slug) => {
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const { use_instead = {}, other_results, stops } = MEMBER_FACTS.programs[slug];
    const isPerson = (fact: string) => getProgram(slug)!.inputs.Person.some(({ name }) => name === fact);
    const call = (stated: Facts) => {
      const [own, home] = [true, false].map((of) => Object.fromEntries(Object.entries(stated).filter(([name]) => isPerson(name) === of)));
      return { program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...home }, members: [{ facts: own }] };
    };
    // Colorado has one more about a person, California one about the household's income, and New York ages alone.
    const second = Object.entries(use_instead).find(([, { reads }]) => ["member_weekly_work_hours", "snap_total_monthly_unearned_income"].includes(reads));
    expect(second !== undefined).toBe(slug !== "us-ny-snap");
    if (second) {
      const [wrong, { reads }] = second;
      const inChat = createTools(undefined, turns);
      const [age, other] = [{ member_age: 36 }, { [reads]: 25 }];
      expect(await inChat.compute.execute!(call({ person_age: 36, ...other }), context)).toMatchObject({ suggestions: ["member_age"] });
      expect(await inChat.compute.execute!(call({ ...age, [wrong]: 25 }), context)).toMatchObject({ suggestions: [reads] });
      expect(await inChat.compute.execute!(call(age), context)).toMatchObject({ ...refusal(slug, "cannot_tell"), until_corrected: true });
      expect(benefitOf(await asItStands(call(other), (step) => inChat.compute.execute!(call(other), step)))).toBe(benefitOf(await tools.compute.execute!(call(other), context)));
      expect(benefitOf(await inChat.compute.execute!(call({ ...age, ...other }), context))).toBe(298);
    }
    // Two names for one input with two values in the same call: neither is taken until a call says which.
    const twins = Object.entries(use_instead).flatMap(([one, { reads }], i, all) => all.slice(i + 1).filter(([two, other]) => other.reads === reads && isPerson(one) === isPerson(two)).map(([two]) => [one, two, reads])).find(([one]) => Object.values(getProgram(slug)!.inputs).flat().find(({ name }) => name === one)!.dtype !== "bool");
    const [one, two, reads] = twins!;
    const said = createTools(undefined, turns);
    expect(await said.compute.execute!(call({ [one]: 36, [two]: 30 }), context)).toMatchObject({ suggestions: [reads] });
    for (const value of [36, 30]) {
      const result = await said.compute.execute!(call({ [reads]: value }), context);
      if (reads === "member_age" && value === 30) expect(benefitOf(result)).toBe(298);
      else expect(result).toMatchObject({ ...refusal(slug, "cannot_tell"), until_corrected: true });
    }
    expect(await said.compute.execute!(call({ [one]: 36 }), context)).toMatchObject({ suggestions: [reads] });
    expect(benefitOf(await said.compute.execute!(call({ [reads]: 36 }), context))).toEqual(expect.any(Number));
    // The same value under both is one value: a second one may follow it.
    const again = createTools(undefined, turns);
    for (const value of [36, 30]) expect(await again.compute.execute!(call({ [one]: value, [two]: value }), context)).toMatchObject({ suggestions: [reads] });
    for (const value of [36, 30]) expect(benefitOf(await again.compute.execute!(call({ [reads]: value }), context))).toEqual(expect.any(Number));
    // A named fact that stops SNAP is kept also from a call that has a name nobody knows.
    const named = stops.find(({ alone, value, unless, fact }) => alone && value === undefined && !unless && isPerson(fact))!.fact;
    const [renamed, plain] = [createTools(undefined, turns), createTools(undefined, turns)];
    for (const stated of [{ person_age: 36, [named]: true, membr_x: 1 }, { member_age: 36 }] as Facts[]) expect(await renamed.compute.execute!(call(stated), context)).toMatchObject({ kind: "member_cannot_get_snap" });
    expect(await plain.compute.execute!(call({ member_age: 36, [named]: true, membr_x: 1 }), context)).toHaveProperty("error");
    expect(await plain.compute.execute!(call({ member_age: 36 }), context)).toMatchObject({ kind: "member_cannot_get_snap" });
    const handled = await createTools(undefined, turns).lookup_value.execute!({ ...call({ person_age: 36 }), output: other_results[0] }, context);
    expect(handled).toMatchObject({ name: other_results[0] });
  }, 60_000);

  it.each(slugs)("%s: the sentence on one of two people who can't get SNAP goes before the one on a fact that is on no list", async (slug) => {
    const person: Facts = { member_age: 40, member_is_us_citizen: true };
    const barred = MEMBER_FACTS.programs[slug].stops.find(({ fact, several, value }) => several === "member" && value === undefined && getProgram(slug)!.inputs.Person.some(({ name }) => name === fact))!.fact;
    const call = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2, [unlistedIn(slug, "bool")]: true }, members: [{ facts: { ...person, ...own } }, { facts: person }] });
    expect(await tools.compute.execute!(call({ [barred]: true }), context)).toMatchObject(refusal(slug, "member"));
    expect(await tools.compute.execute!(call({}), context)).toMatchObject(refusal(slug, "cannot_tell"));
  }, 60_000);

  it("a figure for the first month is looked up with the facts that it reads itself, and the benefit isn't given beside them", async () => {
    for (const [program, output, fact] of [
      ["us-ca-snap", "monthly_issuance_after_minimum_prorated_allotment_rule", "determined_prorated_allotment"], ["us-ny-snap", "initial_month_benefit_level", "first_full_month_benefit_level"],
    ]) {
      const call = { program, period: SNAP_TEST_PERIOD, facts: { ...answers(program).facts, household_size: 1, [fact]: 120 }, members: [{ facts: { member_age: 40, member_is_us_citizen: true } }] };
      const looked = await tools.lookup_value.execute!({ ...call, output }, context);
      expect(looked, output).not.toHaveProperty("error");
      expect(looked, output).toHaveProperty("name", output);
      for (const result of [await tools.compute.execute!(call, context), await tools.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)]) expect(result, output).toMatchObject(refusal(program, "cannot_tell"));
    }
  }, 60_000);

  it("New York: a care cost says that the household pays for care, and one beside a no is asked about", async () => {
    const [COST, PAYS] = ["snap_allowable_monthly_dependent_care_expenses", "household_has_out_of_pocket_dependent_care_expenses"];
    const family = (facts: Facts) => ({
      program: "us-ny-snap", period: SNAP_TEST_PERIOD,
      facts: { snap_gross_monthly_earned_income: 4600, household_shelter_costs_incurred: 1700, snap_countable_financial_resources: 0, household_resides_in_new_york_city: false, household_incurred_or_anticipated_heating_or_cooling_costs_separate_from_rent_or_mortgage: true, ...facts },
      members: [34, 33, 5, 2].map((member_age) => ({ facts: { member_age, member_is_us_citizen: true } })),
    });
    for (const facts of [{ [COST]: 900 }, { [COST]: 900, [PAYS]: true }] as Facts[]) {
      const result = (await tools.compute.execute!(family(facts), context)) as unknown as ShapedResult & { taken_as_given: { facts: string } };
      expect(benefitOf(result)).toBe(450);
      expect(result.taken_as_given.facts).toContain("$900 a month in child care");
      expect(result.taken_as_given.facts).not.toContain("out of pocket");
    }
    for (const facts of [{ [COST]: 0 }, { [COST]: 0, [PAYS]: false }, { [PAYS]: false }, {}] as Facts[]) expect(benefitOf(await tools.compute.execute!(family(facts), context)), JSON.stringify(facts)).toBe(0);
    const no = family({ [COST]: 900, [PAYS]: false });
    for (const result of [await tools.compute.execute!(no, context), await tools.lookup_value.execute!({ ...no, output: "snap_benefit" }, context)]) {
      expect(result).toMatchObject({ kind: "care_costs_contradict_answer", error: expect.stringMatching(/^The care costs are \$900 a month, .* Does your household pay for this care\?$/) });
      expect(result).not.toHaveProperty("outputs");
    }
    // The visitor answers it.
    const turns = [{ role: "user", text: "SNAP in Syracuse? I have no savings and nobody is disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const question = { kind: "care_costs_contradict_answer", hint: expect.stringMatching(/Don't answer it yourself: ask and wait\. After the user's next message,/) };
    const inChat = createTools(undefined, turns);
    for (const args of [no, family({ [COST]: 900 })]) {
      expect(await inChat.compute.execute!(args, context)).toMatchObject(question);
      expect(await inChat.lookup_value.execute!({ ...args, output: "snap_benefit" }, context)).toMatchObject(question);
    }
    expect(await inChat.lookup_value.execute!({ program: "us-ny-snap", period: SNAP_TEST_PERIOD, facts: { household_size: 4 }, output: "snap_maximum_allotment" }, context)).not.toHaveProperty("kind");
    // Whatever the next call of this answer states, the question stands.
    for (const facts of [{}, { [PAYS]: false }, { [PAYS]: true, [COST]: 900 }, { [PAYS]: true, [COST]: 400 }] as Facts[]) {
      expect(await inChat.compute.execute!(family(facts), context), JSON.stringify(facts)).toMatchObject(question);
      expect(await inChat.lookup_value.execute!({ ...family(facts), output: "snap_net_income" }, context), JSON.stringify(facts)).toMatchObject(question);
    }
    expect(benefitOf(await inChat.compute.execute!(single("us-co-snap", {}), context))).toBe(298);
    // Without a cost a "no" asks nothing, and a later call with one compares the two.
    const said = createTools(undefined, turns);
    for (const [facts, amount] of [[{ [PAYS]: false }, 0], [{ [COST]: 900 }, 450], [{ [PAYS]: false, [COST]: 0 }, 0], [{ [COST]: 900, [PAYS]: true }, 450]] as Array<[Facts, number]>) expect(benefitOf(await said.compute.execute!(family(facts), context)), JSON.stringify(facts)).toBe(amount);
    expect(await said.compute.execute!(no, context)).toMatchObject(question);
    // Colorado has no such input: a call that sends it fails, and the next one is asked what it's due.
    const colorado = createTools(undefined, turns);
    const alone = (facts: Facts) => ({ program: "us-co-snap", period: SNAP_TEST_PERIOD, facts: { ...answers("us-co-snap").facts, household_size: 1, ...facts }, members: [{ facts: { member_age: 65, member_is_us_citizen: true } }] });
    expect(await colorado.compute.execute!(alone({ [PAYS]: false }), context)).toMatchObject({ error: expect.stringContaining(PAYS) });
    expect(await colorado.compute.execute!(alone({}), context)).toMatchObject({ kind: "age_contradicts_answer" });
    // The next message has an answer of its own.
    expect(benefitOf(await createTools(undefined, turns).compute.execute!(family({ [COST]: 900 }), context))).toBe(450);
  }, 60_000);

  it.each(slugs)("%s: 40 quarters of work, said as a yes and as their number, give what the yes gives", async (slug) => {
    const [YES, NUMBER] = ["member_is_qualified_alien_with_forty_qualifying_quarters", "member_qualifying_quarters"];
    const call = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1 }, members: [{ facts: { member_age: 36, member_is_us_citizen: false, member_is_lawful_permanent_resident: true, ...own } }] });
    for (const own of [{ [YES]: true }, { [YES]: true, [NUMBER]: 40 }, { [YES]: true, [NUMBER]: 60 }] as Facts[]) expect(benefitOf(await tools.compute.execute!(call(own), context)), JSON.stringify(own)).toBe(298);
    for (const own of [{ [YES]: true, [NUMBER]: 12 }, { [NUMBER]: 40 }] as Facts[]) expect(await tools.compute.execute!(call(own), context), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
  }, 60_000);

  it.each(slugs)("%s: in a chat, a call that says all that a refused one said, and more, is looked at by itself", async (slug) => {
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const call = (own: Facts, home: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...home }, members: [{ facts: own }] });
    const less = { member_age: 40, member_is_us_citizen: false, member_is_lawful_permanent_resident: true };
    const [first, YES] = [{ ...less, member_qualifying_quarters: 40 }, { member_is_qualified_alien_with_forty_qualifying_quarters: true }];
    for (const name of ["compute", "lookup_value"] as const) {
      const inChat = createTools(undefined, turns);
      const use = (own: Facts, home: Facts = {}) => (inChat[name].execute as unknown as (args: object, context: object) => Promise<{ value?: unknown }>)(name === "compute" ? call(own, home) : { ...call(own, home), output: "snap_benefit" }, context);
      expect(await use(first)).toMatchObject(refusal(slug, "cannot_tell"));
      // Not one that says something otherwise: no call can say both.
      for (const other of [{ member_qualifying_quarters: 41 }] as Facts[]) {
        const again = createTools(undefined, turns);
        for (const own of [first, { ...first, ...YES, ...other }, { ...first, ...YES }] as Facts[]) expect(await again.compute.execute!(call(own, {}), context), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
      }
      // Nor one that leaves something out.
      for (const own of [less, { ...less, ...YES }] as Facts[]) expect(await use(own), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
      const full = await use({ ...first, ...YES });
      expect([name === "compute" ? benefitOf(full) : full.value, full]).toEqual([298, expect.objectContaining({ after_refusal: true })]);
      // One that has a new reason is refused for that, and then the next has to say that too.
      for (const home of [{ [unlistedIn(slug, "bool")]: true }, {}] as Facts[]) expect(await use({ ...first, ...YES }, home)).toMatchObject(refusal(slug, "cannot_tell"));
    }
    // One that is refused too, for a reason of its own, doesn't take the first one's place: the next still has to say what the first said.
    const inChat = createTools(undefined, turns);
    const { member_age, ...rest } = first;
    const other = { ...rest, person_age: member_age, member_qualifying_quarters: 41 };
    for (const own of [first, other, { ...other, member_age, ...YES }] as Facts[]) expect(await inChat.compute.execute!(call(own, {}), context), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(benefitOf(await createTools(undefined, turns).compute.execute!(call({ ...other, member_age, ...YES }, {}), context))).toBe(298);
  }, 60_000);

  it.each(slugs)("%s: in a chat, a refusal stands beside a call of the same step that leaves the reason out, and after one that drops a second age", async (slug) => {
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const person: Facts = { member_age: 40, member_is_us_citizen: true };
    const stop = MEMBER_FACTS.programs[slug].stops.find(({ fact, several, value }) => several === "member" && value === undefined && getProgram(slug)!.inputs.Person.some(({ name }) => name === fact))!.fact;
    const two = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2 }, members: [{ facts: { ...person, ...own } }, { facts: person }] });
    for (const calls of [[{ [stop]: true }, {}], [{}, { [stop]: true }]] as Facts[][]) {
      const inChat = createTools(undefined, turns);
      const results = await Promise.all(calls.map((own) => inChat.compute.execute!(two(own), context)));
      expect(results.filter((one) => "error" in one)).toEqual([expect.objectContaining(refusal(slug, "member"))]);
      for (const one of results) expect(one).not.toHaveProperty("after_refusal");
    }
    const student = { member_age: 52, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true };
    const inChat = createTools(undefined, turns);
    for (const own of [{ ...student, student_age: 20 }, student] as Facts[]) expect(await inChat.compute.execute!(two(own), context), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(benefitOf(await createTools(undefined, turns).compute.execute!(two(student), context))).toBe(546);
    // A second call that is refused counts too: what it said has to be said again.
    const [first, YES] = [{ member_is_us_citizen: false, member_is_lawful_permanent_resident: true, member_qualifying_quarters: 40 }, { member_is_qualified_alien_with_forty_qualifying_quarters: true }];
    const { member_qualifying_quarters: _quarters, ...less } = first;
    for (const name of ["compute", "lookup_value"] as const) {
      const three = createTools(undefined, turns);
      const use = (own: Facts) => (three[name].execute as unknown as (args: object, context: object) => Promise<unknown>)(name === "compute" ? two(own) : { ...two(own), output: "snap_benefit" }, context);
      for (const own of [first, { ...less, [stop]: true }, { ...first, ...YES }] as Facts[]) expect(await use(own), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
      expect(await use({ ...first, ...YES, [stop]: true })).toMatchObject(refusal(slug, "member"));
    }
    // The name that the calculation reads says the same as the other one, and the list says how many people there are.
    const named = createTools(undefined, turns);
    const alone = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1 }, members: [{ facts: own }] });
    const other = createTools(undefined, turns);
    for (const tools of [named, other]) expect(await tools.compute.execute!(alone({ ...first, person_age: 40 }), context)).toHaveProperty("error");
    expect(await other.compute.execute!(alone({ ...first, ...YES, member_age: 41 }), context)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(benefitOf(await named.compute.execute!(alone({ ...first, ...YES, member_age: 40 }), context))).toBe(298);
    const [listed, fewer] = [createTools(undefined, turns), createTools(undefined, turns)];
    const uncounted = (call: ReturnType<typeof two>) => ({ ...call, facts: Object.fromEntries(Object.entries(call.facts).filter(([name]) => name !== "household_size")) });
    for (const tools of [listed, fewer]) expect(await tools.compute.execute!(two(first), context)).toMatchObject(refusal(slug, "cannot_tell"));
    const fuller = uncounted(two({ ...first, ...YES }));
    expect(await fewer.compute.execute!({ ...fuller, members: fuller.members.slice(0, 1) }, context)).toMatchObject(refusal(slug, "cannot_tell"));
    expect(benefitOf(await listed.compute.execute!(fuller, context))).toBe(546);
    // Another number of people beside the same list isn't the same household.
    const sized = (own: Facts, household_size: number) => ({ ...two(own), facts: { ...two(own).facts, household_size } });
    for (const [before, after] of [[2, 1], [1, 2]]) {
      const changed = createTools(undefined, turns);
      for (const call of [sized(first, before), sized({ ...first, ...YES }, after)]) expect(await changed.compute.execute!(call, context), `${before} ${after}`).toMatchObject(refusal(slug, "cannot_tell"));
    }
    // Nor is a fact about one person of the household said by both of them.
    const [aboutOne, { reads }] = Object.entries(MEMBER_FACTS.programs[slug].use_instead ?? {}).find(([, one]) => one.about_one_person) ?? [null, { reads: "" }];
    if (aboutOne) {
      const shared = createTools(undefined, turns);
      const [vague, both] = [two(first), two({ ...first, ...YES, [reads]: 40 })];
      expect(await shared.compute.execute!({ ...vague, facts: { ...vague.facts, [aboutOne]: 40 } }, context)).toMatchObject(refusal(slug, "cannot_tell"));
      expect(await shared.compute.execute!(both, context)).toMatchObject(refusal(slug, "cannot_tell"));
      expect(benefitOf(await createTools(undefined, turns).compute.execute!(both, context))).toBe(546);
    }
    // What the app settled in a refused call by itself doesn't have to be said, but what it settled that from does.
    const [CHILD, WORKER]: Facts[] = [{ member_age: 10, member_is_us_citizen: false, member_is_lawful_permanent_resident: true }, { ...first, member_age: 40, snap_abawd_countable_months_in_three_year_period: 4, member_weekly_work_hours: 25 }];
    const family = (parent: Facts, child: Facts) => ({ ...two({}), members: [{ facts: { ...person, ...parent } }, { facts: child }] });
    for (const [before, after, right] of [
      [family(first, CHILD), family({ ...first, ...YES }, { ...CHILD, member_is_under_age_eighteen: "" }), 546], [family(first, CHILD), family({ ...first, ...YES }, { ...CHILD, member_age: 19 }), null],
      [family(first, CHILD), family({ ...first, ...YES }, { ...CHILD, member_is_under_age_eighteen: false }), null],
      [alone(WORKER), alone({ ...WORKER, ...YES, member_abawd_monthly_work_hours: 100 }), 298], [alone(WORKER), alone({ ...WORKER, ...YES, member_weekly_work_hours: "", member_abawd_monthly_work_hours: 100 }), null],
      [alone(WORKER), alone({ ...WORKER, ...YES, member_abawd_weekly_work_hours: 10 }), null],
    ] as Array<[ReturnType<typeof two>, ReturnType<typeof two>, number | null]>) {
      const settled = createTools(undefined, turns);
      expect(await settled.compute.execute!(before, context), JSON.stringify(before.members)).toMatchObject(refusal(slug, "cannot_tell"));
      const now = await settled.compute.execute!(after, context);
      if (right === null) expect(now, JSON.stringify(after.members)).toMatchObject(refusal(slug, "cannot_tell"));
      else expect(benefitOf(now), JSON.stringify(after.members)).toBe(right);
    }
    // Where one member can't get SNAP, an exemption added in the same answer changes nothing. With the visitor's next message it does.
    const [young, exempt] = [{ ...student, member_age: 20 }, { ...student, member_age: 20, student_paid_employment_hours_per_week: 20 }];
    const answer = createTools(undefined, turns);
    for (const own of [young, exempt] as Facts[]) expect(await answer.compute.execute!(two(own), context), JSON.stringify(own)).toMatchObject(refusal(slug, "member"));
    expect(benefitOf(await createTools(undefined, turns).compute.execute!(two(exempt), context))).toBe(546);
  }, 60_000);

  it.each(slugs)("%s: a child's age and an adult's hours of work settle the rules that read them under a name of their own", async (slug) => {
    const [ADULT, CHILD]: Facts[] = [{ member_age: 40, member_is_us_citizen: true }, { member_is_us_citizen: false, member_is_lawful_permanent_resident: true }];
    const MONTHS = { snap_abawd_countable_months_in_three_year_period: 4 };
    const beside = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2 }, members: [{ facts: ADULT }, { facts: own }] });
    for (const own of [{ ...CHILD, member_age: 10 }, { ...ADULT, ...MONTHS, member_weekly_work_hours: 25 }, { ...ADULT, ...MONTHS, student_paid_employment_hours_per_week: 20 }] as Facts[]) {
      expect(benefitOf(await tools.compute.execute!(beside(own), context)), JSON.stringify(own)).toBe(546);
      expect((await tools.lookup_value.execute!({ ...beside(own), output: "snap_benefit" }, context) as { value?: unknown }).value, JSON.stringify(own)).toBe(546);
    }
    // For somebody whose facts stand without a list, too.
    const [alone, base] = [{ ...CHILD, member_age: 10 }, answers(slug).facts];
    expect(benefitOf(await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...base, household_size: 1, ...alone } }, context))).toBe(298);
    // And where the age or the hours first come under another name: they're asked for under the right one, and then count.
    const HOURS = "member_weekly_work_hours";
    const others = Object.entries(MEMBER_FACTS.programs[slug].use_instead ?? {}).filter(([name, { reads }]) => name === "person_age" || reads === HOURS);
    expect(others.length).toBe(slug === "us-co-snap" ? 2 : 1);
    for (const [name, { reads }] of others) {
      const inChat = createTools(undefined, [{ role: "user", text: "SNAP? We have no savings and nobody is disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }]);
      const of = (name: string) => beside(reads === HOURS ? { ...ADULT, ...MONTHS, [name]: 25 } : { ...CHILD, [name]: 10 });
      expect(await inChat.compute.execute!(of(name), context), name).toHaveProperty("suggestions", [reads]);
      expect(benefitOf(await inChat.compute.execute!(of(reads), context)), name).toBe(546);
    }
    // Not from 18 on, nor against what is stated, nor below 20 hours.
    for (const own of [{ ...CHILD, member_age: 18 }, { ...CHILD, member_age: 10, member_is_under_age_eighteen: false }, { ...ADULT, ...MONTHS, member_weekly_work_hours: 19 }, { ...ADULT, ...MONTHS, member_weekly_work_hours: 25, member_abawd_weekly_work_hours: 10 }] as Facts[]) {
      expect(await tools.compute.execute!(beside(own), context), JSON.stringify(own)).toMatchObject({ kind: "member_cannot_get_snap", program: slug });
    }
  }, 60_000);

  it.each(slugs)("%s: a State's minimum wage changes nothing, and the assistant doesn't see the inputs for one", async (slug) => {
    const WAGES = ["federal_minimum_wage", "federal_or_state_minimum_wage"];
    for (const search of [undefined, "minimum_wage"]) {
      const shown = Object.values(describeProgramPayload(getProgram(slug)!, search).inputs).flatMap(({ slots }) => slots.map((slot) => slot.split(/[:=]/)[0]));
      expect(WAGES.filter((name) => shown.includes(name)), search).toEqual(slug === "us-co-snap" ? [WAGES[0]] : []);
    }
    // $300 a week is over 30 times the federal wage, and under 30 times $16.50.
    const worker: Facts = { member_age: 40, member_is_us_citizen: true, snap_abawd_countable_months_in_three_year_period: 4, member_weekly_wages: 300 };
    const call = (facts: Facts, own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, [EARNED[slug]]: 1300, ...facts }, members: [{ facts: { ...worker, ...own } }] });
    const plain = await tools.compute.execute!(call({}, {}), context);
    expect(benefitOf(plain)).toBeGreaterThan(0);
    for (const [facts, own] of WAGES.flatMap((name) => [16.5, "16.50"].flatMap((wage) => [[{ [name]: wage }, {}], [{}, { [name]: wage }]])) as Array<[Facts, Facts]>) {
      const { _ms: _now, ...now } = (await tools.compute.execute!(call(facts, own), context)) as Record<string, unknown>;
      const { _ms: _then, ...then } = plain as Record<string, unknown>;
      expect(now, JSON.stringify([facts, own])).toEqual(then);
      expect(((await tools.lookup_value.execute!({ ...call(facts, own), output: "snap_benefit" }, context)) as { value?: unknown }).value).toBe(benefitOf(plain));
    }
  }, 60_000);

  it.each(slugs)("%s includes a student certified unfit for work with another adult", async (slug) => {
    const halfTime = { member_age: 21, student_age: 21, member_is_us_citizen: true, enrolled_at_least_half_time: true };
    const student = { ...halfTime, enrolled_in_college_or_university_degree_program: true };
    // Half-time alone is read as college too.
    for (const [own, business] of [student, halfTime].flatMap((one) => [{ student_self_employment_hours_per_week: 20, student_self_employment_weekly_earnings: 100 }, {}].map((more) => [one, more])) as Array<[Facts, Facts]>) {
      const household = (unfit: boolean) => {
        const args = call(slug, [{ ...own, ...business, member_medically_certified_physically_or_mentally_unfit_for_employment: unfit }, { member_age: 35, member_is_us_citizen: true }]);
        return { ...args, period: "2026-01", facts: { ...args.facts, [EARNED[slug]]: 433 } };
      };
      expect(benefitOf(await tools.compute.execute!(household(true), context))).toBe(504);
      expect(await tools.lookup_value.execute!({ ...household(true), output: "snap_member_student_eligible" }, context)).toMatchObject({ value: "holds" });
      expect(await tools.compute.execute!(household(false), context)).toMatchObject(refusal(slug, "member"));
    }
    // With others in the household a disability or benefits for one don't say that a student can't work. A word on that, 20 paid hours or enough pay from a business do.
    const [WORK, BUSINESS, WEEKLY] = ["student_paid_employment_hours_per_week", "student_self_employment_hours_per_week", "student_self_employment_weekly_earnings"];
    const disabled = [{ snap_member_is_elderly_or_disabled: true }, { member_receives_blindness_or_disability_benefits: true, snap_member_is_elderly_or_disabled: true }] as Facts[];
    for (const [facts, counts] of [
      ...disabled.flatMap((one): Array<[Facts, boolean]> => [
        [one, false], [{ ...one, member_weekly_work_hours: 25 }, false], [{ ...one, [WORK]: 19 }, false], [{ ...one, [BUSINESS]: 20, [WEEKLY]: 144 }, false], [{ ...one, [BUSINESS]: 19, [WEEKLY]: 200 }, false],
        [{ ...one, [WORK]: 20 }, true], [{ ...one, [BUSINESS]: 20, [WEEKLY]: 145 }, true], [{ ...one, student_receives_tanf: true }, true],
        ...["member_physically_or_mentally_unfit_for_employment", "member_medically_certified_physically_or_mentally_unfit_for_employment", "student_physically_or_mentally_unfit"].map((name): [Facts, boolean] => [{ ...one, [name]: true }, true]),
      ]),
    ] as Array<[Facts, boolean]>) {
      for (const own of [student, halfTime]) {
        const args = call(slug, [{ ...own, ...facts }, { member_age: 35, member_is_us_citizen: true }]);
        const household = { ...args, period: "2026-01", facts: { ...args.facts, [EARNED[slug]]: 433, ...(slug === "us-ca-snap" && { [ENERGY_AID]: false }) } };
        const result = await tools.compute.execute!(household, context);
        if (counts) expect(benefitOf(result), JSON.stringify(facts)).toBe(504);
        else expect(result, JSON.stringify(facts)).toMatchObject(refusal(slug, "member"));
      }
    }
    // Disabled, but stated as able to work, and nothing said about college: no amount.
    const able = call(slug, [{ ...halfTime, snap_member_is_elderly_or_disabled: true, member_physically_or_mentally_unfit_for_employment: false }, { member_age: 35, member_is_us_citizen: true }]);
    expect(await tools.compute.execute!({ ...able, period: "2026-01" }, context)).toMatchObject(refusal(slug, "member"));
  }, 60_000);

  it.each(slugs)("%s: a student with a business of their own is exempt from 20 times the federal minimum wage a week on", async (slug) => {
    const PAY = "student_self_employment_weekly_earnings";
    const student: Facts = { member_age: 21, member_is_us_citizen: true, enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, student_self_employment_hours_per_week: 20 };
    const facts = (size: number) => ({ ...answers(slug).facts, household_size: size, [EARNED[slug]]: 433 });
    const alone = (own: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: facts(1), members: [{ facts: { ...student, ...own } }] });
    const both = (one: Facts, other: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: facts(2), members: [one, other].map((own) => ({ facts: { ...student, ...own } })) });
    const paid = benefitOf(await tools.compute.execute!(alone({ [PAY]: 200 }), context));
    expect(paid).toBeGreaterThan(0);
    // By hand: 20 x $7.25 is $145. Without a stated pay (null) the app asks for it.
    const OPEN = "How much does this person really earn in a week from the business, after its costs? If that varies, say how much it is in the whole month.";
    for (const [own, right] of [
      [{ [PAY]: 100 }, 0], [{ [PAY]: "100" }, 0], [{ [PAY]: 144.99 }, 0], [{ [PAY]: 0, student_paid_employment_hours_per_week: 0 }, 0], [{ [PAY]: 145 }, paid], [{}, null], [{ [PAY]: "" }, null], [{ federal_minimum_wage: 16.5 }, null], [{ federal_minimum_wage: 7.25 }, null],
      // Another exemption settles it, and so does what puts the person outside the rule.
      [{ student_paid_employment_hours_per_week: 20 }, paid], [{ member_age: 50 }, paid], [{ member_age: 17 }, paid], [{ enrolled_at_least_half_time: false }, paid], [{ responsible_for_care_of_dependent_household_member_under_age_six: true }, paid],
      [{ student_participating_in_state_or_federally_financed_work_study: true, work_study_approved_at_snap_application: true, work_study_approved_for_school_term: true, student_anticipates_working_in_work_study: true, work_study_exemption_period_active: true }, paid], [{ enrolled_in_college_or_university_degree_program: false }, paid], [{ student_self_employment_hours_per_week: 19, [PAY]: 100 }, 0],
      // Whatever wage a call states beside it.
      [{ [PAY]: 300, federal_minimum_wage: 16.5 }, paid], [{ [PAY]: 300, federal_or_state_minimum_wage: 16.5 }, paid], [{ [PAY]: 100, federal_minimum_wage: 7.25 }, 0], [{ [PAY]: 100, federal_minimum_wage: 0 }, 0],
    ] as Array<[Facts, number | null]>) {
      const { members: _members, ...household } = alone(own);
      // Of the one member, among the household's facts, and some here and some there.
      for (const call of [alone(own), { ...household, facts: { ...household.facts, ...student, ...own } }, ...(PAY in own ? [{ ...household, facts: { ...household.facts, ...student }, members: [{ facts: own }] }, { ...household, facts: { ...household.facts, ...own }, members: [{ facts: student }] }] : [])]) {
        const results = [await tools.compute.execute!(call, context), await tools.lookup_value.execute!({ ...call, output: "snap_benefit" }, context)];
        if (right === null) for (const one of results) expect(one, JSON.stringify(own)).toMatchObject({ kind: "fact_missing", error: OPEN });
        else expect([benefitOf(results[0]), (results[1] as { value?: unknown }).value], JSON.stringify(own)).toEqual([right, right]);
      }
    }
    // Each of two for themselves.
    for (const [one, other] of [[100, 200], [200, 100], [100, 100], [200, ""]]) expect(await tools.compute.execute!(both({ [PAY]: one }, { [PAY]: other }), context), `${one} ${other}`).toMatchObject({ kind: "member_cannot_get_snap", program: slug });
    const two = benefitOf(await tools.compute.execute!(both({ [PAY]: 200 }, { [PAY]: 145 }), context));
    expect(two).toBeGreaterThan(paid);
    // The business doesn't matter for a student who can't work: 7 CFR 273.5(b)(2).
    for (const unfit of ["member_medically_certified_physically_or_mentally_unfit_for_employment", "member_physically_or_mentally_unfit_for_employment"]) for (const pay of [100, ""]) {
      expect(benefitOf(await tools.compute.execute!(both({ [PAY]: 200 }, { student_age: 21, [PAY]: pay, [unfit]: true }), context)), `${unfit} ${pay}`).toBe(two);
    }
    // Nor does it settle the pay that something else, not settled either, may exempt.
    expect(await tools.compute.execute!(alone({ member_subject_to_and_complying_with_title_iv_work_requirement: true }), context)).toMatchObject({ kind: "snap_not_determined" });
    for (const wage of [{}, { federal_minimum_wage: 16.5 }] as Facts[]) expect(await tools.compute.execute!(alone({ member_weekly_work_hours: 25, ...wage }), context), JSON.stringify(wage)).toMatchObject({ kind: "fact_missing", error: OPEN });
    // Also for somebody of whom a call says only that they study full time or at least half time, for two people and where nobody says how many they are.
    for (const school of ["member_is_full_time_student", "enrolled_at_least_half_time"]) {
      const result = async (own: Facts, size?: number) => {
        const { household_size: _size, ...rest } = facts(2);
        const person = { member_age: 20, member_is_us_citizen: true, [school]: true, student_self_employment_hours_per_week: 25, ...own };
        const call = size ? { facts: facts(size), members: [{ facts: { member_age: 45, member_is_us_citizen: true } }, { facts: person }] } : { facts: { ...rest, ...person } };
        const given = (await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, ...call }, context)) as { kind?: string };
        return given.kind ?? (benefitOf(given) > 0 ? "amount" : 0);
      };
      for (const own of [{ [PAY]: 100 }, {}] as Facts[]) {
        expect(await result(own, 2), `${school} ${JSON.stringify(own)}`).toBe("member_cannot_get_snap");
        expect(await result(own), `${school} ${JSON.stringify(own)}`).toBe(school === "member_is_full_time_student" ? "member_cannot_get_snap" : "members_missing");
      }
      for (const own of [{ [PAY]: 145 }, { [PAY]: 100, enrolled_in_college_or_university_degree_program: false }, { [PAY]: 100, student_paid_employment_hours_per_week: 20 }, { [PAY]: 100, member_age: 17 }] as Facts[]) expect(await result(own, 2), `${school} ${JSON.stringify(own)}`).toBe("amount");
    }
    // After a refusal in a chat, a call that brings the missing fact needn't repeat a stated federal wage.
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }] as const;
    const waiting = { member_is_us_citizen: false, member_is_lawful_permanent_resident: true, member_qualifying_quarters: 40 };
    for (const own of [{ [PAY]: 145 }, { [PAY]: 200 }]) {
      const same = createTools(undefined, turns);
      expect(await same.compute.execute!(alone({ ...waiting, ...own, federal_minimum_wage: 7.25 }), context), JSON.stringify(own)).toMatchObject(refusal(slug, "cannot_tell"));
      expect(benefitOf(await same.compute.execute!(alone({ ...waiting, ...own, member_is_qualified_alien_with_forty_qualifying_quarters: true }), context)), JSON.stringify(own)).toBe(paid);
    }
    // A stated federal wage stays for what else reads it.
    if (slug === "us-co-snap") {
      for (const [wage, value] of [[7.25, 5.8], [16.5, 0]]) expect(await tools.lookup_value.execute!({ ...alone({ enrolled_in_college_or_university_degree_program: false, federal_minimum_wage: wage }), output: "applicable_suitable_employment_hourly_wage" }, context), String(wage)).toMatchObject({ value });
    }
  }, 60_000);

  it.each(slugs)("%s: a number said under two names gives the amount if both are the same", async (slug) => {
    if (slug === "us-ca-snap") return;
    const [READ, ...NAMES] = slug === "us-ny-snap" ? ["member_weekly_work_hours", "employed_hours_per_week"] : ["liquid_resource_current_redemption_rate", "checking_account_balances"];
    const person: Facts = { member_age: 40, member_is_us_citizen: true };
    const call = (facts: Facts) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...(slug === "us-co-snap" && facts) }, members: [{ facts: { ...person, ...(slug === "us-ny-snap" && facts) } }] });
    for (const name of NAMES) {
      expect(benefitOf(await tools.compute.execute!(call({ [name]: 10, [READ]: 10 }), context)), name).toBe(298);
      expect(await tools.compute.execute!(call({ [name]: 12, [READ]: 10 }), context), name).toMatchObject(refusal(slug, "cannot_tell"));
    }
    // With a second account beside it the one number isn't all of it.
    if (slug === "us-co-snap") {
      const both = call({ checking_account_balances: 10, savings_account_balances: 10, [READ]: 10 });
      expect(await tools.compute.execute!(both, context)).toMatchObject(refusal(slug, "cannot_tell"));
    }
  }, 60_000);

  it("a vehicle for a disabled member lifts no $0 without savings, and the years of a parole leave it open", async () => {
    const VEHICLE = "vehicle_necessary_for_transport_of_physically_disabled_household_member";
    for (const slug of ["us-ca-snap", "us-ny-snap"]) {
      const older = { facts: { member_age: 68, member_is_us_citizen: true, snap_member_is_elderly_or_disabled: true } };
      const result = await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2, snap_total_monthly_unearned_income: 6000, [VEHICLE]: true }, members: [older, older] }, context);
      expect(benefitOf(result), slug).toBe(0);
    }
    for (const slug of slugs) {
      const parole = { facts: { member_age: 30, member_is_us_citizen: false, member_parole_period_years: 2 } };
      expect(await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1 }, members: [parole] }, context), slug).toMatchObject(refusal(slug, "cannot_tell"));
    }
  }, 60_000);

  it("Colorado: a call with a name in the wrong place keeps nothing back from the next one, which has the right name", async () => {
    const turns = [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION}` }, { role: "user", text: "No." }] as const;
    const two = (...members: Facts[]) => ({ program: "us-co-snap", period: SNAP_TEST_PERIOD, facts: { ...answers("us-co-snap").facts, household_size: 2 }, members: members.map((facts) => ({ facts })) });
    for (const second of [{ member_age: 41 }, { person_age: 41 }] as Facts[]) {
      for (const name of ["compute", "lookup_value"] as const) {
        const inChat = createTools(undefined, turns);
        const use = (args: object) => (inChat[name].execute as unknown as (args: object, context: object) => Promise<unknown>)(name === "compute" ? args : { ...args, output: "snap_benefit" }, context);
        expect(await use(two({ household_member_age_years: 36 }, second)), JSON.stringify(second)).toMatchObject(second.member_age ? { kind: "not_member_input" } : { suggestions: ["member_age"] });
        const right = (await use(two({ member_age: 36 }, { member_age: 41 }))) as { value?: unknown };
        expect(name === "compute" ? benefitOf(right) : right.value, JSON.stringify(second)).toBe(546);
      }
    }
  }, 60_000);

  it.each(slugs)("%s: an old name left on the household gives the amount if one of its people has the same age", async (slug) => {
    const call = (person_age: number) => ({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2, person_age }, members: [36, 8].map((member_age) => ({ facts: { member_age, member_is_us_citizen: true } })) });
    for (const age of [36, 8]) expect(benefitOf(await tools.compute.execute!(call(age), context)), String(age)).toBe(546);
    expect(await tools.compute.execute!(call(30), context)).toMatchObject(refusal(slug, "cannot_tell"));
    // Two old names on the household, each with the age of one of two people. California has one such name.
    if (slug === "us-ca-snap") return;
    const inChat = createTools(undefined, [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }]);
    const home = { ...answers(slug).facts, household_size: 2 };
    const people = (...ages: Array<number | null>) => ages.map((age) => ({ facts: { member_is_us_citizen: true, ...(age !== null && { member_age: age }) } }));
    const use = (facts: Facts, members: ReturnType<typeof people>) => inChat.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts, members }, context);
    expect(await use({ ...home, person_age: 36, person_age_years: 41 }, people(null, null))).not.toHaveProperty("outputs");
    expect(await use(home, people(36, null))).toMatchObject({ ...refusal(slug, "cannot_tell"), until_corrected: true });
    expect(benefitOf(await use(home, people(36, 41)))).toBe(546);
  }, 60_000);

  it.each(slugs)("%s: a student who lives alone has the stated age under the student rule's name too", async (slug) => {
    const student = (age: number, more: Facts = {}): Facts => ({ member_age: age, member_is_us_citizen: true, ...(age >= 60 && { snap_member_is_elderly_or_disabled: true }), enrolled_in_college_or_university_degree_program: true, enrolled_at_least_half_time: true, ...more });
    const one = async (person: Facts, facts: Facts = {}, listed = true) =>
      (await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1, ...facts, ...(!listed && person) }, ...(listed && { members: [{ facts: person }] }) }, context)) as ShapedResult & { kind?: string };
    for (const [age, amount] of [[17, 298], [18, 0], [20, 0], [49, 0], [50, 298], [60, 298]] as const) {
      for (const listed of [true, false]) expect([age, benefitOf(await one(student(age), {}, listed))]).toEqual([age, amount]);
      expect([age, benefitOf(await one(student(age, { student_age: age })))]).toEqual([age, amount]);
      expect([age, benefitOf(await one(student(age, { enrolled_at_least_half_time: false })))]).toEqual([age, 298]);
      expect([age, benefitOf(await one(student(age, { student_paid_employment_hours_per_week: 20 })))]).toEqual([age, 298]);
    }
    expect(await one(student(20, { student_age: 50 }))).toMatchObject(refusal(slug, "cannot_tell"));
    // Disabled or too ill to work, under whichever name, exempts at any age.
    for (const ill of [{ snap_member_is_elderly_or_disabled: true }, { member_receives_blindness_or_disability_benefits: true, snap_member_is_elderly_or_disabled: false }, { member_physically_or_mentally_unfit_for_employment: true }, { member_medically_certified_physically_or_mentally_unfit_for_employment: true }, { student_physically_or_mentally_unfit: true }] as Facts[]) {
      for (const more of [{}, { student_age: 30 }] as Facts[]) expect(benefitOf(await one(student(30, { ...ill, ...more }))), JSON.stringify([ill, more])).toBe(298);
    }
    // A no to being unfit beside a disability leaves it open.
    expect(await one(student(30, { snap_member_is_elderly_or_disabled: true, student_physically_or_mentally_unfit: false }))).toMatchObject({ kind: "snap_not_determined" });
    for (const [ill, named] of [["member_physically_or_mentally_unfit_for_employment", true], ["snap_member_is_elderly_or_disabled", false]] as const) {
      const { taken_as_given } = (await one(student(30, { [ill]: true }))) as unknown as { taken_as_given: { facts: string } };
      expect(taken_as_given.facts.includes("the person is disabled or too ill to work"), ill).toBe(named);
    }
    // Of two people, a student listed first is one of them: an exemption that was stated gives the amount for both.
    const two = async (first: Facts) => await tools.compute.execute!({ program: slug, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 2 }, members: [{ facts: first }, { facts: { member_age: 40, member_is_us_citizen: true } }] }, context);
    expect(await two(student(20))).toMatchObject(refusal(slug, "member"));
    expect(benefitOf(await two(student(20, { student_age: 20, student_paid_employment_hours_per_week: 20 })))).toBe(546);
    // For somebody who isn't in college nothing is taken over to the student rule.
    const outside = (await one({ member_age: 30, member_is_us_citizen: true, member_physically_or_mentally_unfit_for_employment: true })) as unknown as ShapedResult & { taken_as_given: { facts: string } };
    expect([benefitOf(outside), outside.taken_as_given.facts.includes("too ill to work")]).toEqual([298, false]);
    // A program of which only a part is stated leaves it open, and so does cash assistance under a general name.
    const study = ["student_participating_in_state_or_federally_financed_work_study", "work_study_approved_at_snap_application", "work_study_approved_for_school_term", "student_anticipates_working_in_work_study", "work_study_exemption_period_active"];
    const trained = ["student_participating_in_on_the_job_training_program", "student_currently_being_trained_by_employer"];
    const all = (names: string[]) => Object.fromEntries(names.map((name) => [name, true]));
    for (const names of [study, trained]) {
      for (const name of names) expect(await one(student(20, { [name]: true })), name).toMatchObject({ kind: "snap_not_determined" });
      expect(benefitOf(await one(student(20, all(names))))).toBe(298);
      expect(benefitOf(await one(student(20, { ...all(names), [names[1]]: false })))).toBe(0);
    }
    expect(benefitOf(await one(student(20, { [study[0]]: true, known_student_refused_work_study_assignment: true })))).toBe(0);
    expect(await one(student(20, { member_subject_to_and_complying_with_title_iv_work_requirement: true }))).toMatchObject({ kind: "snap_not_determined" });
    // Work that the student rule doesn't read leaves it open.
    for (const [more, facts, open] of [[{ member_weekly_work_hours: 25 }, {}, true], [{}, { [EARNED[slug]]: 900 }, true], [{ member_weekly_work_hours: 10 }, { [EARNED[slug]]: 900 }, false], [{ student_paid_employment_hours_per_week: 10 }, { [EARNED[slug]]: 900 }, false]] as Array<[Facts, Facts, boolean]>) {
      const result = await one(student(20, more), facts);
      if (open) expect(result, JSON.stringify([more, facts])).toMatchObject({ kind: "fact_missing" });
      else expect(benefitOf(result), JSON.stringify([more, facts])).toBe(0);
    }
    // Where it's said that the student rule is met, or that the term hasn't begun, there's nothing for it to decide: 7 CFR 273.5(a) and (c).
    const inputs = Object.values(getProgram(slug)!.inputs).flat().map(({ name }) => name);
    const { true: met = [] } = MEMBER_FACTS.conditions.eligible_as_a_student as { true?: string[] };
    const { false: later = [] } = MEMBER_FACTS.conditions.term_not_begun as { false?: string[] };
    const ELIGIBLE = "member_student_enrolled_at_least_half_time_and_student_eligible";
    const count: Record<string, number> = { "us-ca-snap": 6, "us-co-snap": 16, "us-ny-snap": 2 };
    const settled: Facts[] = [...met.map((name) => ({ [name]: true })), ...later.map((name) => ({ [name]: false }))].filter((fact) => inputs.includes(Object.keys(fact)[0]));
    expect(settled.length).toBe(count[slug]);
    const isPerson = (fact: Facts) => getProgram(slug)!.inputs.Person.some(({ name }) => name === Object.keys(fact)[0]);
    // The student rule's own age changes nothing then, beside the usual one or by itself.
    for (const fact of settled) for (const ages of [{}, { student_age: 20 }, { student_age: 20, member_age: undefined }] as Facts[]) {
      const person = Object.fromEntries(Object.entries({ ...student(20), ...ages }).filter(([, value]) => value !== undefined)) as Facts;
      const result = await (isPerson(fact) ? one({ ...person, ...fact }) : one(person, fact));
      expect([fact, ages, benefitOf(result), JSON.stringify(result).includes("no exemption for students applies")]).toEqual([fact, ages, 298, false]);
    }
    // Eligible for a later month says nothing of this one, nor does the notice, and a woman alone has no child here.
    const LATER = ["household_entitled_to_benefits_in_next_month", "household_entitled_to_benefits_for_following_month", "household_determined_eligible_to_receive_benefits_for_subsequent_month", "household_determined_eligible_for_subsequent_month", "household_determined_eligible_for_next_subsequent_month"];
    for (const name of [...LATER, "notice_of_action_indicates_snap_allotment", "snap_unit_is_woman_or_women_with_children", "person_is_woman_or_woman_with_children"].filter((one) => inputs.includes(one))) {
      const fact = { [name]: true };
      for (const ages of [{}, { student_age: 20 }] as Facts[]) expect(benefitOf(await (isPerson(fact) ? one({ ...student(20), ...ages, ...fact }) : one({ ...student(20), ...ages }, fact))), name).toBe(0);
    }
    // What was said stays as it was said: a look-up of the enrollment says yes, and no "no" goes to the assistant.
    const ENROLLED = "snap_member_enrolled_in_institution_of_higher_education";
    for (const facts of [{ student_age: 20 }, {}] as Facts[]) {
      const said = { ...student(20, { [ELIGIBLE]: true }), ...facts };
      const looked = (await tools.lookup_value.execute!({ program: slug, output: ENROLLED, period: SNAP_TEST_PERIOD, facts: { ...answers(slug).facts, household_size: 1 }, members: [{ facts: said }] }, context)) as { value?: unknown };
      expect(looked.value).toBe("holds");
      const { applied } = (await one(said, {}, false)) as unknown as { applied: { facts_applied: Facts } };
      expect(applied.facts_applied).toMatchObject({ member_age: 20, enrolled_at_least_half_time: true });
      expect(applied.facts_applied).not.toHaveProperty("student_age");
    }
    // The age counts for the work rules where only the student rule's own name has it.
    expect(benefitOf(await one({ ...student(20, { student_school_term_has_begun: false, snap_abawd_countable_months_in_three_year_period: 4 }), member_age: 20, student_age: 20 }))).toBe(0);
    const { member_age: _unstated, ...ageless } = student(20, { student_school_term_has_begun: false, snap_abawd_countable_months_in_three_year_period: 4, student_age: 20 });
    expect(benefitOf(await one(ageless))).toBe(0);
    expect(benefitOf(await one(student(20, { [ELIGIBLE]: true }), { student_age: 20 }))).toBe(298);
    // Two ages that differ still stop the answer.
    expect(await one(student(40, { student_age: 20, [ELIGIBLE]: true }))).toMatchObject(refusal(slug, "cannot_tell"));
    expect(benefitOf(await one({ enrolled_in_college_or_university_degree_program: true, [ELIGIBLE]: true, member_is_us_citizen: true }))).toBe(298);
    for (const fact of [{ [ELIGIBLE]: false }, { household_eligible_for_snap: false }] as Facts[]) if (inputs.includes(Object.keys(fact)[0])) expect(JSON.stringify(await (isPerson(fact) ? one(student(20, fact)) : one(student(20), fact))), JSON.stringify(fact)).not.toContain('"value":298');
    // "Otherwise eligible" leaves the student rule open, and so does cash assistance under another name.
    const otherwise = [
      "household_otherwise_eligible", "individual_otherwise_eligible", "individual_is_otherwise_eligible_for_snap", "individual_otherwise_eligible_for_snap", "resident_otherwise_eligible_for_snap",
      "otherwise_eligible_for_food_stamp_program", "would_otherwise_remain_eligible_for_federal_benefits", "person_is_member_of_household_otherwise_eligible_to_participate_under_this_section",
    ].filter((name) => inputs.includes(name));
    expect(otherwise.length).toBe({ "us-ca-snap": 4, "us-co-snap": 4, "us-ny-snap": 1 }[slug as string]);
    for (const fact of otherwise) {
      const said = { [fact]: true };
      for (const [age, answer] of [[20, null], [50, 298]] as const) {
        const result = await (isPerson(said) ? one(student(age, said)) : one(student(age), said));
        if (answer === null) expect(result, fact).toMatchObject(refusal(slug, "cannot_tell"));
        else expect(benefitOf(result), fact).toBe(answer);
      }
    }
    for (const fact of ["member_is_ssi_recipient_in_cash_out_state", "member_determined_eligible_for_family_assistance_or_nonemergency_safety_net_benefits", "member_authorized_to_receive_family_assistance_nonemergency_safety_net_or_ssi_benefits_but_not_yet_paid", "member_family_assistance_nonemergency_safety_net_or_ssi_benefits_suspended_or_being_recouped"]) {
      if (!inputs.includes(fact)) continue;
      expect(await one(student(20, { [fact]: true })), fact).toMatchObject({ kind: "snap_not_determined", error: expect.stringContaining("students who get cash assistance or SSI") });
      expect(await one(student(20, { [fact]: true, snap_abawd_countable_months_in_three_year_period: 4 })), fact).toMatchObject({ kind: "snap_not_determined" });
    }
    // An exemption of which a part is stated stays open whatever the months say: a student whom the rule lets in is exempt
    // from the time limit too, 7 CFR 273.24(c)(5). Nobody is by that who studies less than half time or before the term.
    const MONTHS = "snap_abawd_countable_months_in_three_year_period";
    for (const part of [{ [study[0]]: true }, { [trained[0]]: true }, { member_subject_to_and_complying_with_title_iv_work_requirement: true }, { member_weekly_work_hours: 25 }] as Facts[]) {
      for (const months of [2, 3, 4]) expect(await one(student(20, { ...part, [MONTHS]: months })), JSON.stringify([part, months])).toMatchObject({ kind: "member_weekly_work_hours" in part && months !== 3 ? "fact_missing" : "snap_not_determined" });
    }
    expect(await one(student(20, { [MONTHS]: 4 }), { [EARNED[slug]]: 900 })).toMatchObject({ kind: "fact_missing" });
    for (const more of [{ enrolled_at_least_half_time: false }, { student_school_term_has_begun: false }, { [ELIGIBLE]: false }] as Facts[]) expect(benefitOf(await one(student(20, { [study[0]]: true, [MONTHS]: 4, ...more }))), JSON.stringify(more)).toBe(0);
    // Beside another reason for the $0, a part of an exemption takes only the others as given. Earnings without hours are one.
    const NO_NUMBER = { member_refused_or_failed_to_provide_or_apply_for_ssn: true };
    const [NONE, OTHER] = ["no exemption for students applies, such as", "no other exemption for students applies"];
    for (const [more, earned, words] of [
      [{ member_weekly_work_hours: 10 }, 900, NONE], [{}, 0, NONE], [{}, 900, OTHER], [{ [study[0]]: true }, 0, OTHER], [{ [trained[1]]: true }, 0, OTHER],
      [{ member_subject_to_and_complying_with_title_iv_work_requirement: true }, 0, OTHER], [{ student_school_term_has_begun: false }, 0, null],
    ] as Array<[Facts, number, string | null]>) {
      const result = await one(student(20, { ...more, ...NO_NUMBER }), { [EARNED[slug]]: earned });
      expect([benefitOf(result), JSON.stringify(result).includes(words ?? "for students applies")], JSON.stringify([more, earned])).toEqual([0, words !== null]);
    }
    expect(JSON.stringify(await one(student(20, { [MONTHS]: 3 })))).toContain("no exemption for students applies, such as");
    const lifting = (cause: string) =>
      MEMBER_FACTS.programs[slug].harmless.filter(({ fact, only_if, lifts_if, lifts = [] }) => !only_if && !lifts_if && lifts.includes(cause) && !/school|college|enrolled/.test(fact)).slice(0, 3).map(({ fact }) => fact);
    // Savings that count only for somebody whom the student rule refuses don't settle an answer that the exemption leaves
    // open, in Colorado neither income over the lower limit. The person's own $0 stays.
    const savings = Object.keys(answers(slug).facts).find((name) => /^(snap_countable_financial_resources|liquid_resource_current_redemption_rate)$/.test(name))!;
    for (const part of [{ [study[0]]: true }, { [trained[0]]: true }, { member_subject_to_and_complying_with_title_iv_work_requirement: true }, { member_weekly_work_hours: 25 }, ...[...otherwise, ...lifting("student_rule")].map((name) => ({ [name]: true }))] as Facts[]) {
      const call = (facts: Facts, more: Facts = {}) => (isPerson(part) ? one(student(20, { ...part, ...more }), facts) : one(student(20, more), { ...part, ...facts }));
      for (const facts of [{ [savings]: 5000 }, ...(slug === "us-ny-snap" ? [] : [{ [EARNED[slug]]: 2000 }]), ...(slug === "us-ca-snap" ? [{ snap_total_monthly_unearned_income: 2000 }] : [])] as Facts[]) expect(["snap_not_determined", "member_cannot_get_snap", ...("member_weekly_work_hours" in part ? ["fact_missing"] : [])], JSON.stringify([part, facts])).toContain((await call(facts)).kind);
      expect(benefitOf(await call({ [savings]: 5000 }, NO_NUMBER)), JSON.stringify(part)).toBe(0);
      // Income over every limit is $0 for anybody.
      if (slug !== "us-co-snap") expect(benefitOf(await call({ [EARNED[slug]]: 9000 })), JSON.stringify(part)).toBe(0);
    }
    const others = [["work_rules", { member_is_us_citizen: true, member_participated_in_snap_et_if_assigned: false }], ["time_limit", { member_is_us_citizen: true, [MONTHS]: 4 }], ["status_rule", { member_is_us_citizen: false }], ["number_rule", { member_is_us_citizen: true, ...NO_NUMBER }]] as Array<[string, Facts]>;
    for (const [cause, own] of others) for (const name of lifting(cause)) {
      const person = { member_age: 40, ...own, ...(isPerson({ [name]: true }) && { [name]: true }) };
      const facts = isPerson({ [name]: true }) ? {} : { [name]: true };
      for (const more of [{}, { [savings]: 5000 }] as Facts[]) expect(["snap_not_determined", "member_cannot_get_snap"], JSON.stringify([name, more])).toContain((await one(person, { ...facts, ...more })).kind);
    }
    // A named fact that nothing lifts keeps the $0.
    const { fact: violation } = MEMBER_FACTS.programs[slug].stops.find(({ fact, value = true }) => value === true && /program_violation|fraud/.test(fact))!;
    const exempt = lifting("time_limit").find((name) => isPerson({ [name]: true }))!;
    expect(benefitOf(await one({ member_age: 40, member_is_us_citizen: true, [MONTHS]: 4, [exempt]: true, ...(isPerson({ [violation]: true }) && { [violation]: true }) }, { [savings]: 5000, ...(!isPerson({ [violation]: true }) && { [violation]: true }) }))).toBe(0);
    // Nobody else's call changes.
    expect(benefitOf(await one({ member_age: 40, student_age: 20, member_is_us_citizen: true }))).toBe(298);
    expect(JSON.stringify(await one({ member_age: 20, member_is_us_citizen: true }))).not.toContain("student_age");
  }, 60_000);

  it("a person living alone gets the rules' answer where the facts themselves lift such a fact", async () => {
    for (const { program, facts, person, benefit, says } of households as unknown as Array<{ program: string; facts: Facts; person: Facts; benefit: number | null; says?: string }>) {
      const result = (await tools.compute.execute!({ program, period: SNAP_TEST_PERIOD, facts: { household_size: 1, ...facts }, members: [{ facts: person }] }, context)) as ShapedResult & { error?: string };
      const about = JSON.stringify([program, facts, person]);
      if (says) expect(result, about).toMatchObject(refusal(program, says));
      else if (benefit === null) expect([typeof result.error, Object.values(SAYS).includes(result.error!)], about).toEqual(["string", false]);
      else expect(benefitOf(result), about).toBe(benefit);
    }
  }, 60_000);

  it.each(slugs)("%s: no other call brings back the amount of a person living alone, and the rules' own $0 stays", async (slug) => {
    const listed = { "us-ny-snap": "household_member_ineligible_to_participate_in_snap", "us-ca-snap": "member_is_fleeing_felon", "us-co-snap": "individual_is_ineligible_for_snap" }[slug]!;
    const call = single(slug, { [listed]: true });
    for (const output of ["snap_benefit", "snap_eligible", "snap_net_income"]) expect(await tools.lookup_value.execute!({ ...call, output }, context), output).toMatchObject(refusal(slug, "cannot_tell"));
    expect(await tools.lookup_value.execute!({ ...call, output: "snap_maximum_allotment" }, context)).toMatchObject({ value: 298 });
    // Too much income: the rules' own $0. Colorado's isn't given.
    const rich = (await tools.compute.execute!(single(slug, { [listed]: true }, { [EARNED[slug]]: 9000 }), context)) as ShapedResult & { kind?: string };
    if (slug === "us-co-snap") expect(rich.kind).toBe("snap_not_determined");
    else expect(benefitOf(rich)).toBe(0);
    // Without the fact the amount doesn't come back in the same answer.
    const inChat = createTools(undefined, [{ role: "user", text: "SNAP? I have no savings and I'm not disabled." }, { role: "assistant", text: `${SNAP_QUESTION} ${STATE_QUESTION} ${CITY_QUESTION}` }, { role: "user", text: "No." }]);
    for (const one of [call, single(slug, {})]) expect(await inChat.compute.execute!(one, context)).toMatchObject(refusal(slug, "cannot_tell"));
  }, 60_000);

  it.each(slugs)("%s: a person living alone gets the rules' own answer", async (slug) => {
    for (const facts of [{ member_age: 40, ...STATED["won't give a Social Security number"] }, { member_age: 40, ...STATED["a refugee without a green card"] }]) {
      const result = await compute(slug, [facts]);
      expect(numericOutput(result, "snap_benefit")).toBe(0);
      expect(numericOutput(await plain(slug, [facts]), "snap_benefit")).toBe(0);
    }
  }, 60_000);
});
