import { describe, expect, it } from "vitest";

import { getProgram, type CatalogProgram } from "./catalog";
import type { Facts } from "./request-builder";
import { hasUnlistedFact, isOtherResult, keepsZero, liftedBy, isNamed, MEMBER_FACTS, misnamedFacts, settlesTimeLimit, statedFacts, stoppedBy, underReadNames, unusedInputs, zeroCauses } from "./snap-member-facts";

const slugs = Object.keys(MEMBER_FACTS.programs);
const slotsOf = (program: CatalogProgram) => Object.values(program.inputs).flat();
const inputsOf = (slug: string) => slotsOf(getProgram(slug)!).map(({ name }) => name);
const outputsOf = (slug: string) => getProgram(slug)!.outputs.map(({ name }) => name);
const listsOf = (slug: string) => MEMBER_FACTS.programs[slug];
/** Facts stated of one person who lives alone. */
const alone = (facts: Facts) => ({ facts, beside: [facts] });
/** Facts that meet a condition. */
const meeting = (slug: string, name?: string): Facts => {
  const { true: yes, and_true, false: no, stated, above_zero, fits } = MEMBER_FACTS.conditions[name ?? ""] ?? {};
  const first = (value: boolean | number, names?: string[]) => (names ?? []).filter((fact) => inputsOf(slug).includes(fact)).slice(0, 1).map((fact) => [fact, value]);
  return Object.fromEntries([...first(true, yes), ...first(true, and_true), ...first(false, no), ...first(slotsOf(getProgram(slug)!).some(({ name: one, dtype }) => dtype === "bool" && stated?.includes(one)) ? false : 1, stated), ...first(500, above_zero), ...(fits ?? []).slice(0, 1).map(({ fact, from }) => [fact, from === undefined ? 40 : true])]);
};
/** Facts that keep it from being met, where stating nothing meets it. */
const against = (name?: string): Facts => Object.fromEntries((MEMBER_FACTS.conditions[name ?? ""]?.none_above_zero ?? []).map((amount) => [amount, 500]));
const sizeFor = (name?: string) => MEMBER_FACTS.conditions[name ?? ""]?.size_at_least ?? 1;
/** A value that another input could have. */
const other = (slug: string, name: string): Facts[string] => {
  const usual = unusedInputs(getProgram(slug)!).get(name)!;
  if (typeof usual === "boolean") return !usual;
  const { dtype } = slotsOf(getProgram(slug)!).find((slot) => slot.name === name)!;
  return dtype === "date" ? "2026-07-04" : dtype === "text" ? "other" : 40;
};

describe("the facts that stop a SNAP result", () => {
  it.each(slugs)("%s: every listed name is an input or a result, and stands on one list and once for each answer", (slug) => {
    const { stops, adverse, harmless, harmless_numbers = [], use_instead = {}, zero_causes, other_results } = listsOf(slug);
    const numbers = harmless_numbers.map(({ fact }) => fact);
    const keys = [...stops.map(({ fact, value = true }) => `${fact} ${value}`), ...[...adverse, ...harmless.map(({ fact }) => fact), ...numbers].map((fact) => `${fact} true`)];
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
    expect(keys.map((key) => key.split(" ")[0]).filter((name) => !inputsOf(slug).includes(name))).toEqual([]);
    const unused = unusedInputs(getProgram(slug)!);
    expect([...adverse, ...harmless.map(({ fact }) => fact)].filter((name) => unused.get(name) !== false), "used by the calculation, or a yes is the usual answer").toEqual([]);
    expect([...numbers, ...Object.keys(use_instead)].filter((name) => !unused.has(name)), "used by the calculation").toEqual([]);
    expect(Object.values(use_instead).map(({ reads }) => reads).filter((name) => unused.has(name) || !inputsOf(slug).includes(name)), "not used by the calculation").toEqual([]);
    expect([...other_results, ...zero_causes.flatMap(({ result, unless }) => [result, unless ?? result])].filter((name) => !outputsOf(slug).includes(name))).toEqual([]);
    const named = slugs.flatMap((one) => [...listsOf(one).stops.map(({ fact }) => fact), ...listsOf(one).adverse]);
    expect(Object.keys(MEMBER_FACTS.named_and_lifted).filter((name) => !named.includes(name))).toEqual([]);
  });

  it.each(slugs)("%s: a condition names inputs, and what a fact lifts shows in a result", (slug) => {
    const { stops, harmless, harmless_numbers = [], zero_causes } = listsOf(slug);
    const named = [...stops.flatMap(({ unless = [], alone_unless = [] }) => [...unless, ...alone_unless]), ...[...harmless, ...harmless_numbers].flatMap(({ only_if, lifts_if }) => [only_if ?? [], lifts_if ?? []].flat())];
    for (const name of new Set(named)) {
      const { without, law: _law, size_at_least: _least, equals_size: _size, no_age_above: _age, fits = [], ...lists } = MEMBER_FACTS.conditions[name];
      if (without) expect(stops.map(({ kind }) => kind)).toContain(without);
      for (const names of Object.values(lists)) expect([name, names.some((one) => inputsOf(slug).includes(one))]).toEqual([name, true]);
      // A number is compared with what the calculation uses: a yes from a number on, or a number by its value.
      for (const { fact, from } of fits) {
        const slot = slotsOf(getProgram(slug)!).find((one) => one.name === fact && !one.aux);
        expect([name, fact, slot?.dtype === "bool"]).toEqual([name, fact, from !== undefined]);
        expect([name, fact, slot !== undefined]).toEqual([name, fact, true]);
      }
    }
    const causes = zero_causes.map(({ cause }) => cause);
    expect([...harmless.flatMap(({ lifts = [] }) => lifts), ...Object.values(MEMBER_FACTS.named_and_lifted)].filter((cause) => cause === "nothing" || !causes.includes(cause))).toEqual([]);
    expect(zeroCauses(getProgram(slug)!)).toBe(zero_causes);
  });

  it.each(slugs)("%s: what lifts a named fact doesn't stop the result itself", (slug) => {
    for (const { fact, kind, value = true, alone: says, unless = [], alone_unless = [] } of listsOf(slug).stops) {
      for (const name of [...unless, ...alone_unless]) {
        const { without, no_age_above, none_above_zero } = MEMBER_FACTS.conditions[name];
        if (without === kind || no_age_above !== undefined) continue;
        const facts = { ...meeting(slug, name), [fact]: value };
        // What lifts it may be a named fact itself: the refused number lifts the papers for it, and decides.
        const stopping = stoppedBy(getProgram(slug)!, facts, true).map((one) => one.fact);
        expect([fact, name, stopping.includes(fact), hasUnlistedFact(getProgram(slug)!, alone(facts), 1)]).toEqual([fact, name, false, false]);
        if (none_above_zero) expect(stoppedBy(getProgram(slug)!, { ...facts, ...against(name) }, true)).toEqual([{ fact, says }]);
      }
    }
  });

  it("keeps what lifts a fact beside it: the number of facts that each condition lifts", () => {
    const lifts = (slug: string) => {
      const names = listsOf(slug).stops.flatMap(({ unless = [], alone_unless = [] }) => [...unless, ...alone_unless]);
      return Object.fromEntries([...new Set(names)].map((name) => [name, names.filter((other) => other === name).length]));
    };
    expect(Object.fromEntries(slugs.map((slug) => [slug, lifts(slug)]))).toEqual({
      "us-ca-snap": { california_violation_over: 2, citizen: 7, no_medical_costs: 1, noncitizen_for_the_state_program: 2, number_given_or_excused: 1, number_on_its_way: 1, refused_number_decides: 1, shelter: 1, work_sanction_over_and_rules_met: 8 },
      "us-co-snap": { citizen: 7, colorado_violation_over: 3, exempt_now: 1, newborn: 1, no_medical_costs: 1, number_given_or_excused: 1, number_on_its_way: 2, refused_number_decides: 2, shelter: 1, sponsor_income_stated: 1, transfer_allowed: 1, transfer_reason_stated: 1, transfer_time_stated: 1 },
      "us-ny-snap": { citizen: 4, number_given_or_excused: 1, number_on_its_way: 1, refused_number_decides: 1, shelter: 1 },
    });
  });

  it.each(slugs)("%s: a fact that the calculation doesn't use stops the result unless it's listed, and only with another value than the usual one", (slug) => {
    const program = getProgram(slug)!;
    const { stops, adverse, harmless, harmless_numbers = [] } = listsOf(slug);
    const unused = unusedInputs(program);
    for (const [name, usual] of unused) {
      if (typeof usual !== "boolean" && !listsOf(slug).harmless_numbers) continue;
      const entry = [...harmless, ...harmless_numbers].find(({ fact }) => fact === name);
      const listed = stops.some(({ fact, value = true }) => fact === name && value === !usual) || (usual === false && adverse.includes(name)) || (entry !== undefined && usual !== true && !entry.only_if);
      const stopped = (value: Facts[string]) => hasUnlistedFact(program, alone({ ...against(entry?.only_if), [name]: value }), 1);
      expect([name, stopped(other(slug, name)), stopped(usual)]).toEqual([name, !listed, false]);
      if (typeof usual !== "boolean") for (const value of [0, "0", "", " ", false]) expect([name, value, stopped(value)]).toEqual([name, value, false]);
    }
    for (const { name, aux, dtype } of slotsOf(program)) if (!aux) for (const value of dtype === "bool" ? [true, false] : [40]) expect([name, hasUnlistedFact(program, alone({ [name]: value }), 1)]).toEqual([name, false]);
  });

  it.each(slugs)("%s: one that is harmless beside another fact only is so with it, and stops the result without it", (slug) => {
    const program = getProgram(slug)!;
    for (const { fact, only_if } of [...listsOf(slug).harmless, ...(listsOf(slug).harmless_numbers ?? [])]) {
      if (!only_if) continue;
      const { equals_size, fits } = MEMBER_FACTS.conditions[only_if];
      const number = Math.max(40, fits?.[0].from ?? 0);
      expect([fact, hasUnlistedFact(program, alone({ ...meeting(slug, only_if), [fact]: equals_size ? 3 : fits ? number : other(slug, fact) }), equals_size ? 3 : sizeFor(only_if))]).toEqual([fact, false]);
      expect([fact, hasUnlistedFact(program, alone({ ...against(only_if), [fact]: other(slug, fact) }), 1)]).toEqual([fact, true]);
    }
  });

  it("a number that repeats a fact is harmless beside it if the two say the same, and stops the result beside another answer and by itself", () => {
    const [FORTY, FIVE, TRIBE, TWENTY] = ["member_is_qualified_alien_with_forty_qualifying_quarters", "qualified_alien_five_year_status_period_met", "member_is_american_indian_born_in_canada_or_recognized_indian_tribe_member", "state_agency_averaged_student_work_hours_meet_twenty_per_week"];
    const [PAID, OWN] = ["student_paid_employment_hours_per_week", "student_self_employment_hours_per_week"];
    const QUARTERS: [Facts[], Facts[]] = [[{ of: 40, [FORTY]: true }, { of: 52, [FORTY]: true }, { of: "40", [FORTY]: true }, { of: 12, [FORTY]: false }], [{ of: 39, [FORTY]: true }, { of: 40, [FORTY]: false }, { of: 40 }, { of: 40, member_is_lawful_permanent_resident: true }]];
    const CO = ["us-co-snap"];
    const pairs: Array<[string[], string, Facts[], Facts[]]> = [
      [slugs, "member_qualifying_quarters", ...QUARTERS], [CO, "credited_work_quarters_under_title_ii", ...QUARTERS], [CO, "qualifying_work_quarters_countable_for_snap", ...QUARTERS],
      [CO, "qualified_noncitizen_years_lived_in_united_states_in_qualified_status", [{ of: 5, [FIVE]: true }, { of: 4, [FIVE]: false }], [{ of: 4, [FIVE]: true }, { of: 5, [FIVE]: false }, { of: 5 }]],
      [slugs, "member_american_indian_blood_fraction", [{ of: 0.5, [TRIBE]: true }], [{ of: 0.25, [TRIBE]: true }, { of: 0.5 }]],
      [CO, "student_paid_employment_average_hours_per_week", [{ of: 25, [PAID]: 25 }, { of: 20, [TWENTY]: true }, { of: 20, [PAID]: 20, [TWENTY]: true }], [{ of: 25, [PAID]: 10 }, { of: 25, [PAID]: 0 }, { of: 19, [TWENTY]: true }, { of: 25, [PAID]: 25, [TWENTY]: false }, { of: 25 }]],
      [CO, "student_paid_employment_average_hours_per_month", [{ of: 80, [TWENTY]: true }], [{ of: 79, [TWENTY]: true }, { of: 80 }, { of: 100, [PAID]: 25 }]],
      [CO, "student_self_employment_average_hours_per_week", [{ of: 25, [OWN]: 25 }], [{ of: 25, [OWN]: 10 }, { of: 25 }]],
    ];
    for (const [programs, name, same, different] of pairs) {
      for (const slug of programs) {
        for (const [facts, stops] of [...same.map((one) => [one, false] as const), ...different.map((one) => [one, true] as const)]) {
          const { of, ...beside } = facts;
          expect([slug, name, facts, hasUnlistedFact(getProgram(slug)!, alone({ ...beside, [name]: of }), 1)]).toEqual([slug, name, facts, stops]);
        }
      }
    }
    // Each number with such a condition is named here.
    const named = (slug: string) => (listsOf(slug).harmless_numbers ?? []).filter(({ only_if }) => MEMBER_FACTS.conditions[only_if ?? ""]?.fits).map(({ fact }) => fact).sort();
    for (const slug of slugs) expect(named(slug)).toEqual(pairs.filter(([programs]) => programs.includes(slug)).map(([, name]) => name).sort());
  });

  it("the other fact may be the person's own or the household's, but not another person's; beside a fact on the household it may be anybody's", () => {
    const [FACT, BESIDE] = ["household_includes_elderly_or_disabled_member", "snap_member_is_elderly_or_disabled"];
    const program = getProgram("us-ny-snap")!;
    const open = (facts: Facts, ...members: Facts[]) => statedFacts({ facts, members: members.map((own) => ({ facts: own })) }).some((stated) => hasUnlistedFact(program, stated, 2));
    expect(listsOf("us-ny-snap").harmless.find(({ fact }) => fact === FACT)?.only_if).toBe("older_or_disabled");
    expect([open({}, {}, { [FACT]: true, [BESIDE]: true }), open({ [BESIDE]: true }, {}, { [FACT]: true }), open({}, { [BESIDE]: true }, { [FACT]: true })]).toEqual([false, false, true]);
    expect([open({ [FACT]: true }, { [BESIDE]: true }, {}), open({ [FACT]: true }, {}, {})]).toEqual([false, true]);
  });

  it.each([...slugs, "us-ga-snap"])("%s: so does one that is new in the catalog; a number, a date and a text only in a program with a list for them", (slug) => {
    const program = getProgram(slug)!;
    const slots = [{ name: "new_yes", dtype: "bool", default: false }, { name: "new_no", dtype: "bool", default: true }, { name: "new_amount", dtype: "decimal", default: 0 }, { name: "new_count", dtype: "integer", default: 1 }, { name: "new_date", dtype: "date", default: "2026-01-01" }, { name: "new_text", dtype: "text", default: "" }];
    const withNew = (aux: boolean) => ({ ...program, inputs: { ...program.inputs, StateAgency: [...(program.inputs.StateAgency ?? []), ...slots.map((slot) => ({ ...slot, aux }))] } }) as CatalogProgram;
    for (const facts of [{ new_yes: true }, { new_no: false }] as Facts[]) {
      expect(hasUnlistedFact(withNew(true), alone(facts), 1)).toBe(true);
      expect(hasUnlistedFact(withNew(false), alone(facts), 1), "used by the calculation").toBe(false);
    }
    expect(hasUnlistedFact(withNew(true), alone({ new_yes: false, new_no: true }), 1)).toBe(false);
    const { harmless_numbers: _numbers, ...lists } = listsOf(slug) ?? { stops: [], adverse: [], harmless: [], zero_causes: [], other_results: [] };
    for (const facts of [{ new_amount: 40 }, { new_amount: "40" }, { new_amount: -5 }, { new_count: 3 }, { new_date: "2026-07-04" }, { new_text: "other" }] as Facts[]) {
      const [name] = Object.keys(facts);
      const stopped = (more?: object, aux = true) => hasUnlistedFact(withNew(aux), alone(facts), 1, undefined, { ...lists, ...more });
      expect([name, stopped(), stopped({ harmless_numbers: [] }), stopped({ harmless_numbers: [{ fact: name }] }), stopped({ harmless_numbers: [] }, false)]).toEqual([name, false, true, false, false]);
    }
    for (const facts of [{ new_amount: 0, new_count: 1, new_date: "2026-01-01", new_text: "" }, { new_amount: "", new_count: 0, new_text: " " }] as Facts[]) expect(hasUnlistedFact(withNew(true), alone(facts), 1, undefined, { ...lists, harmless_numbers: [] })).toBe(false);
  });

  it("names the input that the calculation reads for the same thing, and compares the two if both are stated", () => {
    const program = getProgram("us-co-snap")!;
    const [OTHER, READ] = [[...unusedInputs(program)].find(([name, usual]) => usual === 0 && !listsOf("us-co-snap").harmless_numbers?.some(({ fact }) => fact === name))![0], "member_weekly_work_hours"];
    const lists = { ...listsOf("us-co-snap"), harmless_numbers: [], use_instead: { [OTHER]: { reads: READ } } };
    /** The inputs to name, for somebody who lives alone or for one said of a household. */
    const toName = (facts: Facts, size: number, table: typeof lists | Omit<typeof lists, "use_instead">) => misnamedFacts(program, { facts }, size, table).flatMap(({ reads, alone: none }) => (none ? [reads] : []));
    for (const [facts, reads, stops] of [
      [{ [OTHER]: 25 }, [READ], true], [{ [OTHER]: 25, [READ]: " " }, [READ], true], [{ [OTHER]: 25, [READ]: 25 }, [], false], [{ [OTHER]: "25.0", [READ]: 25 }, [], false],
      [{ [OTHER]: 25, [READ]: 30 }, [], true], [{ [OTHER]: 25, [READ]: 0 }, [], true], [{ [OTHER]: 0 }, [], false], [{ [READ]: 25 }, [], false], [{ [OTHER]: 0, [READ]: 25 }, [], false],
    ] as Array<[Facts, string[], boolean]>) expect([facts, toName(facts, 1, lists), hasUnlistedFact(program, alone(facts), 1, undefined, lists)]).toEqual([facts, reads, stops]);
    // One that is about a person, said of a household of two, leaves open who it is. A "no" counts where it says something.
    const [ofOne, no] = [{ ...lists, use_instead: { [OTHER]: { reads: READ, about_one_person: true as const } } }, { ...lists, use_instead: { person_is_united_states_citizen: { reads: "member_is_us_citizen", also_no: true as const } } }];
    const said = { [OTHER]: 25 };
    expect([toName(said, 1, ofOne), toName(said, 2, ofOne), hasUnlistedFact(program, alone(said), 2, undefined, ofOne)]).toEqual([[READ], [], true]);
    expect([true, false].map((value) => toName({ person_is_united_states_citizen: value }, 1, no))).toEqual([["member_is_us_citizen"], ["member_is_us_citizen"]]);
    // Named is the same value under the other name, said of the same person; of the household, of anybody in it.
    const [of, home] = [misnamedFacts(program, { members: [{}, { facts: said }] }, 2, lists), misnamedFacts(program, { facts: said }, 1, lists)];
    expect([of, home]).toEqual([[{ reads: READ, value: 25, member: 1, alone: true }], [{ reads: READ, value: 25, member: null, alone: true }]]);
    const calls = [{ members: [{}, { facts: { [READ]: 25 } }] }, { members: [{}, { facts: { [READ]: "25" } }] }, { facts: { [READ]: 25 } }, { members: [{ facts: { [READ]: 25 } }, {}] }, { members: [{}, { facts: { [READ]: 30 } }] }, { members: [{}, {}] }, { members: [{}, { facts: said }] }, {}];
    expect(calls.map((call) => [isNamed(of[0], call), isNamed(home[0], call)])).toEqual([[true, true], [true, true], [false, true], [false, true], [false, false], [false, false], [false, false], [false, false]]);
    // The same call under the names that are read: a value that is stated there already stays.
    const renamed = (facts: Facts, members?: Facts[]) => { const call = underReadNames({ program, facts, members: members?.map((own) => ({ facts: own })) }, 1, lists); return [call.facts, call.members?.map((member) => member.facts)]; };
    expect(renamed({ [OTHER]: 25, household_size: 2 }, [{ member_age: 40 }, { [OTHER]: 30, member_age: 20 }])).toEqual([{ [READ]: 25, household_size: 2 }, [{ member_age: 40 }, { [READ]: 30, member_age: 20 }]]);
    expect([renamed({ [OTHER]: 25, [READ]: 30 }), renamed({ [READ]: 30 })]).toEqual([[{ [READ]: 30 }, undefined], [{ [READ]: 30 }, undefined]]);
    expect(toName({ person_is_united_states_citizen: false }, 1, { ...no, use_instead: { person_is_united_states_citizen: { reads: "member_is_us_citizen" } } })).toEqual([]);
  });

  it.each(slugs)("%s: a fact that stops an amount does so with the answer that the list gives, and with no other", (slug) => {
    const program = getProgram(slug)!;
    const { stops, adverse } = listsOf(slug);
    for (const { fact, value = true, alone: says, several, unless = [] } of stops) {
      const facts = { ...against(unless[0]), [fact]: value };
      expect([fact, stoppedBy(program, facts, true), stoppedBy(program, facts, false)]).toEqual([fact, says ? [{ fact, says }] : [], [{ fact, says: several }]]);
      if (!adverse.includes(fact) && !stops.some((one) => one.fact === fact && (one.value ?? true) !== value)) expect([fact, stoppedBy(program, { [fact]: !value }, true), stoppedBy(program, {}, false)]).toEqual([fact, [], []]);
    }
    for (const fact of adverse) for (const one of [true, false]) expect([fact, stoppedBy(program, { [fact]: true }, one), hasUnlistedFact(program, alone({ [fact]: true }), 1)]).toEqual([fact, [{ fact, says: "cannot_tell" }], false]);
  });

  it.each(slugs)("%s: only the marked facts could lift a rule or settle the three months", (slug) => {
    const program = getProgram(slug)!;
    const { harmless, stops } = listsOf(slug);
    for (const { fact, only_if, lifts = [], lifts_if, settles_time_limit = false } of harmless) {
      const [beside, size] = [meeting(slug, only_if), sizeFor(only_if)];
      expect([fact, liftedBy(program, alone({ ...beside, [fact]: true }), size), liftedBy(program, alone({ ...beside, [fact]: false }), size)]).toEqual([fact, lifts_if ? [] : lifts, []]);
      if (lifts_if) expect([fact, liftedBy(program, alone({ ...beside, ...meeting(slug, lifts_if), [fact]: true }), Math.max(size, sizeFor(lifts_if)))]).toEqual([fact, lifts]);
      if (only_if) expect([fact, liftedBy(program, alone({ ...against(only_if), [fact]: true }), 1), settlesTimeLimit(program, { ...against(only_if), [fact]: true })]).toEqual([fact, [], false]);
      expect([fact, settlesTimeLimit(program, { ...beside, [fact]: true }), settlesTimeLimit(program, { ...beside, [fact]: false })]).toEqual([fact, settles_time_limit, false]);
      if (settles_time_limit) expect(lifts, fact).toContain("time_limit");
    }
    for (const { fact, value = true } of stops) expect([fact, liftedBy(program, alone({ [fact]: value }), 1), settlesTimeLimit(program, { [fact]: value })]).toEqual([fact, [], false]);
  });

  it.each(slugs)("%s: a $0 stays beside a named fact of somebody alone, unless another fact lifts what it rests on", (slug) => {
    const program = getProgram(slug)!;
    for (const { fact, value = true, alone: says, unless = [], zero_stays = false } of listsOf(slug).stops) {
      const [own, cause] = [{ ...against(unless[0]), [fact]: value }, MEMBER_FACTS.named_and_lifted[fact]];
      const keeps = (...lifted: string[]) => keepsZero(program, own, new Set(lifted));
      expect([fact, keeps(), keeps("another cause"), keeps(...(cause ? [cause] : []))]).toEqual([fact, !!says || zero_stays, !!says || zero_stays, (!!says && !cause) || zero_stays]);
    }
    expect(keepsZero(program, {}, new Set())).toBe(false);
  });

  it.each(slugs)("%s: a result counts as one on SNAP unless it's listed: every amount, whether somebody qualifies, and a new one", (slug) => {
    const program = getProgram(slug)!;
    const { other_results } = listsOf(slug);
    for (const { name, semantics } of program.outputs) expect([name, isOtherResult(program, name)]).toEqual([name, semantics === "judgment" && other_results.includes(name)]);
    for (const name of ["snap_benefit", "snap_eligible", "snap_net_income", "a_new_result"]) expect([name, isOtherResult(program, name)]).toEqual([name, false]);
    expect(other_results.filter((name) => /eligib|amount|allotment|allowance|deduct|income|benefits_|_benefit$|denied|disqualif|exempt/.test(name))).toEqual([]);
  });
});
