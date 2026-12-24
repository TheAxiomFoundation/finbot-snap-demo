import { describe, expect, it } from "vitest";

import { engineAvailable, numericOutput } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram, type CatalogProgram } from "./catalog";
import { NONCITIZEN_STATUS_SLOTS, OWN_CITIZENSHIP_SLOTS } from "./noncitizen-status-slots";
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
/** Citizenship as sent: the household instance's copy of member 1, then one
 *  value per member. */
const sent = (built: Built) => {
  const records = built.request.dataset.inputs.filter((i) => i.name.endsWith(`#input.${CITIZEN}`));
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
    for (const name of OWN_CITIZENSHIP_SLOTS) expect(isBool(defaultsTrue, name), name).toBe(true);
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

  it("lists the statuses whose names the pattern misses", () => {
    for (const name of [
      "member_has_deportation_or_removal_withheld",
      "member_is_paroled_into_united_states_for_at_least_one_year",
      "member_is_hhs_certified_severe_trafficking_victim",
      "granted_asylum_under_ina_208_b",
      "granted_political_asylum",
    ]) {
      expect(NONCITIZEN_STATUS_SLOTS.has(name) && !NAME_MATCH.test(name), name).toBe(true);
    }
  });

  it("leaves out names that fit a citizen or national, or a whole household", () => {
    for (const name of [
      "member_is_child_of_sponsored_alien",
      "member_is_us_noncitizen_national",
      "person_is_noncitizen_national",
      "citizenship_or_non_citizenship_status_criterion_met",
      "member_was_honorably_discharged_for_reason_other_than_alien_status",
      "sponsored_noncitizen_household",
      "household_has_noncitizen_applicant",
      ...OWN_CITIZENSHIP_SLOTS,
    ]) {
      expect(NONCITIZEN_STATUS_SLOTS.has(name), name).toBe(false);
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
      expect(sent(build(slug, { household_size: 3, member_is_refugee: true })), slug).toEqual([false, false, false, false]);
      const shared = build(slug, { member_is_refugee: true }, [{ [CITIZEN]: true }, {}, { member_is_refugee: false }]);
      expect(sent(shared), slug).toEqual([true, true, false, catalogDefault(program)]);
    }
    expect(sent(build("us-ny-snap", { household_size: 2, [CITIZEN]: true, member_is_refugee: true }))).toEqual([true, true, true]);
  });

  it("weighs citizenship stated through another slot, the member's own facts first", () => {
    for (const slug of ["us-al-snap", "us-ma-snap", "us-nc-snap", "us-sc-snap"]) {
      expect(sent(build(slug, { person_is_us_citizen: true }, [{ member_is_refugee: true }])), slug).toEqual([false, false]);
    }
    const refugee = { member_is_refugee: true };
    for (const name of OWN_CITIZENSHIP_SLOTS) {
      expect(sent(build("us-co-snap", { [name]: true }, [refugee, {}])), name).toEqual([false, false, true]);
      expect(sent(build("us-co-snap", refugee, [{ [name]: true }])), name).toEqual([true, true]);
      expect(sent(build("us-co-snap", {}, [{ ...refugee, [name]: true }])), name).toEqual([true, true]);
      expect(sent(build("us-co-snap", { ...refugee, [name]: true })), name).toEqual([true, true]);
    }
  });

  it("notes it on a lookup only when the output reads citizenship", () => {
    const lookup = (output: string) => build("us-ny-snap", {}, [{ member_is_refugee: true }], { outputsOverride: [output] });
    expect(citizenNotes(lookup("snap_regular_month_allotment"))).toHaveLength(1);
    expect(citizenNotes(lookup("snap_gross_income_limit_130_percent_fpl_48_states_dc"))).toEqual([]);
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
    ["us-co-snap", { person_is_noncitizen_national: true }, 298],
    ["us-ca-snap", { alien_status_documentation_missing_or_unwilling: false }, 298],
    ["us-co-snap", { sponsored_noncitizen_household: true }, 298],
    ["us-ny-snap", { member_is_refugee: false }, 298],
  ])("%s with %j pays $%d", async (slug, facts, benefit) => {
    const program = getProgram(slug)!;
    const result = await computeProgram({ program, period: "2026-10", facts: { household_size: 1, ...facts } });
    expect(numericOutput(result, "snap_benefit")).toBe(benefit);
  }, 30_000);
});
