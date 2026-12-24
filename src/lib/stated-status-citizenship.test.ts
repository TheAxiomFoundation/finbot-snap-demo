import { describe, expect, it } from "vitest";

import { engineAvailable, numericOutput } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram, type CatalogProgram } from "./catalog";
import { CITIZEN_OR_NATIONAL_SLOTS, NONCITIZEN_STATUS_SLOTS } from "./noncitizen-status-slots";
import { buildRequest, computeProgram, type BuildOptions, type Facts } from "./request-builder";

// Four SNAP programs (AZ, CA, CO, NY) default member_is_us_citizen to true.
// A stated status turned the citizenship assumption off without replacing it,
// so a refugee there was sent to the rules as a U.S. citizen.
const CITIZEN = "member_is_us_citizen";
const snapPrograms = getCatalog().programs.filter((p) => /-snap$/.test(p.slug));
const personSlots = (program: CatalogProgram) => program.inputs[program.member_entity!];
const catalogDefault = (program: CatalogProgram) => personSlots(program).find((s) => s.name === CITIZEN)!.default;
/** The names that turn the assumption off by themselves, as before this list. */
const NAME_MATCH =
  /citizen|national|alien|refugee|asylee|entrant|amerasian|immigra|lawful|parolee|compact|qualified_alien|qualifying_quarters|lawfully_residing/;
const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}

const build = (slug: string, facts: Facts, members?: Facts[], extra: Partial<BuildOptions> = {}) =>
  buildRequest({ program: getProgram(slug)!, period: "2026-10", facts, members: members?.map((m) => ({ facts: m })), ...extra });
type Built = ReturnType<typeof build>;
/** A slot as sent, citizenship by default: the household instance's copy of member 1, then one
 *  value per member. */
const sent = (built: Built, slot = CITIZEN) => {
  const records = built.request.dataset.inputs.filter((i) => i.name.endsWith(`#input.${slot}`));
  const at = (id: string) => records.find((r) => r.entity_id === id)?.value.value;
  return [at("household:1"), ...Array.from({ length: built.applied.member_count }, (_, i) => at(`person:${i + 1}`))];
};
const citizenNotes = (built: Built) => built.applied.notes.filter((n) => n.startsWith(`Set ${CITIZEN}=`));

describe("a stated noncitizen status without a stated citizenship", () => {
  it("lists only member slots that change what is sent", () => {
    expect(snapPrograms).toHaveLength(11);
    const defaultsTrue = snapPrograms.filter((p) => catalogDefault(p) === true);
    expect(defaultsTrue.map((p) => p.slug)).toEqual(["us-az-snap", "us-ca-snap", "us-co-snap", "us-ny-snap"]);
    const isBool = (programs: CatalogProgram[], name: string) =>
      programs.some((p) => personSlots(p).some((s) => s.name === name && s.dtype === "bool"));
    for (const name of NONCITIZEN_STATUS_SLOTS) {
      expect(isBool(NAME_MATCH.test(name) ? defaultsTrue : snapPrograms, name), name).toBe(true);
    }
    for (const name of CITIZEN_OR_NATIONAL_SLOTS) expect(isBool(snapPrograms, name), name).toBe(true);
  });

  for (const program of snapPrograms) {
    it.each(["member_is_refugee", "member_is_asylee", "member_is_lawful_permanent_resident"])(
      `${program.slug} sends citizenship false for %s alone`,
      (status) => {
        for (const built of [build(program.slug, {}, [{ [status]: true }]), build(program.slug, { [status]: true })]) {
          expect(sent(built)).toEqual([false, false]);
          expect(built.applied.assumed_facts).toBeUndefined();
          expect(citizenNotes(built)).toEqual([expect.stringContaining(`${CITIZEN}=false for member(s) 1:`)]);
        }
      }
    );
  }

  it("sends false for every listed status, in every program that has the slot", () => {
    for (const program of snapPrograms) {
      for (const { name } of personSlots(program).filter((s) => NONCITIZEN_STATUS_SLOTS.has(s.name))) {
        const built = build(program.slug, {}, [{ [name]: true }]);
        expect(sent(built), `${program.slug} ${name}`).toEqual([false, false]);
        // An auxiliary slot that changed what was sent isn't called ignored.
        expect(built.applied.notes.filter((n) => n.includes("targets an auxiliary slot")), name).toEqual([]);
      }
    }
  });

  // Reviewed by hand, so these don't follow whatever the list says.
  it("knows each kind of current status", () => {
    for (const [slug, name] of [
      ["us-ny-snap", "member_has_deportation_or_removal_withheld"],
      ["us-ny-snap", "member_is_paroled_into_united_states_for_at_least_one_year"],
      ["us-ny-snap", "member_is_hhs_certified_severe_trafficking_victim"],
      ["us-ny-snap", "member_is_cuban_or_haitian_entrant"],
      ["us-az-snap", "participant_is_undocumented_noncitizen"],
      ["us-ca-snap", "person_is_noncitizen"],
      ["us-co-snap", "individual_granted_temporary_protection_status"],
      ["us-sc-snap", "granted_asylum_under_ina_208_b"],
      ["us-nc-snap", "granted_political_asylum"],
      ["us-nc-snap", "person_has_deferred_action_for_childhood_arrivals"],
      ["us-nc-snap", "has_deferred_enforced_departure"],
    ]) {
      expect(sent(build(slug, {}, [{ [name]: true }])), name).toEqual([false, false]);
    }
  });

  it("sends what main sends for facts that fit a citizen, a national, the past or a document", () => {
    for (const name of [
      "tourist",
      "diplomat",
      "is_special_agricultural_worker",
      "is_under_order_of_supervision",
      "member_is_child_of_sponsored_alien",
      "member_is_us_noncitizen_national",
      "member_is_trafficking_victim_or_qualifying_family_member",
      "member_received_derivative_t_visa",
      "adjusted_status_to_lpr",
      "person_adjusted_to_lpr_after_status_without_additional_condition",
      "received_uscis_permanent_resident_card",
      "has_unexpired_permanent_resident_card_i_551",
      "person_has_i_797_notice_showing_lpr_status",
      "trafficking_victim_certification_or_eligibility_letter_present",
      "person_was_granted_withholding_of_deportation_or_removal",
      "deportation_or_removal_withheld_under_ina",
      "person_paroled_into_united_states_for_at_least_one_year",
      "person_has_short_term_visa",
      "person_temporarily_admitted_to_united_states",
      "student_entered_us_temporarily_with_no_intention_of_abandoning_foreign_residence",
      ...CITIZEN_OR_NATIONAL_SLOTS,
    ]) {
      const having = snapPrograms.filter((p) => personSlots(p).some((s) => s.name === name));
      expect(having.length, name).toBeGreaterThan(0);
      for (const program of having) {
        const built = build(program.slug, {}, [{ [name]: true }]);
        const expected = NAME_MATCH.test(name) ? catalogDefault(program) : true;
        expect(sent(built), `${program.slug} ${name}`).toEqual([expected, expected]);
        expect(citizenNotes(built), name).toEqual([]);
      }
    }
  });

  it("reads 1 and \"true\" as the engine does, and 0 and \"false\" as no", () => {
    for (const { slug } of snapPrograms) {
      for (const yes of [1, "true", "True"]) {
        const built = build(slug, {}, [{ member_is_refugee: yes }]);
        expect([...sent(built), ...sent(built, "member_is_refugee")], slug).toEqual([false, false, true, true]);
        expect(citizenNotes(built), slug).toHaveLength(1);
        expect(citizenNotes(build(slug, {}, [{ member_is_refugee: true, sponsored_alien_has_gained_united_states_citizenship: yes }])), slug).toEqual([]);
      }
      for (const no of [0, "false", "0"]) {
        const built = build(slug, {}, [{ member_is_refugee: no }]);
        expect(sent(built)[1], slug).toBe(catalogDefault(getProgram(slug)!));
        expect(citizenNotes(built), slug).toEqual([]);
      }
    }
  });

  it("sends a stated citizenship as stated, from the member or the top level", () => {
    for (const { slug } of snapPrograms) {
      for (const value of [true, false]) {
        for (const built of [
          build(slug, {}, [{ member_is_refugee: true, [CITIZEN]: value }]),
          build(slug, { [CITIZEN]: value }, [{ member_is_refugee: true }]),
          build(slug, { member_is_refugee: true }, [{ [CITIZEN]: value }]),
          build(slug, { [CITIZEN]: !value }, [{ member_is_refugee: true, [CITIZEN]: value }]),
        ]) {
          expect(sent(built), slug).toEqual([value, value]);
          expect(citizenNotes(built), slug).toEqual([]);
        }
      }
    }
  });

  it("goes member by member in mixed and synthesized households", () => {
    for (const program of snapPrograms) {
      const { slug } = program;
      const mixed = build(slug, {}, [{ member_age: 30 }, { member_is_asylee: true }, { member_age: 5 }]);
      expect(sent(mixed), slug).toEqual([true, true, false, true]);
      expect(mixed.applied.assumed_facts?.[0].members, slug).toEqual([1, 3]);
      expect(citizenNotes(mixed)[0], slug).toContain("member(s) 2:");
      // A synthesized household's top-level status is recorded on member 1
      // only, so only member 1 is sent as a noncitizen.
      const synthesized = build(slug, { household_size: 3, member_is_refugee: true });
      const rest = catalogDefault(program);
      expect(sent(synthesized, "member_is_refugee"), slug).toEqual([true, true, false, false]);
      expect(sent(synthesized), slug).toEqual([false, false, rest, rest]);
      expect(citizenNotes(synthesized)[0], slug).toContain("member(s) 1:");
      const shared = build(slug, { member_is_refugee: true }, [{ [CITIZEN]: true }, {}, { member_is_refugee: false }]);
      expect(sent(shared), slug).toEqual([true, true, false, catalogDefault(program)]);
    }
    // The pattern misses parole, so members 2 and up keep the assumption.
    const parole = { member_is_paroled_into_united_states_for_at_least_one_year: true };
    const paroled = build("us-fl-snap", { household_size: 3, ...parole });
    expect(sent(paroled)).toEqual([false, false, true, true]);
    expect(paroled.applied.assumed_facts?.[0].members).toEqual([2, 3]);
    expect(sent(build("us-ny-snap", { ...parole }, [{}, {}]))).toEqual([false, false, false]);
  });

  it("weighs citizenship stated through another slot, the member's own facts first", () => {
    for (const slug of ["us-al-snap", "us-ma-snap", "us-nc-snap", "us-sc-snap"]) {
      expect(sent(build(slug, { person_is_us_citizen: true }, [{ member_is_refugee: true }])), slug).toEqual([false, false]);
    }
    const refugee = { member_is_refugee: true };
    expect([...CITIZEN_OR_NATIONAL_SLOTS]).toEqual(expect.arrayContaining([
      "person_is_us_citizen", // AL, MA, NC, SC
      "person_is_united_states_citizen", // CO
      "person_is_noncitizen_national", // CO
      "person_is_citizen_of_united_states", // SC
      "person_is_naturalized_us_citizen", // NC
      "certificate_of_naturalization_n_550_or_n_570", // NC
      "sponsored_alien_has_gained_united_states_citizenship", // every program
    ]));
    for (const name of CITIZEN_OR_NATIONAL_SLOTS) {
      for (const program of snapPrograms.filter((p) => personSlots(p).some((s) => s.name === name))) {
        const { slug } = program;
        const kept = catalogDefault(program);
        const own = build(slug, {}, [{ ...refugee, [name]: true }]);
        for (const built of [own, build(slug, refugee, [{ [name]: true }]), build(slug, { ...refugee, [name]: true })]) {
          expect(sent(built), `${slug} ${name}`).toEqual([kept, kept]);
          expect(citizenNotes(built), `${slug} ${name}`).toEqual([]);
        }
        expect(sent(build(slug, { [name]: true }, [refugee])), `${slug} ${name}`).toEqual([false, false]);
      }
    }
  });

  it("notes it on a lookup only when the output reads citizenship", () => {
    const lookup = (output: string) =>
      build("us-nc-snap", {}, [{ granted_political_asylum: true }], { outputsOverride: [output] }).applied.notes.join("\n");
    const allotment = lookup("snap_regular_month_allotment");
    expect(allotment).toContain(`Set ${CITIZEN}=false`);
    expect(allotment).not.toContain("targets an auxiliary slot");
    expect(lookup("snap_gross_income_limit_130_percent_fpl_48_states_dc")).not.toContain(CITIZEN);
  });

  it("calls a status ignored exactly when it changed nothing", () => {
    const limit = "snap_gross_income_limit_130_percent_fpl_48_states_dc";
    const asylum = { granted_political_asylum: true };
    const naturalized = { certificate_of_naturalization_n_550_or_n_570: true };
    const cases: Array<[Built, boolean]> = [
      [build("us-nc-snap", {}, [asylum]), false],
      [build("us-nc-snap", {}, [{ ...asylum, ...naturalized }]), true],
      [build("us-nc-snap", asylum, [{ [CITIZEN]: true }, { [CITIZEN]: true }]), true],
      [build("us-nc-snap", {}, [{ ...asylum, [CITIZEN]: true }, { member_is_refugee: true }]), true],
      [build("us-nc-snap", {}, [asylum], { outputsOverride: [limit] }), true],
      [build("us-nc-snap", {}, [asylum], { outputsOverride: [limit], memberChecks: ["snap_member_eligible"] }), false],
    ];
    for (const [built, ignored] of cases) {
      const about = built.applied.notes.filter((n) => n.includes("granted_political_asylum"));
      expect(about).toEqual(ignored ? [expect.stringContaining("targets an auxiliary slot")] : []);
    }
    expect(citizenNotes(cases[5][0])).toHaveLength(1);
  });

  // Children of sponsored noncitizens, nationals, denials, household-level
  // facts and the rest send what they did before the list: the catalog
  // default when the name matches the pattern, else the assumption.
  it("changes nothing for any other matching slot, or a listed one stated false", () => {
    for (const program of snapPrograms) {
      const memberNames = new Set(personSlots(program).map((s) => s.name));
      const slots = new Map(Object.values(program.inputs).flat().map((s) => [s.name, s]));
      for (const { name, dtype } of slots.values()) {
        const listed = NONCITIZEN_STATUS_SLOTS.has(name);
        const matches = NAME_MATCH.test(name);
        if (name === CITIZEN || !(listed || matches)) continue;
        for (const value of dtype !== "bool" ? [1] : listed ? [false] : [true, false]) {
          const facts = { [name]: value };
          const built = memberNames.has(name) ? build(program.slug, {}, [facts]) : build(program.slug, facts);
          const expected = matches ? catalogDefault(program) : true;
          expect(sent(built), `${program.slug} ${name}=${value}`).toEqual([expected, expected]);
          expect(citizenNotes(built), name).toEqual([]);
          expect(built.applied.assumed_facts === undefined, name).toBe(matches);
        }
      }
    }
  }, 60_000);
});

describe.skipIf(!hasEngine)("real-engine SNAP answers", () => {
  it.each<[string, Facts, number]>([
    ["us-ca-snap", { member_is_refugee: true }, 0],
    ["us-co-snap", { member_is_refugee: true }, 0],
    ["us-ny-snap", { member_is_refugee: true }, 0],
    ["us-ny-snap", { member_is_child_of_sponsored_alien: true }, 298],
    ["us-co-snap", { person_is_noncitizen_national: true, person_is_non_citizen: true }, 298],
    ["us-ca-snap", { alien_status_documentation_missing_or_unwilling: false }, 298],
    ["us-co-snap", { sponsored_noncitizen_household: true }, 298],
    ["us-ny-snap", { member_is_refugee: false }, 298],
  ])("%s with %j pays $%d", async (slug, facts, benefit) => {
    const program = getProgram(slug)!;
    const result = await computeProgram({ program, period: "2026-10", facts: { household_size: 1, ...facts } });
    expect(numericOutput(result, "snap_benefit")).toBe(benefit);
  }, 30_000);
});
