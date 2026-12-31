import { expect, it } from "vitest";

import { engineAvailable, numericOutput } from "../../scripts/snap-scenarios";
import { getProgram } from "./catalog";
import { seniorQuestions, withholdMissing } from "./missing-number";
import { buildRequest, computeProgram, seniorFilers, type Facts, type MemberSpec } from "./request-builder";

const program = getProgram("us-fiit")!;
const period = "2026", name = "senior_deduction";
const taxpayer = "is_taxpayer", spouse = "is_spouse_of_taxpayer";
const joint = { filing_status: 1, adjusted_gross_income: 100000 };
const both = { is_taxpayer: true, is_spouse_of_taxpayer: true };
const build = (facts: Facts, members: MemberSpec[]) => buildRequest({ program, period, facts, members, outputsOverride: [name] });

/** The engine reads person records and also a copy at the tax unit. */
function marks(built: ReturnType<typeof buildRequest>) {
  return built.request.dataset.inputs.flatMap(({ name, entity_id, value }) => {
    const role = [taxpayer, spouse].find((slot) => name.endsWith(`#input.${slot}`));
    return role && value.value === true ? [`${entity_id} ${role}`] : [];
  });
}

it("strips inherited and personal marks from relatives, including the copy at the tax unit", () => {
  const relatives = [
    "taxpayer_is_parent_of_individual", "individual_is_child_of_taxpayer_or_descendant_of_such_child",
    "person_is_child_within_federal_tax_child_definition", "individual_is_sibling_stepsibling_or_descendant_of_such_relative",
    "spouse_is_dependent_of_another_taxpayer", "ctc_child_satisfies_dependency_rules", "ctc_person_satisfies_dependency_rules", "ctc_child_deduction_allowed", "ctc_child_satisfies_subsection_c",
  ];
  const people: MemberSpec[] = [{ facts: { age: 70, is_taxpayer: true } }, { facts: { age: 68, is_spouse_of_taxpayer: true } }];
  const wanted = [`person:2 ${taxpayer}`, `person:3 ${spouse}`];
  for (const slot of relatives) {
    const relative = { facts: { ...both, age: 80, [slot]: true } };
    expect(marks(build({ ...joint, ...both }, [relative, ...people])), slot).toEqual(wanted);
    const family = people.map(({ facts }) => ({ facts: { ...facts, [slot]: false } }));
    expect(marks(build({ ...joint, [slot]: true }, [{ facts: { ...both, age: 80 } }, ...family])), slot).toEqual(wanted);
  }
  for (const relation of ["dependent_of_tax_unit", "qualifying_child_of_tax_unit"]) {
    const relative = { facts: { age: 80, ...both }, relations: [relation] };
    expect(marks(build(joint, [relative, ...people]))).toEqual(wanted);
  }
});

it("removes a spouse on every non-joint return and never reuses an explicit no", () => {
  const members = [{ facts: { age: 68, is_spouse_of_taxpayer: true, is_taxpayer: false } }];
  for (const filing_status of [0, 2, 3, 4]) {
    const built = build({ ...joint, ...both, filing_status, age: 60 }, members);
    expect(built.senior?.spouse).toBeUndefined();
    expect(marks(built)).toEqual([`person:2 ${taxpayer}`]);
  }
  expect(members[0].facts).toEqual({ age: 68, is_spouse_of_taxpayer: true, is_taxpayer: false });
  expect(marks(build({ ...joint, ...both }, [{ facts: { age: 70, is_spouse_of_taxpayer: false } }, ...members]))).toEqual([`person:2 ${spouse}`]);
});

it("doesn't apply the senior role restriction to other requests", () => {
  const facts = { filing_status: 3, is_taxpayer: true };
  const members: MemberSpec[] = [{ facts: { age: 70 } }, { facts: { age: 80, is_taxpayer: true } }];
  const plain = buildRequest({ program, period, facts, members, outputsOverride: ["regular_tax_before_credits"] });
  expect(plain.memberLinks.map((p) => p.filer)).toEqual([true, true]);
  expect(build(facts, members).memberLinks.map((p) => p.filer)).toEqual([false, true]);
  expect(marks(build(facts, [{ facts: { age: 70, is_taxpayer: true } }, members[1]]))).toEqual([]);
});

// Enumerate the two marks independently. A shared yes is one choice for
// the whole call. Each person can override either mark with yes or no.
const optionsFor = (role: string): Facts[] => [{}, { [role]: false }, { [role]: true }];
const choices = optionsFor(taxpayer).flatMap((one) => optionsFor(spouse).map((other) => ({ ...one, ...other })));
const shared: Facts[] = [{}, { is_taxpayer: true }, { is_spouse_of_taxpayer: true }, both];
const statuses = [0, 1, 2, 3, 4, undefined];

// Independently enumerate the indices named by the original call. At
// $100,000 AGI, §151(d)(5)(C) leaves $4,500 single, $6,000 per senior
// jointly and nothing separately. A null expectation means a question.
// Where no single mark names the taxpayer, the return's age stands for one
// more person, after those in the list.
function byLaw(people: Facts[], returnAge?: number) {
  const indices = people.map((_, i) => i);
  const named = indices.filter((i) => people[i].is_taxpayer);
  const added = named.length !== 1 && returnAge !== undefined;
  const first = added ? people.length : named.length === 1 ? named[0] : -1;
  const others = indices.filter((i) => i !== first && people[i].is_spouse_of_taxpayer !== false);
  const spouses = others.filter((i) => people[i].is_spouse_of_taxpayer);
  // Somebody of the return's age with both marks can be that added taxpayer, and nobody counts twice.
  const same = (i: number) => added && people[i].is_taxpayer === true && people[i].age === returnAge;
  const second = spouses.length === 1 && !same(spouses[0]) ? spouses[0] : -1;
  const senior = (i: number) => Number(i === people.length ? returnAge : people[i]?.age) >= 65;
  const single = senior(first) ? 4500 : 0;
  const together = [first, second].filter(senior).length * 6000;
  function amount(facts: Facts) {
    if (facts.filing_status === 2) return 0;
    if (first < 0) return null;
    switch (facts.filing_status) {
      case 1: return second < 0 ? null : together;
      case undefined:
        // Keep a certain zero for a younger filer or a younger couple.
        if (together || (spouses.length && second < 0)) return null;
        // One of two people with the taxpayer's mark can be the spouse, if nobody else is marked as one.
        if (!spouses.length && named.length > 1) return null;
        if (!spouses.length && others.some((i) => facts.is_spouse_of_taxpayer ||
            (facts.is_taxpayer && people[i].is_taxpayer !== false))) return null;
        return 0;
      default: return single;
    }
  }
  return { first, second, amount };
}

/** Exercises both production steps without a compiled-engine invocation per
 *  case. Prices the outgoing roles independently of the original list. */
function checkEveryMark(most: number, returnAge?: number) {
  const calls = shared.flatMap((marks) => statuses.map((filing_status): Facts =>
    ({ adjusted_gross_income: 100000, ...marks, ...(filing_status !== undefined && { filing_status }), ...(returnAge !== undefined && { age: returnAge }) })));
  let checked = 0;
  for (let n = 1; n <= most; ++n) {
    for (let pattern = 0; pattern < choices.length ** n; ++pattern) {
      for (const flip of [0, 1]) {
        const people: Facts[] = Array.from({ length: n }, (_, i) => ({
          ...choices[Math.floor(pattern / choices.length ** i) % choices.length], age: 64 + (i + flip) % 2,
        }));
        const expected = byLaw(people, returnAge);
        const members = people.map((facts) => ({ facts }));
        for (const facts of calls) {
          const options = { program, period, facts, members };
          const wanted = expected.amount(facts);
          const sent = seniorFilers(options);
          const open = seniorQuestions(options, period, true, sent);
          const status = facts.filing_status;
          let count = 0;
          if (sent.people.length !== Math.max(n, expected.first + 1)) throw new Error(JSON.stringify({ facts, people, expected, sent }));
          for (let i = 0; i < sent.people.length; ++i) {
            const p = sent.people[i];
            if (!!p.is_taxpayer !== (i === expected.first) || !!p.is_spouse_of_taxpayer !== (status === 1 && i === expected.second)) {
              throw new Error(JSON.stringify({ facts, people, expected, sent }));
            }
            if ((p.is_taxpayer || (p.is_spouse_of_taxpayer && p.filing_status === 1)) && Number(p.age) >= 65) count++;
          }
          const threshold = status === 1 ? 150000 : 75000;
          const value = status === 2 ? 0 : count * (6000 - 0.06 * Math.max(0, 100000 - threshold));
          const question = open.age || open.status;
          if ((question ? null : value) !== wanted || open.income || (question && !question.endsWith("?"))) {
            throw new Error(JSON.stringify({ facts, people, wanted, sent, value, open }));
          }
          checked++;
        }
      }
    }
  }
  return checked;
}

it("never gives a wrong or unsupported amount across personal and shared marks, ages and filing statuses", () => {
  expect(checkEveryMark(4)).toBe(2 * 4 * 6 * (9 + 9 ** 2 + 9 ** 3 + 9 ** 4));
}, 2000);

// Everybody in the list is 64 or 65: the return's age is that of some of them, or of nobody.
it.each([65, 64, 70, 60])("nor where the return's age is stated: %i", (returnAge: number) => {
  expect(checkEveryMark(3, returnAge)).toBe(2 * 4 * 6 * (9 + 9 ** 2 + 9 ** 3));
}, 2000);

const ssn = "qualified_individual_social_security_number_included_on_return";
const unmarked = { facts: { age: 68 } };
const filer = { facts: { age: 70, is_taxpayer: true } };
const openJoint = [unmarked, filer];
const zeros: [Facts, MemberSpec[], string[]][] = [
  [{ filing_status: 2, ...both }, [unmarked], []],
  [{ filing_status: 0, adjusted_gross_income: 175000 }, [filer, filer], []],
  [{ filing_status: 3, adjusted_gross_income: 175000 }, [unmarked], []],
  [{ filing_status: 4, adjusted_gross_income: 175000 }, [unmarked], []],
  [{ filing_status: 1, adjusted_gross_income: 250000 }, openJoint, [`person:2 ${taxpayer}`]],
  [{ adjusted_gross_income: 250000, ...both }, [unmarked], []],
  [{ [ssn]: false }, [unmarked], []],
  [{ filing_status: 1, [ssn]: false }, openJoint, [`person:2 ${taxpayer}`]],
];

it("asks nothing for a certain zero even with an unidentified taxpayer or spouse", () => {
  for (const [facts, members, roles] of zeros) {
    const built = build(facts, members);
    expect(marks(built), JSON.stringify(facts)).toEqual(roles);
    expect(seniorQuestions({ program, facts, members }, period, true, built.senior)).toEqual({});
  }
});

it("still asks for the missing age just below phaseout or when someone overrides a shared SSN denial", () => {
  for (const [filing_status, limit] of [[0, 175000], [3, 175000], [4, 175000], [1, 250000], [undefined, 250000]] as const) {
    const facts = { adjusted_gross_income: limit - 1, ...(filing_status !== undefined && { filing_status }) };
    const open = seniorQuestions({ program, facts, members: [unmarked] }, period, true);
    expect(open.age).toBe(`How old will ${filing_status === 1 ? "you and your spouse" : "you"} be at the end of 2026?`);
  }
  const members = [unmarked, { facts: { age: 70, [ssn]: true } }];
  const facts = { ...joint, [ssn]: false };
  expect(seniorQuestions({ program, facts, members }, period, true, build(facts, members).senior).age)
    .toBe("How old will you and your spouse be at the end of 2026?");
});

it.skipIf(!engineAvailable())("passes through the engine's own $0 with the outgoing filer marks", async () => {
  for (const [facts, members] of zeros) {
    const options = { program, period, facts, members, outputsOverride: [name] };
    const built = buildRequest(options);
    const result = await computeProgram(options, built);
    expect(numericOutput(result, name), JSON.stringify(facts)).toBe(0);
    expect(withholdMissing(options, result, built.senior)).toBe(result);
  }
});
