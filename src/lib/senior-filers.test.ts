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

/** The engine reads person records and also a copy of the taxpayer's at the tax unit. */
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
  const wanted = [`person:2 ${taxpayer}`, `person:3 ${spouse}`, `taxunit:1 ${taxpayer}`];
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

it("removes a spouse on every non-joint return and leaves the call's own facts as they are", () => {
  const members: MemberSpec[] = [{ facts: { age: 60, is_taxpayer: true } }, { facts: { age: 68, is_spouse_of_taxpayer: true, is_taxpayer: false } }];
  for (const filing_status of [0, 2, 3, 4]) expect(marks(build({ ...joint, ...both, filing_status }, members))).toEqual([`person:1 ${taxpayer}`, `taxunit:1 ${taxpayer}`]);
  expect(marks(build({ ...joint, ...both }, members))).toEqual([`person:1 ${taxpayer}`, `person:2 ${spouse}`, `taxunit:1 ${taxpayer}`]);
  expect(members[1].facts).toEqual({ age: 68, is_spouse_of_taxpayer: true, is_taxpayer: false });
  expect(build({ ...joint, ...both }, [{ facts: { age: 70, is_spouse_of_taxpayer: false } }, members[1]]).senior).toBeNull();
});

it("doesn't apply the senior role restriction to other requests", () => {
  const facts = { filing_status: 3, is_taxpayer: true };
  const members: MemberSpec[] = [{ facts: { age: 70 } }, { facts: { age: 80, is_taxpayer: true } }];
  const plain = buildRequest({ program, period, facts, members, outputsOverride: ["regular_tax_before_credits"] });
  expect(plain.memberLinks.map((p) => p.filer)).toEqual([true, true]);
  expect(build(facts, members).memberLinks.map((p) => p.filer)).toEqual([false, true]);
  expect(plain).not.toHaveProperty("senior");
  expect(build(facts, [{ facts: { age: 70, is_taxpayer: true } }, members[1]]).senior).toBeNull();
});

it("reads the taxpayer's own income from abroad wherever they stand in the list", () => {
  const filer = { facts: { age: 70, is_taxpayer: true, foreign_earned_income_of_individual: 10000 } };
  for (const members of [[filer, { facts: { age: 10 } }], [{ facts: { age: 10 } }, filer]]) {
    const { inputs } = build({ filing_status: 3 }, members).request.dataset;
    expect(inputs.find((i) => i.entity_id === "taxunit:1" && i.name.endsWith("#input.foreign_earned_income_of_individual"))?.value.value).toBe("10000");
  }
});

const ssn = "qualified_individual_social_security_number_included_on_return";

/** What a call gives at $100,000 of income: an amount, or null for a question or a
 *  hint. The marks that go to the engine are priced here, under §151(d)(5)(C). */
const law = (status: number, ...counted: boolean[]) => (status === 2 ? 0 : status === 1 ? 6000 : 4500) * counted.filter(Boolean).length;
const counts = (p: Facts) => Number(p.age) >= 65 && p[ssn] !== false;
function given(facts: Facts, members?: Facts[]): number | null {
  const options = { program, period, facts: { ...facts, adjusted_gross_income: 100000 }, members: members?.map((facts) => ({ facts })) };
  const sent = seniorFilers(options);
  if (!sent || Object.values(seniorQuestions(options, period, true, sent)).some(Boolean)) return null;
  const on = sent.people.filter((p) => p.is_taxpayer || p.is_spouse_of_taxpayer);
  expect(sent.people.length).toBe(members?.length || 1);
  expect(sent.people.filter((p) => p.is_taxpayer).length).toBe(1);
  expect(on.length).toBeLessThanOrEqual(facts.filing_status === 1 ? 2 : 1);
  return law(Number(facts.filing_status ?? 0), ...on.map(counts));
}

const [T, S, child]: Facts[] = [{ is_taxpayer: true }, { is_spouse_of_taxpayer: true }, { individual_is_child_of_taxpayer_or_descendant_of_such_child: true }];
const conditions: Facts[] = [{ age: 60 }, { age: 70 }, { age: 70, [ssn]: false }];

it("gives every family the amount by law when the call says who files", () => {
  for (const status of [0, 1, 2, 3, 4]) for (const one of conditions) for (const other of conditions) {
    const amount = law(status, counts(one), status === 1 && counts(other));
    const people = [{ ...T, ...one }, { ...S, ...other }, { ...child, age: 70 }, { age: 80 }], [filer, partner, ...others] = people;
    for (const list of [people, [...people].reverse(), [partner, filer], [others[0], partner, filer]]) {
      for (const top of [{}, { age: one.age }, both] as Facts[]) expect(given({ filing_status: status, ...top }, list)).toBe(amount);
    }
    const { age, ...ageless } = filer;
    expect(given({ filing_status: status, age }, [partner, ageless])).toBe(amount);
    // Alone, the return's facts are the taxpayer's, and a spouse on a joint return is still open.
    const alone = status === 1 ? null : amount;
    for (const list of [undefined, []]) expect(given({ filing_status: status, ...one }, list)).toBe(alone);
    for (const list of [[one], [filer], [filer, others[0]]]) expect(given({ filing_status: status }, list)).toBe(alone);
  }
});

/** Every amount by law that a family can have to which nothing in the call is
 *  untrue. The taxpayer and the spouse are people in the list or somebody outside
 *  it. One mark is true of its person, and of two marks on a person at least one
 *  is. A person alone in the list without a mark is the taxpayer. Marks on the
 *  return don't say who is meant. */
function amountsFor(people: Facts[], top: Facts, status?: number): Set<number> {
  const amounts = new Set<number>(), outside = people.length, nobody = -1;
  const able = [...people.keys()].filter((i) => !people[i].individual_is_child_of_taxpayer_or_descendant_of_such_child);
  const alone = people.length === 1 && people[0].is_taxpayer === undefined && !people[0].is_spouse_of_taxpayer;
  const fits = (i: number, t: number, s: number) => {
    const { is_taxpayer: one, is_spouse_of_taxpayer: other } = people[i];
    if (one && other) return i === t || i === s;
    return one ? i === t : other ? i === s : !(one === false && i === t) && !(other === false && i === s);
  };
  /** Whether somebody counts, for each age and number that the call leaves open. */
  const counted = (i: number, returnAge?: unknown) => {
    const { age = returnAge, [ssn]: number = top[ssn] } = people[i] ?? {};
    const ages = [60, 70].filter((years) => age === undefined || age === years);
    return ages.flatMap((years) => (i === outside ? [true, false] : [number !== false]).map((ok) => years >= 65 && ok));
  };
  for (const t of [...able, outside]) for (const s of [...able, outside, nobody]) {
    if (t === s || (alone && t !== 0) || !able.every((i) => fits(i, t, s))) continue;
    if (top.age !== undefined && ![undefined, top.age].includes(people[t]?.age)) continue;
    for (const filed of status === undefined ? [0, 1, 2] : [status]) {
      if (filed === 1 && s === nobody) continue;
      for (const one of counted(t, top.age)) for (const other of filed === 1 ? counted(s) : [false]) amounts.add(law(filed, one, other));
    }
  }
  return amounts;
}

it("gives no amount that isn't the only one possible for what the call says", () => {
  const marked: Facts[] = [{}, T, S, both, { is_taxpayer: false }, { is_spouse_of_taxpayer: false }, { ...both, ...child }];
  const every = marked.flatMap((marks) => [{}, ...conditions].map((one) => ({ ...marks, ...one })));
  const few = marked.slice(0, 4).flatMap((marks) => conditions.slice(0, 2).map((one) => ({ ...marks, ...one })));
  const lists = [...every.map((a) => [a]), ...every.flatMap((a) => every.map((b) => [a, b])), ...few.flatMap((a) => few.flatMap((b) => few.map((c) => [a, b, c])))];
  let [calls, amounts] = [0, 0];
  const check = (facts: Facts, people: Facts[], members?: Facts[]) => {
    const amount = given(facts, members), possible = amountsFor(people, members ? facts : {}, facts.filing_status as number | undefined);
    calls += 1;
    if (amount === null) return;
    amounts += 1;
    if (possible.size !== 1 || !possible.has(amount)) throw new Error(JSON.stringify({ facts, members, amount, possible: [...possible] }));
  };
  for (const status of [0, 1, 2, undefined]) {
    const filed: Facts = status === undefined ? {} : { filing_status: status };
    for (const one of every) check({ ...filed, ...one }, [one]);
    for (const top of [{}, both, { [ssn]: false }] as Facts[]) for (const age of [undefined, 60, 70]) {
      for (const people of lists) check({ ...filed, ...top, ...(age && { age }) }, people, people);
    }
  }
  expect(calls).toBe(4 * (28 + 9 * (28 + 28 ** 2 + 8 ** 3)));
  expect(amounts).toBeGreaterThan(3000);
}, 5000);

const filer = { facts: { age: 70, is_taxpayer: true } }, partner = { facts: { is_spouse_of_taxpayer: true } }, ageless = { facts: { is_taxpayer: true } };
const zeros: [Facts, MemberSpec[]][] = [
  [{ filing_status: 2, ...both }, [ageless]],
  [{ filing_status: 0, adjusted_gross_income: 175000 }, [ageless]],
  [{ filing_status: 3, adjusted_gross_income: 175000 }, [ageless]],
  [{ filing_status: 4, adjusted_gross_income: 175000 }, [ageless]],
  [{ filing_status: 1, adjusted_gross_income: 250000 }, [filer]],
  [{ adjusted_gross_income: 250000, ...both }, [ageless]],
  [{ filing_status: 0, [ssn]: false }, [ageless]],
  [{ filing_status: 1, [ssn]: false }, [partner, filer]],
  [{}, [{ facts: { ...filer.facts, age: 64 } }, { facts: { ...partner.facts, age: 60 } }]],
];

it("asks nothing for a certain zero", () => {
  for (const [facts, members] of zeros) {
    const { senior } = build(facts, members);
    expect(seniorQuestions({ program, facts, members }, period, true, senior!), JSON.stringify(facts)).toEqual({});
  }
});

it("still asks just below phaseout, and about a spouse whose Social Security number nobody has mentioned", () => {
  const ages = (facts: Facts, members: MemberSpec[]) => seniorQuestions({ program, facts, members }, period, true, build(facts, members).senior!).age;
  for (const [filing_status, limit] of [[0, 175000], [3, 175000], [4, 175000], [1, 250000], [undefined, 250000]] as const) {
    const facts = { adjusted_gross_income: limit - 1, ...(filing_status !== undefined && { filing_status }) };
    expect(ages(facts, [ageless])).toBe(`How old will ${filing_status === 1 ? "you and your spouse" : "you"} be at the end of 2026?`);
  }
  for (const members of [[], [filer]]) expect(ages({ ...joint, age: 70, [ssn]: false }, members)).toBe("How old will your spouse be at the end of 2026?");
  expect(ages({ ...joint, [ssn]: false }, [filer, { facts: { ...partner.facts, [ssn]: true } }])).toBe("How old will your spouse be at the end of 2026?");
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
