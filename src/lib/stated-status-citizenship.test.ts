import { describe, expect, it } from "vitest";

import { engineAvailable, memberCheck, numericOutput } from "../../scripts/snap-scenarios";
import { getCatalog, getProgram, type CatalogProgram } from "./catalog";
import { NONCITIZEN_STATUS_SLOTS, OWN_CITIZENSHIP_SLOTS } from "./noncitizen-status-slots";
import { buildRequest, computeProgram, type BuildOptions, type Facts } from "./request-builder";

// Four SNAP programs (AZ, CA, CO, NY) default member_is_us_citizen to true.
// A stated status turned the citizenship assumption off without replacing it,
// so a refugee there was sent to the rules as a U.S. citizen.
const CITIZEN = "member_is_us_citizen";
const snapPrograms = getCatalog().programs.filter((p) => /-snap$/.test(p.slug));
const STATUSES = ["member_is_refugee", "member_is_asylee", "member_is_lawful_permanent_resident"];
const personSlots = (program: CatalogProgram) => program.inputs[program.member_entity!];
const catalogDefault = (program: CatalogProgram) => personSlots(program).find((s) => s.name === CITIZEN)!.default;
/** The names that turned the assumption off before statuses were listed. */
const NAME_MATCH =
  /citizen|national|alien|refugee|asylee|entrant|amerasian|immigra|lawful|parolee|compact|qualified_alien|qualifying_quarters|lawfully_residing/;
const hasEngine = engineAvailable();
if (process.env.REQUIRE_ENGINE === "1" && !hasEngine) {
  throw new Error("REQUIRE_ENGINE=1 but no hosted or local engine is available");
}

const build = (slug: string, facts: Facts, members?: Facts[], extra: Partial<BuildOptions> = {}) =>
  buildRequest({ program: getProgram(slug)!, period: "2026-10", facts, members: members?.map((m) => ({ facts: m })), ...extra });
type Built = ReturnType<typeof build>;
/** Citizenship as sent, by the entity instance it was recorded on. */
const sent = (built: Built) =>
  Object.fromEntries(
    built.request.dataset.inputs
      .filter((i) => i.name.endsWith(`#input.${CITIZEN}`))
      .map((i) => [i.entity_id, (i.value as { value: unknown }).value])
  );
/** Citizenship as sent, one value per member. */
const byMember = (built: Built) => {
  const values = sent(built);
  return Array.from({ length: built.applied.member_count }, (_, i) => values[`person:${i + 1}`]);
};
const citizenNotes = (built: Built) => built.applied.notes.filter((n) => n.startsWith(`Set ${CITIZEN}=`));
/** Every record of citizenship is `value`, and no false was disclosed. */
const unchanged = (built: Built, value: unknown, assumed: boolean, at: string) => {
  const records = Object.values(sent(built));
  if (records.length < 2 || records.some((v) => v !== value)) expect(records, at).toEqual(records.map(() => value));
  if (citizenNotes(built).length > 0) expect(citizenNotes(built), at).toEqual([]);
  if ((built.applied.assumed_facts?.[0]?.slot === CITIZEN) !== assumed) expect(built.applied.assumed_facts, at).toBe(assumed);
};

describe("the reviewed slot lists", () => {
  it("name true/false member slots that a SNAP program has", () => {
    const slots = new Map(snapPrograms.flatMap((p) => personSlots(p).map((s) => [s.name, s.dtype] as const)));
    for (const name of [...NONCITIZEN_STATUS_SLOTS, ...OWN_CITIZENSHIP_SLOTS]) expect(slots.get(name), name).toBe("bool");
    expect([...NONCITIZEN_STATUS_SLOTS].filter((name) => OWN_CITIZENSHIP_SLOTS.has(name))).toEqual([]);
  });
});

describe("a stated immigration status without a stated citizenship", () => {
  it("covers all eleven SNAP programs, with both catalog defaults", () => {
    expect(snapPrograms).toHaveLength(11);
    expect(new Set(snapPrograms.map(catalogDefault))).toEqual(new Set([true, false]));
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

  it("sends false for every listed status, in every program that has the slot", () => {
    for (const program of snapPrograms) {
      for (const { name } of personSlots(program).filter((s) => NONCITIZEN_STATUS_SLOTS.has(s.name))) {
        const built = build(program.slug, {}, [{ [name]: true }]);
        expect(byMember(built), `${program.slug} ${name}`).toEqual([false]);
        expect(citizenNotes(built), `${program.slug} ${name}`).toHaveLength(1);
      }
    }
  });

  it("covers the statuses whose names the old pattern missed", () => {
    for (const [slug, slot] of [
      ["us-ny-snap", "member_has_deportation_or_removal_withheld"],
      ["us-ny-snap", "member_is_paroled_into_united_states_for_at_least_one_year"],
      ["us-ny-snap", "member_is_hhs_certified_severe_trafficking_victim"],
      ["us-sc-snap", "granted_asylum_under_ina_208_b"],
      ["us-nc-snap", "granted_political_asylum"],
    ]) {
      const built = build(slug, {}, [{ [slot]: true }]);
      expect(byMember(built), slot).toEqual([false]);
      expect(built.applied.assumed_facts, slot).toBeUndefined();
      // The slot feeds no rule itself, but it did change what was sent.
      expect(built.applied.notes.some((n) => n.startsWith("WARNING") && n.includes(slot)), slot).toBe(false);
    }
  });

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
      expect(Object.entries(sent(built)).filter(([id]) => !id.startsWith("person:")).map(([, v]) => v), slug).toContain(true);
    }
  });

  it("applies a top-level status to synthesized members and to members who don't say otherwise", () => {
    for (const { slug } of snapPrograms) {
      expect(byMember(build(slug, { household_size: 3, member_is_refugee: true })), slug).toEqual([false, false, false]);
      const built = build(slug, { member_is_refugee: true }, [{ [CITIZEN]: true }, {}, { member_is_refugee: false }]);
      expect(byMember(built), slug).toEqual([true, false, catalogDefault(getProgram(slug)!)]);
      expect(citizenNotes(built)[0], slug).toContain("member(s) 2:");
    }
    // Citizenship stated true at the top level stands for synthesized members
    // too: past the first they keep the catalog default, as without a status.
    expect(byMember(build("us-ny-snap", { household_size: 2, [CITIZEN]: true, member_is_refugee: true }))).toEqual([true, true]);
  });

  it("lets a member's own facts outrank a top-level citizenship slot", () => {
    for (const slug of ["us-al-snap", "us-ma-snap", "us-nc-snap", "us-sc-snap"]) {
      expect(byMember(build(slug, { person_is_us_citizen: true }, [{ member_is_refugee: true }])), slug).toEqual([false]);
    }
    const own = "person_is_united_states_citizen";
    expect(byMember(build("us-co-snap", { [own]: true }, [{ member_is_refugee: true }, {}]))).toEqual([false, true]);
    // Someone who became a citizen, or says so in either place, keeps it.
    expect(byMember(build("us-co-snap", { member_is_refugee: true }, [{ [own]: true }]))).toEqual([true]);
    expect(byMember(build("us-co-snap", { [own]: true, member_is_refugee: true }))).toEqual([true]);
    expect(byMember(build("us-ny-snap", {}, [{ member_is_lawful_permanent_resident: true, sponsored_alien_has_gained_united_states_citizenship: true }]))).toEqual([true]);
    expect(byMember(build("us-co-snap", {}, [{ [own]: false, member_is_refugee: true }]))).toEqual([false]);
  });

  it("applies on a lookup, and notes it only when the output reads citizenship", () => {
    const lookup = (output: string) =>
      build("us-ny-snap", {}, [{ member_is_refugee: true }], { outputsOverride: [output] });
    const allotment = lookup("snap_regular_month_allotment");
    expect(byMember(allotment)).toEqual([false]);
    expect(citizenNotes(allotment)).toHaveLength(1);
    expect(citizenNotes(lookup("snap_gross_income_limit_130_percent_fpl_48_states_dc"))).toEqual([]);
  });

  it("does nothing in a program without the citizenship slot", () => {
    const ny = getProgram("us-ny-snap")!;
    const program = { ...ny, inputs: { ...ny.inputs, Person: ny.inputs.Person.filter((s) => s.name !== CITIZEN) } };
    const built = buildRequest({ program, period: "2026-10", members: [{ facts: { member_is_refugee: true } }] });
    expect(sent(built)).toEqual({});
    expect(citizenNotes(built)).toEqual([]);
  });
});

// Everything but a listed status stated true sends what it always did: the
// catalog default when the name matches the old pattern, else the assumption.
describe("facts that aren't a stated noncitizen status", () => {
  it("leaves review round 1's facts at the catalog default", () => {
    const cases: Array<[string, boolean]> = [
      ["member_is_child_of_sponsored_alien", true],
      ["person_is_noncitizen_national", true],
      ["member_is_us_noncitizen_national", true],
      ["sponsored_alien_has_gained_united_states_citizenship", true],
      ["sponsored_non_citizen_has_obtained_citizenship", true],
      ["citizenship_or_non_citizenship_status_criterion_met", true],
      ["member_was_honorably_discharged_for_reason_other_than_alien_status", true],
      ["alien_status_documentation_missing_or_unwilling", false],
      ["undocumented_non_citizen", false],
      ["individual_is_ineligible_non_citizen", false],
      ["household_member_determined_present_in_violation_of_immigration_and_nationality_act", false],
      ["member_is_refugee", false],
      ["sponsored_noncitizen_household", true],
      ["household_has_noncitizen_applicant", true],
    ];
    for (const [name, value] of cases) {
      const having = snapPrograms.filter((p) => Object.values(p.inputs).some((slots) => slots.some((s) => s.name === name)));
      expect(having.some((p) => catalogDefault(p) === true), name).toBe(true);
      for (const program of having) unchanged(build(program.slug, { [name]: value }), catalogDefault(program), false, `${program.slug} ${name}`);
    }
  });

  it("leaves every other matching slot, and every listed one stated false, unchanged", () => {
    let checked = 0;
    for (const program of snapPrograms) {
      const memberNames = new Set(personSlots(program).map((s) => s.name));
      const slots = new Map(Object.values(program.inputs).flat().map((s) => [s.name, s]));
      for (const slot of slots.values()) {
        const listed = NONCITIZEN_STATUS_SLOTS.has(slot.name);
        if (slot.name === CITIZEN || !(listed || NAME_MATCH.test(slot.name))) continue;
        const values = slot.dtype !== "bool" ? [1] : listed ? [false] : [true, false];
        const named = NAME_MATCH.test(slot.name);
        for (const value of values) {
          const facts = { [slot.name]: value };
          const built = memberNames.has(slot.name) ? build(program.slug, {}, [facts]) : build(program.slug, facts);
          unchanged(built, named ? catalogDefault(program) : true, !named, `${program.slug} ${slot.name}=${value}`);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1500);
  }, 60_000);
});

describe.skipIf(!hasEngine)("real-engine SNAP answers", () => {
  const benefit = async (slug: string, facts: Facts) =>
    computeProgram({ program: getProgram(slug)!, period: "2026-10", facts: { household_size: 1 }, members: [{ facts }] });

  it("denies a refugee in California, Colorado and New York", async () => {
    for (const slug of ["us-ca-snap", "us-co-snap", "us-ny-snap"]) {
      const result = await benefit(slug, { member_is_refugee: true });
      expect(numericOutput(result, "snap_benefit"), slug).toBe(0);
      expect(memberCheck(result, 1, "snap_member_citizenship_or_alien_status_eligible").value, slug).toBe("not_holds");
    }
  }, 60_000);

  it("keeps $298 for people the status rule must not catch", async () => {
    for (const [slug, facts] of [
      ["us-ny-snap", { member_is_child_of_sponsored_alien: true }],
      ["us-co-snap", { person_is_noncitizen_national: true }],
      ["us-ca-snap", { alien_status_documentation_missing_or_unwilling: false }],
      ["us-ny-snap", { member_is_refugee: false }],
    ] as Array<[string, Facts]>) {
      expect(numericOutput(await benefit(slug, facts), "snap_benefit"), `${slug} ${Object.keys(facts)[0]}`).toBe(298);
    }
  }, 60_000);
});
