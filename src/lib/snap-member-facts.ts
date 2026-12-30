/**
 * The facts that stop a SNAP result, from the lists in snap-member-facts.json.
 *
 * - `stops`: facts that say of somebody that they can't get SNAP. The rules
 *   read few of them. They take an amount away and leave the rules' $0. Each
 *   has the sentence that stands in place of the amount, and what lifts it.
 *   `adverse` holds more of them, by name alone.
 * - `harmless`: facts that the calculation doesn't use and that leave an
 *   amount, some of them only beside another fact (`only_if`). One that
 *   `lifts` a rule takes away a $0 that rests on that rule alone;
 *   `zero_causes` says which results show what a $0 rests on.
 * - `use_instead`: facts for which the calculation reads another input with
 *   the same meaning.
 *
 * Any other yes/no fact that the calculation doesn't use, also one that is new
 * in the catalog, takes away both. Amounts, numbers, dates and texts follow the
 * same rule in a program that lists harmless ones (`harmless_numbers`), and are
 * left alone in one that has no such list. The results in `other_results` are
 * about how the office handles a case, not about who gets SNAP or how much:
 * these facts don't stop them.
 */
import type { CatalogProgram } from "./catalog";
import type { BuildOptions, Facts } from "./request-builder";
import { memberFacts, statedAge } from "./snap-household";
import table from "./snap-member-facts.json";

/** The sentence in place of the amount (SENTENCES in snap-members.ts). */
export type Says = "member" | "cannot_tell" | "missing_report";

/** Everything that is given has to hold. */
interface Condition {
  law?: string;
  /** One of these conditions holds. */
  any?: string[];
  /** One of these is stated as true, and one of those. */
  true?: string[];
  and_true?: string[];
  /** One of these is stated as false; none of those is. */
  false?: string[];
  none_false?: string[];
  /** One of these is stated at all. */
  stated?: string[];
  /** One of these amounts is above 0; none of those is. */
  above_zero?: string[];
  none_above_zero?: string[];
  /** The household has at least this many people. */
  size_at_least?: number;
  /** The number stated is that of the people in the household, or the one
   *  stated under one of these names. */
  equals_size?: true;
  same_as?: string[];
  /** The number stated says the same as each of these that is stated, and one
   *  of them is: a yes from this number on, or a number with its value. */
  fits?: Array<{ fact: string; from?: number }>;
  /** No age above this is stated. */
  no_age_above?: number;
  /** One of these numbers is stated, and is at least `from` or less than `under`. */
  number?: Array<{ fact: string; from?: number; under?: number }>;
  /** No fact of this kind is stated: it would be open which one is lifted. */
  without?: string;
}

interface Stop {
  fact: string;
  kind: string;
  /** The answer that stops the amount: yes, if none is given. */
  value?: boolean;
  /** The other answer, where it isn't the usual one: stated with it the fact counts as not stated. */
  harmless?: boolean;
  /** The sentence for somebody who lives alone and for several people, or null if the rules' answer stands. */
  alone: Says | null;
  several: Says | null;
  /** What lifts it for everybody, and for somebody who lives alone. */
  unless?: string[];
  alone_unless?: string[];
  /** The rules' $0 stands beside it, also when it's lifted. */
  zero_stays?: true;
}

interface Harmless {
  fact: string;
  only_if?: string;
  lifts?: string[];
  lifts_if?: string;
  /** It exempts from the three-month limit by itself (snap-undetermined.ts). */
  settles_time_limit?: true;
}

/** A result that shows what a $0 rests on, and when it does. */
interface ZeroCause {
  cause: string;
  result: string;
  fails: "holds" | "not_holds" | "zero_while_eligible";
  /** Not if this result holds. */
  unless?: string;
}

/** An input that the calculation reads for the same thing. */
interface Instead {
  reads: string;
  /** A "no" says something too, though it's the usual answer. */
  also_no?: true;
  /** Said of a household of several people it leaves open who is meant. */
  about_one_person?: true;
}

interface Lists {
  stops: Stop[];
  adverse: string[];
  harmless: Harmless[];
  harmless_numbers?: Harmless[];
  use_instead?: Record<string, Instead>;
  zero_causes: ZeroCause[];
  /** The first month's results that can be asked for by themselves, with the
   *  facts that they read and the full month's benefit doesn't. */
  first_month_results?: Record<string, string[]>;
  other_results: string[];
}

export const MEMBER_FACTS = table as unknown as {
  conditions: Record<string, Condition>;
  /** What lifts every fact of a kind: the people whom the rule behind it doesn't reach. */
  unless_by_kind: Record<string, string[]>;
  /** Named facts about a rule that a harmless one can lift, with its cause:
   *  beside any other the rules' $0 stands. */
  named_and_lifted: Record<string, string>;
  programs: Record<string, Lists>;
};

const listsFor = (program: CatalogProgram): Lists => MEMBER_FACTS.programs[program.slug] ?? { stops: [], adverse: [], harmless: [], zero_causes: [], other_results: [] };

/** What is stated in one place, and everybody's facts that a condition can
 *  rest on. For a fact about one person those are the person's own and the
 *  household's; for one about the household, also anybody's in it. */
export interface Stated {
  facts: Facts;
  beside: Facts[];
}

export function statedFacts({ facts, members }: Pick<BuildOptions, "facts" | "members">): Stated[] {
  const everyone = memberFacts({ facts, members });
  return [{ facts: facts ?? {}, beside: everyone }, ...(members ?? []).map((member, i) => ({ facts: member.facts ?? {}, beside: [everyone[i]] }))];
}

/** Whether a number says the same as each of these that is stated, and one of
 *  them is. */
function fits(inputs: NonNullable<Condition["fits"]>, beside: Facts[], value: Facts[string]): boolean {
  const agree = inputs.flatMap(({ fact, from }) =>
    beside.filter((own) => !isBlank(own[fact])).map((own) => (from === undefined ? isSame(own[fact], value) : own[fact] === (Number(value) >= from))));
  return agree.length > 0 && agree.every(Boolean);
}

function holds(name: string, beside: Facts[], size: number | null, { kinds, value }: { kinds?: ReadonlySet<string>; value?: Facts[string] } = {}): boolean {
  const condition = MEMBER_FACTS.conditions[name];
  const one = (names: string[] | undefined, test: (value: Facts[string] | undefined) => boolean) => !names || beside.some((own) => names.some((fact) => test(own[fact])));
  const above = (value: Facts[string] | undefined) => Number(value ?? 0) > 0;
  return (
    (!condition.any || condition.any.some((other) => holds(other, beside, size, { kinds, value }))) &&
    !(condition.none_false && one(condition.none_false, (value) => value === false)) && one(condition.true, (value) => value === true) && one(condition.and_true, (value) => value === true) && one(condition.false, (value) => value === false) &&
    one(condition.stated, (value) => value !== undefined) && one(condition.above_zero, above) && !(condition.none_above_zero && one(condition.none_above_zero, above)) &&
    (size ?? 1) >= (condition.size_at_least ?? 1) && (!condition.equals_size || Number(value) === size) && one(condition.same_as, (stated) => !isBlank(stated) && isSame(stated!, value!)) &&
    (!condition.fits || fits(condition.fits, beside, value!)) &&
    (condition.no_age_above === undefined || beside.every((own) => (statedAge(own) ?? 0) <= condition.no_age_above!)) &&
    (!condition.number || condition.number.some(({ fact, from = -Infinity, under = Infinity }) => one([fact], (value) => typeof value !== "boolean" && !isBlank(value) && Number(value) >= from && Number(value) < under))) &&
    (condition.without === undefined || !kinds?.has(condition.without))
  );
}

/** Whether somebody's own facts meet a condition. */
export const meets = (name: string, own: Facts): boolean => holds(name, [own], null);

const isSet = ({ value = true }: Stop, stated: Facts[string] | undefined) =>
  typeof stated === "boolean" ? stated === value : Number(stated ?? 0) > 0;

/** The named facts of one person that stop the amount, each with its sentence
 *  for somebody who lives alone or for one of several. None: the amount stands. */
export function stoppedBy(program: CatalogProgram, own: Facts, alone: boolean): Array<{ fact: string; says: Says }> {
  const { stops, adverse } = listsFor(program);
  const stated = stops.filter((one) => isSet(one, own[one.fact]));
  const kinds = new Set(stated.map(({ kind }) => kind));
  const lifted = (names: string[] = []) => names.some((name) => holds(name, [own], null, { kinds }));
  return [
    ...stated.flatMap((one) => {
      const says = alone ? one.alone : one.several;
      return says === null || lifted(MEMBER_FACTS.unless_by_kind[one.kind]) || lifted(one.unless) || (alone && lifted(one.alone_unless)) ? [] : [{ fact: one.fact, says }];
    }),
    ...adverse.flatMap((name) => (own[name] === true ? [{ fact: name, says: "cannot_tell" as const }] : [])),
  ];
}

const UNUSED = new WeakMap<CatalogProgram, Map<string, Facts[string]>>();
/** The inputs that the calculation doesn't use, with the value it takes. */
export function unusedInputs(program: CatalogProgram): Map<string, Facts[string]> {
  const known = UNUSED.get(program);
  if (known) return known;
  const slots = Object.values(program.inputs).flat();
  const used = new Set(slots.flatMap(({ name, aux }) => (aux ? [] : [name])));
  const found = new Map(slots.flatMap((slot) => (used.has(slot.name) ? [] : [[slot.name, slot.dtype === "bool" ? slot.default === true : slot.default ?? 0] as const])));
  UNUSED.set(program, found);
  return found;
}

/** Whether the rules' $0 stands beside a named fact of somebody who lives
 *  alone, though other facts lift these causes. */
export const keepsZero = (program: CatalogProgram, own: Facts, lifted: ReadonlySet<string>): boolean =>
  stoppedBy(program, own, true).some(({ fact }) => !lifted.has(MEMBER_FACTS.named_and_lifted[fact])) || listsFor(program).stops.some((one) => one.zero_stays && isSet(one, own[one.fact]));

const isBlank = (value: Facts[string] | undefined) => String(value ?? "").trim() === "";
const isSame = (one: Facts[string], other: Facts[string]) =>
  typeof one === "boolean" || typeof other === "boolean" ? one === other : String(one).trim() === String(other).trim() || Number(one) === Number(other);
/** Whether a value says nothing: a blank, a 0, or what the calculation takes. */
const isUsual = (value: Facts[string], usual: Facts[string]) => typeof value === "boolean" || typeof usual === "boolean" ? typeof value !== typeof usual || value === usual : isBlank(value) || Number(value) === 0 || isSame(value, usual);

/** The facts stated in one place that the calculation doesn't use and that have
 *  another value than the one it takes. Those that aren't yes or no count in a
 *  program that has a list for them. */
function unusedFacts(program: CatalogProgram, facts: Facts, lists: Lists): string[] {
  const inputs = unusedInputs(program);
  return Object.entries(facts).flatMap(([name, value]) => {
    const usual = inputs.get(name);
    return usual === undefined || isUsual(value, usual) || lists.stops.some((one) => one.fact === name && one.harmless === value) || (typeof usual !== "boolean" && !lists.harmless_numbers) ? [] : [name];
  });
}

/** The entries of the harmless facts stated in one place. */
function harmlessIn(program: CatalogProgram, { facts, beside }: Stated, size: number | null, lists: Lists): Harmless[] {
  const unused = new Set(unusedFacts(program, facts, lists));
  return [...lists.harmless.filter(({ fact }) => facts[fact] === true), ...(lists.harmless_numbers ?? [])]
    .filter(({ fact, only_if }) => unused.has(fact) && (only_if === undefined || holds(only_if, beside, size, { value: facts[fact] })));
}

/** The facts stated in one place for which the calculation reads another input,
 *  each with what is stated under that name. */
function repeatedFacts(program: CatalogProgram, { facts, beside }: Stated, size: number | null, lists: Lists): Array<{ fact: string; reads: string; values: Facts[string][] }> {
  const unused = new Set(unusedFacts(program, facts, lists));
  return Object.entries(lists.use_instead ?? {}).flatMap(([fact, { reads, also_no, about_one_person }]) =>
    (unused.has(fact) || (also_no && facts[fact] === false)) && !(about_one_person && (size ?? 1) > 1)
      ? [{ fact, reads, values: beside.map((own) => own[reads]).filter((value) => !isBlank(value)) }] : []);
}

/** A fact stated under a name for which the calculation reads another. */
export interface Misnamed {
  reads: string;
  value: Facts[string];
  /** The place in the list of the member of whom it was said, or null for one said of the household. */
  member: number | null;
  /** Nothing is stated under the other name. */
  alone: boolean;
}

export const misnamedFacts = (program: CatalogProgram, options: Pick<BuildOptions, "facts" | "members">, size: number | null, lists: Lists = listsFor(program)): Misnamed[] =>
  statedFacts(options).flatMap((stated, i) =>
    repeatedFacts(program, stated, size, lists).map(({ fact, reads, values }) => ({ reads, value: stated.facts[fact], member: i === 0 ? null : i - 1, alone: values.length === 0 })));

/** The name under which the calculation reads a fact. One about one person says
 *  of a household of several nobody's. */
export function readName(program: CatalogProgram, name: string, size: number | null): string {
  const other = listsFor(program).use_instead?.[name];
  return other && !(other.about_one_person && (size ?? 1) > 1) ? other.reads : name;
}

/** Whether a call states an input for a member, or for the household, with one
 *  of these values, or with any. */
export const states = (options: Pick<BuildOptions, "facts" | "members">, input: string, member: number | null, values?: Facts[string][]): boolean =>
  memberFacts(options).some((own, i) => (member === null || member === i) && !isBlank(own[input]) && (!values || values.some((value) => isSame(own[input], value))));

/** Whether a call states the same value under the name that the calculation
 *  reads, for the same member or for the household. */
export const isNamed = ({ reads, value, member }: Misnamed, options: Pick<BuildOptions, "facts" | "members">): boolean => states(options, reads, member, [value]);

/** The call with each such fact under the name that the calculation reads. No
 *  result comes from it: it shows what else in the call stops SNAP. */
export function underReadNames(options: BuildOptions, size: number | null, lists: Lists = listsFor(options.program)): BuildOptions {
  const [household, ...members] = statedFacts(options).map((stated) => {
    const facts = { ...stated.facts };
    for (const { fact, reads, values } of repeatedFacts(options.program, stated, size, lists)) {
      if (values.length === 0) facts[reads] = facts[fact];
      delete facts[fact];
    }
    return facts;
  });
  return { ...options, facts: household, members: options.members?.map((member, i) => ({ ...member, facts: members[i] })) };
}

/** Whether one of the facts stated in one place is on no list: nobody knows
 *  which way it goes. `asked` is a result that is looked up by itself: what it
 *  reads isn't unused there. The catalog doesn't say what a result reads, so
 *  this holds for the first month's. */
export function hasUnlistedFact(program: CatalogProgram, stated: Stated, size: number | null, asked = "", lists: Lists = listsFor(program)): boolean {
  const listed = new Set([
    ...(lists.first_month_results?.[asked] ?? []),
    ...lists.stops.filter((one) => isSet(one, stated.facts[one.fact])).map(({ fact }) => fact),
    ...lists.adverse.filter((fact) => stated.facts[fact] === true),
    ...harmlessIn(program, stated, size, lists).map(({ fact }) => fact),
  ]);
  // Under the name that the calculation reads the same value counts, said of anybody whom the fact can be about; another one leaves it open.
  for (const { fact, values } of repeatedFacts(program, stated, size, lists)) {
    if (values.length > 0 && !values.some((value) => isSame(value, stated.facts[fact]))) return true;
    if (values.length > 0) listed.add(fact);
  }
  return unusedFacts(program, stated.facts, lists).some((name) => !listed.has(name));
}

/** The causes of a $0 that the facts stated in one place could lift. */
export function liftedBy(program: CatalogProgram, stated: Stated, size: number | null, lists: Lists = listsFor(program)): string[] {
  return harmlessIn(program, stated, size, lists).flatMap(({ lifts = [], lifts_if }) => (lifts_if === undefined || holds(lifts_if, stated.beside, size) ? lifts : []));
}

/** Whether a fact exempts somebody who lives alone from the three-month limit. */
export const settlesTimeLimit = (program: CatalogProgram, own: Facts): boolean =>
  harmlessIn(program, { facts: own, beside: [own] }, 1, listsFor(program)).some((one) => one.settles_time_limit);

/** The results that show what a $0 of the rules rests on. */
export const zeroCauses = (program: CatalogProgram): ZeroCause[] => listsFor(program).zero_causes;

/** Whether a result is about how the office handles a case. One that isn't
 *  listed, also a new one, counts as one on who gets SNAP or how much. */
export const isOtherResult = (program: CatalogProgram, name: string): boolean => listsFor(program).other_results.includes(name);
