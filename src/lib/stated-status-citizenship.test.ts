import { describe, expect, it } from "vitest";

import { getCatalog, getProgram } from "./catalog";
import { buildRequest, type BuildOptions, type Facts } from "./request-builder";

// Four SNAP programs (AZ, CA, CO, NY) default member_is_us_citizen to true.
// A stated status turned the citizenship assumption off without replacing it,
// so a refugee there was sent to the rules as a U.S. citizen.
const CITIZEN = "member_is_us_citizen";
const snapPrograms = getCatalog().programs.filter((p) => /-snap$/.test(p.slug));
const STATUSES = ["member_is_refugee", "member_is_asylee", "member_is_lawful_permanent_resident"];

const build = (slug: string, facts: Facts, members?: Facts[], extra: Partial<BuildOptions> = {}) =>
  buildRequest({ program: getProgram(slug)!, period: "2026-10", facts, members: members?.map((m) => ({ facts: m })), ...extra });
/** Citizenship as sent, by the entity instance it was recorded on. */
const sent = (built: ReturnType<typeof build>) =>
  Object.fromEntries(
    built.request.dataset.inputs
      .filter((i) => i.name.endsWith(`#input.${CITIZEN}`))
      .map((i) => [i.entity_id, (i.value as { value: unknown }).value])
  );
/** Citizenship as sent, one value per member. */
const byMember = (built: ReturnType<typeof build>) => {
  const values = sent(built);
  return Array.from({ length: built.applied.member_count }, (_, i) => values[`person:${i + 1}`]);
};
const citizenNotes = (built: ReturnType<typeof build>) => built.applied.notes.filter((n) => n.startsWith(`Set ${CITIZEN}=`));

describe("a stated immigration status without a stated citizenship", () => {
  it("covers all eleven SNAP programs, with both catalog defaults", () => {
    expect(snapPrograms).toHaveLength(11);
    const defaults = snapPrograms.map((p) => p.inputs[p.member_entity!].find((s) => s.name === CITIZEN)?.default);
    expect(new Set(defaults)).toEqual(new Set([true, false]));
  });

  for (const program of snapPrograms) {
    it.each(STATUSES)(`${program.slug} sends citizenship false for %s alone`, (status) => {
      for (const built of [build(program.slug, {}, [{ [status]: true }]), build(program.slug, { [status]: true })]) {
        // Every record, the household instance's copy of member 1 included.
        expect(new Set(Object.values(sent(built)))).toEqual(new Set([false]));
        expect(Object.keys(sent(built)).length).toBeGreaterThan(1);
        expect(built.applied.assumed_facts).toBeUndefined();
        expect(citizenNotes(built)).toEqual([expect.stringContaining(`${CITIZEN}=false for member(s) 1:`)]);
      }
    });
  }

  it("sends a stated citizenship as stated, from the member or the top level", () => {
    for (const { slug } of snapPrograms) {
      for (const value of [true, false]) {
        const cases = [
          build(slug, {}, [{ member_is_refugee: true, [CITIZEN]: value }]),
          build(slug, { [CITIZEN]: value }, [{ member_is_refugee: true }]),
          build(slug, { member_is_refugee: true }, [{ [CITIZEN]: value }]),
          build(slug, { [CITIZEN]: !value }, [{ member_is_refugee: true, [CITIZEN]: value }]),
          build(slug, { [CITIZEN]: value, member_is_refugee: true }),
        ];
        for (const built of cases) {
          expect(new Set(Object.values(sent(built))), slug).toEqual(new Set([value]));
          expect(citizenNotes(built), slug).toEqual([]);
        }
      }
    }
  });

  it("treats only the member with the status as a noncitizen in a mixed household", () => {
    for (const { slug } of snapPrograms) {
      const built = build(slug, {}, [{ member_age: 30 }, { member_is_asylee: true }, { member_age: 5 }]);
      expect(byMember(built), slug).toEqual([true, false, true]);
      expect(built.applied.assumed_facts, slug).toEqual([
        expect.objectContaining({ slot: CITIZEN, value: true, members: [1, 3] }),
      ]);
      expect(citizenNotes(built)[0], slug).toContain("member(s) 2:");
      // The household instance mirrors member 1, whoever else has a status.
      for (const [first, second, value] of [["member_age", "member_is_asylee", true], ["member_is_asylee", "member_age", false]] as const) {
        const values = sent(build(slug, {}, [{ [first]: first === "member_age" ? 30 : true }, { [second]: second === "member_age" ? 30 : true }]));
        const household = Object.entries(values).filter(([id]) => !id.startsWith("person:"));
        expect(household.length, slug).toBeGreaterThan(0);
        for (const [, v] of household) expect(v, slug).toBe(value);
      }
    }
  });

  it("carries top-level facts to synthesized members", () => {
    for (const { slug } of snapPrograms) {
      expect(byMember(build(slug, { household_size: 3, member_is_refugee: true })), slug).toEqual([false, false, false]);
      for (const value of [true, false]) {
        const built = build(slug, { household_size: 3, [CITIZEN]: value });
        expect(byMember(built), slug).toEqual([value, value, value]);
        expect(citizenNotes(built)[0], slug).toContain(`${CITIZEN}=${value} for member(s) 2, 3:`);
      }
    }
  });

  it("sends a U.S. noncitizen national as not a citizen, with the national fact kept", () => {
    const built = build("us-ny-snap", {}, [{ member_is_us_noncitizen_national: true }]);
    expect(byMember(built)).toEqual([false]);
    expect(built.request.dataset.inputs).toContainEqual(
      expect.objectContaining({ name: expect.stringMatching(/member_is_us_noncitizen_national$/), entity_id: "person:1", value: expect.objectContaining({ value: true }) })
    );
  });

  // "Not a refugee, not a permanent resident" is how an undocumented member
  // is stated, so a denied status can't bring the citizen assumption back.
  it("does not send a citizen for a status stated false, or for qualifying quarters", () => {
    for (const { slug } of snapPrograms) {
      for (const facts of [{ member_is_refugee: false }, { member_is_lawful_permanent_resident: false }, { member_qualifying_quarters: 12 }] as Facts[]) {
        const built = build(slug, {}, [facts]);
        expect(byMember(built), slug).toEqual([false]);
        expect(citizenNotes(built), slug).toHaveLength(1);
      }
    }
  });

  it("keeps the citizen assumption for facts that say nothing about a status", () => {
    const cases: Array<[string, Facts]> = [
      ["us-sc-snap", { person_serves_in_national_guard: true }],
      ["us-sc-snap", { payment_is_food_assistance_under_national_school_lunch_act: true }],
      ["us-nc-snap", { payment_is_national_flood_insurance_program_payment: true }],
      ["us-sc-snap", { payment_is_disaster_relief_employment_income_from_wioa_national_emergency_grant: true }],
      ["us-nc-snap", { indian_holds_trust_interests_in_california_public_domain_national_forest_or_reservation_allotments: true }],
      ["us-ny-snap", { state_agency_proportion_of_total_value_of_national_allotments_issued_for_fiscal_year: 0.1 }],
      ["us-ny-snap", { state_agency_included_in_national_performance_measure_calculation: true }],
      ["us-co-snap", { employer_discriminated_based_on_age_race_sex_color_handicap_religion_national_origin_or_political_beliefs: true }],
      ["us-nc-snap", { senior_citizen_discount_given_by_pharmacy: true }],
      // Denies that anyone is a noncitizen.
      ["us-ny-snap", { person_is_alien: false }],
      ["us-ca-snap", { person_is_noncitizen: false }],
      ["us-ca-snap", { household_has_noncitizen_applicant: false }],
      ["us-co-snap", { sponsored_noncitizen_household: false }],
    ];
    for (const [slug, facts] of cases) {
      const built = build(slug, facts);
      const at = Object.keys(facts)[0];
      expect(byMember(built), at).toEqual([true]);
      expect(built.applied.assumed_facts?.map((a) => a.slot), at).toEqual([CITIZEN]);
    }
    expect(byMember(build("us-ny-snap", {}, [{ person_is_alien: false, member_is_refugee: true }]))).toEqual([false]);
    expect(byMember(build("us-ny-snap", {}, [{ person_is_alien: true }]))).toEqual([false]);
    expect(byMember(build("us-nc-snap", {}, [{ person_is_certain_afghan_national_granted_parole_in_referenced_window: true }]))).toEqual([false]);
  });

  it("reads citizenship stated through another slot", () => {
    for (const [slug, slot] of [
      ["us-co-snap", "person_is_united_states_citizen"],
      ["us-ma-snap", "person_is_us_citizen"],
      ["us-sc-snap", "person_is_citizen_of_united_states"],
      ["us-nc-snap", "person_is_naturalized_us_citizen"],
    ]) {
      expect(byMember(build(slug, {}, [{ [slot]: true }])), slot).toEqual([true]);
      expect(byMember(build(slug, {}, [{ [slot]: false }])), slot).toEqual([false]);
      expect(byMember(build(slug, {}, [{ [slot]: true, [CITIZEN]: false }])), slot).toEqual([false]);
    }
  });

  it("applies on a lookup, and notes it only when the output reads citizenship", () => {
    const lookup = (output: string) =>
      build("us-ny-snap", {}, [{ member_is_refugee: true }], { outputsOverride: [output] });
    const allotment = lookup("snap_regular_month_allotment");
    expect(byMember(allotment)).toEqual([false]);
    expect(citizenNotes(allotment)).toHaveLength(1);
    expect(citizenNotes(lookup("snap_gross_income_limit_130_percent_fpl_48_states_dc"))).toEqual([]);
  });

  it("leaves programs outside SNAP alone", () => {
    for (const program of getCatalog().programs.filter((p) => !/-snap$/.test(p.slug))) {
      expect(citizenNotes(buildRequest({ program, facts: {} })), program.slug).toEqual([]);
    }
    const { [CITIZEN]: _, ...rest } = Object.fromEntries(getProgram("us-ny-snap")!.inputs.Person.map((s) => [s.name, s]));
    const ny = getProgram("us-ny-snap")!;
    const without = { ...ny, inputs: { ...ny.inputs, Person: Object.values(rest) } };
    const built = buildRequest({ program: without, period: "2026-10", members: [{ facts: { member_is_refugee: true } }] });
    expect(sent(built)).toEqual({});
    expect(citizenNotes(built)).toEqual([]);
  });
});
