/**
 * No SNAP answer for a household in which somebody can't get SNAP.
 *
 * The pinned rules can turn one such member into $0 for the whole family,
 * though the others may still qualify. So the tools withhold the result
 * (compute's and every looked-up one) when a fact says that a member can't get
 * it, when the rules find a member who fails the citizenship, Social Security
 * number, student or work rule, or when that can't be checked for everybody.
 * They withhold it as well when a fact is stated that the calculation doesn't
 * use and that isn't listed as harmless, and a $0 that a listed one could lift
 * (snap-member-facts.ts). Those two leave a result on how the office handles a
 * case (faster service, a notice).
 * A person living alone gets the rules' answer, unless it's open
 * (snap-undetermined.ts) or a fact leaves open whether this person can get
 * SNAP: the rules read few of these facts, so only a $0 of theirs goes out.
 */
import { STATE_NAMES } from "./state-names";
import { getProgram, type CatalogOutput, type CatalogProgram } from "./catalog";
import { EngineError, readOutput, type ExecutionRequest } from "./engine";
import { quickRun } from "./quick-runs";
import { buildRequest, evaluationMonth, FEDERAL_WAGE, federalWage, GENERAL_WAGE, isMemberCountSlot, queryKey, type BuildOptions, type Facts, type MemberSpec } from "./request-builder";
import { RENT_MANAGING, statedInstead } from "./snap-added-facts";
import { memberFacts, statedAge, type Household } from "./snap-household";
import { hasUnlistedFact, isOtherResult, keepsZero, liftedBy, meets, readName, statedFacts, states, stoppedBy, zeroCauses, type Says } from "./snap-member-facts";

const HIGHER_LIMIT = "calfresh_mce_member_household_exclusion_applies";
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
  [HIGHER_LIMIT]: "not_holds",
};

/** The member rules of a program that decide who counts in the household. */
export function memberRules(program: CatalogProgram): CatalogOutput[] {
  const gates = new Set(
    program.relations.filter((r) => r.related_entity === program.member_entity).flatMap((r) => r.gate_judgments ?? [])
  );
  return program.outputs.filter((o) => o.entity === program.member_entity && gates.has(o.name) && Object.hasOwn(MEMBER_RULES, o.name));
}

export const MEMBER_CANNOT_GET_SNAP =
  "Axiom can't calculate SNAP yet for a household where one member may not qualify. The others may still qualify, so please ask your SNAP office.";

/** The same for somebody who lives alone, where a fact is about everybody, or
 *  where the calculation doesn't use one. */
export const CANNOT_TELL =
  "I can't tell from these answers whether you qualify for SNAP right now. Your local SNAP office can check your eligibility and any exceptions that apply.";
/** And where a missing report is all that stands in the way. */
export const WITHOUT_REPORT =
  "A missing report can affect your SNAP benefits. Please ask your local SNAP office whether you can still submit it or have your benefits continued.";

const SENTENCES: Record<Says, string> = { member: MEMBER_CANNOT_GET_SNAP, cannot_tell: CANNOT_TELL, missing_report: WITHOUT_REPORT };

export type MemberRefusal = {
  error: string;
  kind: "member_cannot_get_snap" | "members_missing" | "student_facts_missing";
  program: string;
  ask?: string;
  hint: string;
  /** Only amounts and answers on who gets SNAP are withheld (isOtherResult). */
  other_results_stand?: true;
  /** A later call of the same answer can still correct it (tools.ts). */
  until_corrected?: true;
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

/** Household identity is independent of income, order and the names of the age slots. */
type Home = Household & { program: string | CatalogProgram };
export function homeOf(call: Home) {
  const program = typeof call.program === "string" ? call.program : call.program.slug;
  const all = memberFacts(call).map(statedAge).sort((a, b) => (a ?? -1) - (b ?? -1));
  // People without an age are no more than none: a call can leave out the ages in either way.
  const ages = all.some((age) => age !== null) ? all : [];
  const size = householdSize(call) ?? (ages.length > 0 ? 1 : null);
  return { program, size, ages };
}
export const homeKey = (call: Home) => JSON.stringify(homeOf(call));
/** The household and the month: what is refused for January says nothing of February. */
export function monthKey(call: Home & { period?: string }): string {
  return homeKey(call) + evaluationMonth(typeof call.program === "string" ? getProgram(call.program) : call.program, call.period);
}
/** Whether a later call is about the same household. It can leave out the size, or somebody's age. */
export function sameHome(first: Home, later: Home): boolean {
  if (homeKey(first) === homeKey(later)) return true;
  const [one, two] = [homeOf(first), homeOf(later)];
  const ages = [...one.ages];
  return one.program === two.program && (two.size ?? one.size) === one.size
    && two.ages.every((age) => age === null || (ages.includes(age) && ages.splice(ages.indexOf(age), 1).length > 0));
}

export function homeLabel(call: Home): string {
  const { program, size, ages } = homeOf(call);
  const state = STATE_NAMES[program.split("-")[1]]?.[0].replace(/\b\w/g, (c) => c.toUpperCase()) ?? "United States";
  const people = size ? `${size} ${size === 1 ? "person" : "people"}` : "size unknown";
  const known = ages.filter((age) => age !== null).map(String);
  if (!known.length || known.length < (size ?? 0)) known.push("unknown");
  return `${state}, ${people}, ${size === 1 ? "age" : "ages"} ${known.join(", ")}`;
}

const COLLEGE = "enrolled_in_college_or_university_degree_program";
const TRADE_SCHOOL = "enrolled_in_business_technical_trade_or_vocational_school_requiring_high_school_diploma";
const HALF_TIME = "enrolled_at_least_half_time";
export const MONTHS_USED = "snap_abawd_countable_months_in_three_year_period";
/** The months a person has used up. */
export const monthsUsed = (facts: Facts) => Number(facts[MONTHS_USED] ?? 0);

/** Whether the facts put a person in college under any of the inputs' names;
 *  the student rule reads only two of them. */
export const inCollege = (facts: Facts) =>
  Object.entries(facts).some(
    ([name, value]) =>
      value === true &&
      (name === TRADE_SCHOOL || (/higher_education|college|university/.test(name) && !/is_not_institution|^other_household_member/.test(name)))
  );
const fullTimeStudent = (facts: Facts) => facts.member_is_full_time_student === true || facts.student_is_full_time_student === true;

/** Whether a fact says a number. A blank one doesn't, and neither does "student_age: false". */
export const isNumber = (value: unknown) => typeof value !== "boolean" && String(value ?? "").trim() !== "" && Number.isFinite(Number(value));
export const ageOf = (facts: Facts) => statedAge(Object.fromEntries(Object.entries(facts).filter(([, value]) => isNumber(value))));
export const CERTIFIED_UNFIT = "member_medically_certified_physically_or_mentally_unfit_for_employment";
const UNFIT = "member_physically_or_mentally_unfit_for_employment";
/** "60 or over or disabled" means disabled for somebody whose stated age is under 60. */
export const tooIll = (facts: Facts) =>
  facts[UNFIT] === true || facts.member_receives_blindness_or_disability_benefits === true ||
  (facts.snap_member_is_elderly_or_disabled === true && (ageOf(facts) ?? 60) < 60);

const [AGE, STUDENT_AGE] = ["member_age", "student_age"];
export const STUDENT_UNFIT = "student_physically_or_mentally_unfit";

/** Whether the student rule has nothing to decide: the term hasn't begun, or it's said that the student rule is met. */
const outsideStudentRule = (own: Facts) => meets("outside_the_student_rule", own);
/** Whether it decides about somebody in college. Below half time it doesn't either. */
export const underStudentRule = (own: Facts) => own[HALF_TIME] !== false && !outsideStudentRule(own);

export const UNDER_18 = "member_is_under_age_eighteen";
/** Hours of work a week, as the general rule and the students' rule name them: all, paid, and in a business of one's own. */
export const WORK_HOURS = ["member_weekly_work_hours", "student_paid_employment_hours_per_week", "student_self_employment_hours_per_week"];
export const ABAWD_HOURS = ["member_abawd_weekly_work_hours", "member_abawd_monthly_work_hours"];

export const OWN_PAY = "student_self_employment_weekly_earnings";
/** Somebody's pay for a week, from a job or from a student's own business. */
export const WEEKLY_PAY = ["member_weekly_wages", OWN_PAY];
/** Whether a student works 20 hours a week in a business of their own, which exempts them only from a weekly pay of 20
 *  times the federal minimum wage on (7 CFR 273.5(b)(5)). */
const ownBusiness = (facts: Facts) => inCollege(facts) && Number(facts[WORK_HOURS[2]] ?? 0) >= 20;
/** And nobody has stated the pay. The rules let everybody in without it. */
export const ownPayOpen = (facts: Facts) => ownBusiness(facts) && !isNumber(facts[OWN_PAY]);

/** What a person's facts settle for a rule that reads it under a name of its
 *  own: under 18 there's no wait after immigrating (8 U.S.C. 1612(a)(2)(J)), and
 *  20 hours of work a week are enough for the time limit (7 CFR
 *  273.24(a)(1)(i)), which matters from three months used. What is stated
 *  under those names stays. */
function settledBy(own: Facts): Facts {
  const [all, ...each] = WORK_HOURS.map((name) => (isNumber(own[name]) ? Number(own[name]) : null));
  const hours = all ?? Math.max(...each.map((some) => some ?? 0));
  const unsaid = (name: string) => String(own[name] ?? "").trim() === "";
  return {
    ...(own.member_is_us_citizen === false && unsaid(UNDER_18) && (ageOf(own) ?? 18) < 18 && { [UNDER_18]: true }),
    ...(monthsUsed(own) >= 3 && hours >= 20 && ABAWD_HOURS.every(unsaid) && { [ABAWD_HOURS[0]]: hours }),
    ...(inCollege(own) && unfitStudent(own)),
  };
}

/** A call with what each person's facts settle, and with a student's. The engine takes whole hours of managing a
 *  rented-out property, to the nearest: 19.5 would be 20. The one
 *  minimum wage in it is the federal one: it's set for whoever's weekly pay from
 *  a business of their own is stated, because a student is exempt from 20 times
 *  that wage on (7 CFR 273.5(b)(5)). Without the pay nothing is set. */
export function withSettledFacts(given: BuildOptions): BuildOptions {
  const { program } = given;
  const wage = federalWage(program);
  const sent = (own?: Facts) =>
    own && Object.fromEntries(Object.entries(own).filter(([name, value]) => wage === null || ![FEDERAL_WAGE, GENERAL_WAGE].includes(name) || Number(value) === wage).map(([name, value]) => [name, name === RENT_MANAGING && isNumber(value) ? Math.floor(Number(value)) : value]));
  const options = { ...given, facts: sent(given.facts), members: given.members?.map((member) => ({ ...member, facts: sent(member.facts) })) };
  const { facts, members } = options;
  // An input that no result reads settles nothing.
  const known = new Set((program.inputs[program.member_entity ?? ""] ?? []).filter(({ aux }) => !aux).map(({ name }) => name));
  const added = memberFacts({ facts, members }).map((own) => (program.program_id === "snap" ? Object.fromEntries(Object.entries({ ...settledBy(own), ...(wage !== null && isNumber(own[OWN_PAY]) && { [FEDERAL_WAGE]: wage }) }).filter(([name]) => known.has(name))) : {}));
  if (added.every((one) => Object.keys(one).length === 0)) return withStudentFacts(options);
  return withStudentFacts(members?.length ? { ...options, members: members.map((member, i) => ({ ...member, facts: { ...member.facts, ...added[i] } })) } : { ...options, facts: { ...facts, ...added[0] } });
}

const saysIll = (own: Facts) => tooIll(own) || own[CERTIFIED_UNFIT] === true;
/** A word that the person can work, under the name of the general rule or of the students' rule. */
const saysAble = (own: Facts) => own[UNFIT] === false || own[STUDENT_UNFIT] === false;
/** A student who is unfit for work is exempt at any age (7 CFR 273.5(b)(2)). Who is said to be able to work isn't taken for unfit. */
const unfitStudent = (own: Facts): Facts => (saysIll(own) && !saysAble(own) && own[STUDENT_UNFIT] === undefined ? { [STUDENT_UNFIT]: true } : {});
/** An illness, a disability or benefits for one, and a word that the person can work. */
export const illAndAble = (own: Facts) => saysIll(own) && saysAble(own) && own[STUDENT_UNFIT] !== true;

/** The age of a student who lives alone, under the name the student rule reads
 *  when it applies (7 CFR 273.5(b)(1), MPP 63-406.12, 10 CCR 2506-1, 4.306.1). */
function withStudentFacts(options: BuildOptions): BuildOptions {
  const { program, facts, members } = options;
  if (program.program_id !== "snap" || householdSize(options) !== 1) return options;
  const [own] = memberFacts({ facts, members });
  if (!inCollege(own)) return options;
  // Two ages that differ stay for the check on them.
  const outside = outsideStudentRule(own) && !agesDiffer(own);
  const [from, to] = outside ? [STUDENT_AGE, AGE] : [AGE, STUDENT_AGE];
  const added: Facts = isNumber(own[from]) && !isNumber(own[to]) ? { [to]: own[from] } : {};
  const known = new Set((program.inputs[program.member_entity ?? ""] ?? []).map(({ name }) => name));
  if (!Object.keys(added).every((name) => known.has(name))) return options;
  const sent = (stated: Facts = {}): Facts => Object.fromEntries(Object.entries(stated).filter(([name]) => !outside || name !== STUDENT_AGE));
  return members?.length ? { ...options, facts: sent(facts), members: [{ ...members[0], facts: { ...sent(members[0].facts), ...added } }] } : { ...options, facts: { ...sent(facts), ...added } };
}
/** Whether a student's age is stated twice, with two values. For anybody else
 *  the student rule's own age decides nothing. */
const agesDiffer = (own: Facts) => inCollege(own) && isNumber(own[AGE]) && isNumber(own[STUDENT_AGE]) && Number(own[AGE]) !== Number(own[STUDENT_AGE]);

/** Whether a call says all that an earlier one said, of the household and of
 *  each person in the same place. The app itself adds or leaves out the student
 *  rule's own age, but not one that differs from the usual one. The name that
 *  the calculation reads says the same, and so does the list for a number of
 *  people that isn't stated. What the earlier one's other facts settled by
 *  themselves (settledBy) doesn't have to be said. */
export function saysAll(options: BuildOptions, earlier: BuildOptions): boolean {
  const [now, before] = [memberFacts(options), memberFacts(earlier)];
  return now.length >= before.length && before.every((own, i) =>
    Object.keys(own).every((name) => {
      if (name === STUDENT_AGE && !agesDiffer(own)) return ageOf(now[i]) === ageOf(own);
      if (String(own[name] ?? "").trim() === "") return true;
      if (settledBy({ ...own, [name]: "" })[name] === own[name] && String(now[i][name] ?? "").trim() === "") return true;
      if (isMemberCountSlot({ name, dtype: "integer" })) return householdSize(options) === householdSize(earlier) && Number(own[name]) === Number(now[i][name] ?? householdSize(options));
      return [name, readName(options.program, name, householdSize(earlier))].some((one) => states({ facts: now[i] }, one, null, [own[name]]));
    }));
}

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
  const months = monthsUsed(facts);
  if (months >= 3) added[MONTHS_USED] = Math.max(months, 4);
  return added;
}

/** A word that lets a student in: that this person can't work (7 CFR 273.5(b)(2)), or works 20 paid hours a week, or
 *  20 hours in a business that brings 20 times the federal minimum wage ((b)(5)). A disability or benefits for one don't say it. */
const saysExempt = (own: Facts, wage: number | null) =>
  [UNFIT, CERTIFIED_UNFIT, STUDENT_UNFIT].some((name) => own[name] === true) ||
  Number(own[WORK_HOURS[1]] ?? 0) >= 20 || (wage !== null && ownBusiness(own) && Number(own[OWN_PAY] ?? 0) >= 20 * wage);

/** Whether every student in a household of several passes the member rules on the facts as the call sent them, or
 *  has a word that lets them in. What the app reads into an illness doesn't count here. */
async function studentsCount(sent: BuildOptions, size: number | null): Promise<boolean> {
  const { program, facts } = sent;
  const listed: MemberSpec[] = sent.members?.length ? sent.members : [{}];
  const everyone = memberFacts({ facts, members: listed });
  const wage = federalWage(program);
  const open = listed.filter((_, i) => inCollege({ ...everyone[i], ...readStrictly(everyone[i]) }) && !saysExempt(everyone[i], wage));
  return open.length === 0 || (await everybodyPasses({ ...sent, members: open }, size, true, true)) === true;
}

/** Whether every listed member passes the member rules, on the facts as sent
 *  or with what they leave open filled in (readStrictly). `said` leaves out what
 *  the app reads into an illness. Null when the rules gave no answer for one of them. */
export async function everybodyPasses(options: BuildOptions, size: number | null, strictly = true, said = false): Promise<boolean | null> {
  const { program } = options;
  // As sent: whether the person passes, not whether California's higher limit is open.
  const rules = memberRules(program).filter(({ name }) => strictly || name !== HIGHER_LIMIT);
  const known = new Set((program.inputs[program.member_entity ?? ""] ?? []).map((s) => s.name));
  // A household given only by its size shares its facts: one check covers it.
  const listed: MemberSpec[] = options.members?.length ? options.members : Array.from({ length: Math.min(size ?? 1, 20) }, () => ({}));
  const everyone = memberFacts({ facts: options.facts, members: listed });
  const wage = federalWage(program);
  // The student rule compares weekly earnings with 20 times the federal minimum wage (7 CFR 273.5(b)(5)).
  const strict = (own: Facts): Facts => {
    const read = readStrictly(own), all = { ...own, ...read };
    // An illness counts here too.
    return { ...read, ...(!said && inCollege(all) && unfitStudent(own)), ...(wage !== null && ownBusiness(all) && { [FEDERAL_WAGE]: wage }) };
  };
  const members = listed.map((member, i) => ({
    ...member,
    facts: {
      ...member.facts,
      ...(strictly && Object.fromEntries(Object.entries(strict(everyone[i])).filter(([name]) => known.has(name)))),
    },
  }));
  const built = buildRequest({ ...options, members, extraOutputs: undefined, outputsOverride: [], memberChecks: rules.map((r) => r.name), mode: "fast" });
  try {
    const { results } = await quickRun({ ...options, members }, built.request);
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

/** The sentence that stands in place of an amount because of the facts, or
 *  null. For somebody who lives alone a missing report has its own, if nothing
 *  else stands in the way; with others the one that names no others goes first. */
function stoppedByFacts({ program, facts, members }: BuildOptions, alone: boolean): string | null {
  const everyone = memberFacts({ facts, members });
  const says = everyone.flatMap((own) => stoppedBy(program, own, alone).map((one) => one.says));
  // A fact that no rule reads has a sentence of its own. Somebody who may be out for another reason goes before it.
  if (says.length === 0) return statedInstead(program.slug, [facts ?? {}, ...everyone]).map(({ instead }) => instead).join(" ") || null;
  return SENTENCES[says.includes("cannot_tell") ? "cannot_tell" : says[0]];
}

/** What a check gives that couldn't read what it compares: all that it decides on. No reason of its own is known to hold then. */
export class Unchecked extends Set<string> {}
export const NOT_CHECKED = "I couldn't check this result just now, so it isn't given. Please ask again in a few minutes, or ask your State's SNAP office.";

/** Results of the rules on the facts as sent, by name, those about a person for
 *  the first one: a judgment's outcome or a number. Null when the engine gives none. */
export async function readResults(options: BuildOptions, names: string[]): Promise<{ values: Record<string, string | number | undefined>; request: ExecutionRequest } | null> {
  const { request, queried } = buildRequest({ ...options, extraOutputs: undefined, outputsOverride: names, memberChecks: [], mode: "fast" });
  try {
    const { results } = await quickRun(options, request);
    const read = (name: string) => {
      const key = queryKey(queried.find((output) => output.name === name)!);
      const value = results.find((result) => result.outputs?.[key])?.outputs[key];
      const found = value && readOutput(value);
      return found?.outcome ?? found?.numeric;
    };
    return { values: Object.fromEntries(names.map((name) => [name, read(name)])), request };
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return null;
  }
}

/** A household's benefit for a full month and the maximum for its size, by the
 *  rules on the facts as sent. Null when the engine gives no benefit. */
export async function fullMonth(options: BuildOptions): Promise<{ benefit: number; maximum: number; request: ExecutionRequest } | null> {
  const found = await readResults(options, ["snap_eligible", "snap_monthly_allotment", "snap_maximum_allotment"]);
  if (!found) return null;
  const { snap_eligible, snap_monthly_allotment, snap_maximum_allotment } = found.values;
  const benefit = snap_eligible === "not_holds" ? 0 : snap_monthly_allotment;
  if (typeof benefit !== "number") return null;
  return { benefit, maximum: Number(snap_maximum_allotment), request: found.request };
}

/** An amount of SNAP that the rules work out before they decide who gets it. */
export const isAllotment = (program: CatalogProgram, name: string): boolean =>
  program.program_id === "snap" && /^(?!.*(income|max_|maximum|minimum_(benefit|monthly))).*(allotment|benefit)/.test(name) && program.outputs.some((output) => output.name === name && output.unit === "USD");
/** Whether a result is such an amount above $0 beside the $0 of somebody who
 *  lives alone and may not get SNAP. Beside a fact that says so only the rules'
 *  $0 goes out (memberRefusal). */
export const besideNothing = (options: BuildOptions, name: string, value: unknown): boolean =>
  typeof value === "number" && value > 0 && isAllotment(options.program, name) && householdSize(options) === 1 && stoppedByFacts(options, true) !== null;

/** Whether somebody lives alone and may not get SNAP: a fact says so, or $0
 *  comes from one of the member rules. */
export const aloneWithoutSnap = async (options: BuildOptions, benefit: number): Promise<boolean> =>
  householdSize(options) === 1 && (stoppedByFacts(options, true) !== null || (benefit === 0 && (await everybodyPasses(options, 1, false)) === false));

/** Whether the rules' $0 could be an amount because of a stated fact: everything
 *  that it rests on (zero_causes in snap-member-facts.json) is something that
 *  such a fact lifts, or the results don't show what it rests on, or whether it's $0. Beside a named
 *  fact the $0 stands, unless that one is lifted itself. With several people
 *  everybody passes the member rules by now. */
async function zeroMayBeLifted(options: BuildOptions, size: number | null): Promise<boolean> {
  const { program, facts, members } = options;
  const lifted = liftedCauses(options, size);
  if (lifted.size === 0) return false;
  if (size === 1 && keepsZero(program, memberFacts({ facts, members })[0], lifted)) return false;
  const month = await fullMonth(options);
  if (month?.benefit !== 0) return month === null;
  const failing = await failingCauses(options);
  if (failing === null || failing.every((cause) => lifted.has(cause))) return true;
  if (size !== 1 || !failing.some((cause) => lifted.has(cause))) return false;
  // The rest can rest on the person: a limit on savings counts for nobody who is categorically eligible, and only somebody who can get SNAP is.
  return (await fullMonth(letIn(options)))?.benefit !== 0;
}

/** The causes of a $0 that a stated fact could lift. */
export const liftedCauses = ({ program, facts, members }: BuildOptions, size: number | null): ReadonlySet<string> =>
  new Set(statedFacts({ facts, members }).flatMap((stated) => liftedBy(program, stated, size)));

/** What lets somebody pass a rule about the person, whatever else is stated. */
const LETS_IN: Record<string, Facts> = {
  work_rules: { [UNFIT]: true },
  time_limit: { [CERTIFIED_UNFIT]: true },
  student_rule: { [STUDENT_UNFIT]: true },
  status_rule: { member_is_us_citizen: true },
  number_rule: { member_later_provided_ssn_ending_disqualification: true },
};

/** The call of somebody who lives alone as if the rules about the person that a
 *  stated fact could lift were met. A $0 that stands beside that fact stays. */
export function letIn(options: BuildOptions): BuildOptions {
  const { program, facts, members } = options;
  const lifted = liftedCauses(options, 1);
  const added = Object.assign({}, ...Object.entries(LETS_IN).map(([cause, met]) => (lifted.has(cause) ? met : {}))) as Facts;
  if (Object.keys(added).length === 0 || keepsZero(program, memberFacts({ facts, members })[0], lifted)) return options;
  return { ...options, members: [{ ...members?.[0], facts: { ...members?.[0]?.facts, ...added } }] };
}

/** What the rules' $0 rests on, or null where the results don't show it. */
async function failingCauses(options: BuildOptions): Promise<string[] | null> {
  const { program } = options;
  const causes = zeroCauses(program);
  const names = [...new Set(["snap_eligible", ...causes.flatMap(({ result, unless }) => (unless ? [result, unless] : [result]))])];
  // The engine answers for people and for the household in runs of their own.
  const personal = (name: string) => program.outputs.some((output) => output.name === name && output.entity === program.member_entity);
  const found = await Promise.all([names.filter(personal), names.filter((name) => !personal(name))].map((some) => readResults(options, some)));
  const results = Object.assign({}, ...found.map((one) => one?.values)) as Record<string, string | number | undefined>;
  if (causes.some(({ result }) => results[result] === undefined)) return null;
  return causes.filter(({ result, fails, unless }) =>
    (fails === "zero_while_eligible" ? results[result] === 0 && results.snap_eligible === "holds" : results[result] === fails) && !(unless && results[unless] === "holds")).map(({ cause }) => cause);
}

/** What stands in place of a SNAP result that a stated fact leaves open. A
 *  result on how the office handles a case stays. */
export const leftOpen = (program: CatalogProgram): MemberRefusal => ({
  error: CANNOT_TELL,
  kind: "member_cannot_get_snap",
  program: program.slug,
  hint:
    "Reply with the sentences in `error`, word for word. Give no amount, and don't say who can or can't get it. Don't call again without the fact. Only a result on how the office handles a case, such as faster service, stands: give what `other_results` holds, or look it up by itself.",
  other_results_stand: true,
});

/** Why a SNAP result may not be given for this household, or null. `sent` are the facts as the call has them, before
 *  the app settled any (withSettledFacts). */
export async function memberRefusal(options: BuildOptions, sent = options): Promise<MemberRefusal | null> {
  const { program, facts, members, outputsOverride } = options;
  if (program.program_id !== "snap") return null;
  const size = householdSize(options);
  const everyone = memberFacts({ facts, members });
  const stopped = stoppedByFacts(options, size === 1);
  const instead = statedInstead(program.slug, [facts ?? {}, ...everyone]);
  const besides = instead.map(({ hint = "" }) => hint).join("");
  // The facts that the calculation doesn't use leave a result on how the office handles a case.
  const onSnap = !outputsOverride?.length || outputsOverride.some((name) => !isOtherResult(program, name));
  const open = leftOpen(program);
  // A member who can't get SNAP goes first: that sentence says more.
  if (onSnap && !(stopped && size !== null && size > 1) && (everyone.some(agesDiffer) || statedFacts({ facts, members }).some((stated) => hasUnlistedFact(program, stated, size, outputsOverride?.length === 1 ? outputsOverride[0] : undefined)))) return open;
  if (size === 1) {
    // The refusal doesn't hang on this run: only a $0 that the rules give goes before it.
    const canRaise = instead.some(({ can_raise }) => can_raise);
    if (stopped && (canRaise || (await fullMonth(options).catch(() => null))?.benefit !== 0)) {
      return {
        error: stopped,
        kind: "member_cannot_get_snap",
        program: program.slug,
        hint: `Reply with the sentences in \`error\`, word for word. Give no amount, and don't say whether this person can get it. Don't call again without the fact.${besides}`,
      };
    }
    if (onSnap && (await zeroMayBeLifted(options, size))) return open;
    const student = everyone[0];
    if (!inCollege(student) || !underStudentRule(student)) return null;
    const missing = [
      ...(ageOf(student) === null && student.member_is_under_age_eighteen !== true ? ["how old is the student"] : []),
      ...(student[HALF_TIME] !== true ? ["is the student enrolled at least half time"] : []),
    ];
    if (missing.length === 0) return null;
    const ask = `${missing[0][0].toUpperCase()}${missing.join(", and ").slice(1)}?`;
    return {
      error: `Axiom needs ${missing.length > 1 ? "two more answers" : "one more answer"} before it calculates SNAP. ${ask}`,
      kind: "student_facts_missing",
      program: program.slug,
      ask,
      hint: `Nothing was calculated. If the user already said it, send it on that member and call again: the age as ${AGE}, and ${HALF_TIME} true or false, with ${COLLEGE} or ${TRADE_SCHOOL}. Otherwise ask and wait; give no amount or eligibility opinion meanwhile.`,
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
  if (!stopped && (await Promise.all([everybodyPasses(options, size), studentsCount(sent, size)])).every((one) => one === true)) return onSnap && (await zeroMayBeLifted(options, size)) ? open : null;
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
    error: stopped ?? MEMBER_CANNOT_GET_SNAP,
    kind: "member_cannot_get_snap",
    program: program.slug,
    hint:
      `Reply with the sentences in \`error\`, word for word. Give no amount, not for part of the household either, and don't say who can or can't get it. Don't call again without that member or without the fact.${besides}`,
  };
}
