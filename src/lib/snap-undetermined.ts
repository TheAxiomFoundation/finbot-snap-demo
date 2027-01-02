/**
 * No "$0" and no "not eligible" from SNAP rules that leave a way to qualify out,
 * and no answer at all where the rules turn on a fact that nobody would know to
 * give (OPEN_CASES).
 *
 * Colorado takes households up to a higher gross income limit, most of them
 * without a savings limit. The pinned rules apply the lower limit and the
 * savings limit to everybody (the input that would lift them also lifts them
 * for members who bar the household, so the assistant can't set it). A result
 * that somebody qualifies holds either way; one that nobody does may be wrong.
 */
import { EngineError, readOutput } from "./engine";
import { PAY_TO_MONTH } from "./grounding";
import { quickRun } from "./quick-runs";
import { buildRequest, FEDERAL_WAGE, queryKey, resolveOutput, type BuildOptions, type Facts } from "./request-builder";
import { memberFacts, statedAge, type HouseholdQuestion } from "./snap-household";
import { settlesTimeLimit } from "./snap-member-facts";
import type { Need } from "./snap-needs";
import {
  ABAWD_HOURS, ageOf, CERTIFIED_UNFIT, everybodyPasses, householdSize, illAndAble, inCollege, isNumber, letIn, monthsUsed, MONTHS_USED, NOT_CHECKED, OWN_PAY, ownPayOpen, readResults, STUDENT_UNFIT, tooIll, UNDER_18, underStudentRule, WEEKLY_PAY, WORK_HOURS,
} from "./snap-members";

/** What the visitor reads in place of the result, by program. */
export const UNDETERMINED: Readonly<Record<string, string>> = {
  "us-co-snap":
    "Axiom can't tell yet whether this household can get SNAP in Colorado. Colorado has a higher income limit and often no savings limit, so please ask your county office.",
};

const GREEN_CARD = "member_is_lawful_permanent_resident";
const NO_WAIT = ["member_is_refugee", "member_is_asylee", "member_has_deportation_or_removal_withheld"];
/** Earnings of 30 times the federal minimum wage a week, $217.50, exempt somebody from the time limit
 *  (7 U.S.C. 2015(d)(2)(E), (o)(3)(D)). The rules read that from the weekly wages only. $943 a month is
 *  enough in both ways of counting: $217.50 x 4.3 is $935.25, and x 52 / 12 it's $942.50. A weekly wage
 *  or no hours of work stated beside it leave it unclear. To doubt a $0 it's enough what the fewest paydays
 *  of a month bring: four of $217.50 are $870, and two of $435 are the same. */
const EXEMPT_MONTHLY_EARNINGS = 943;
const MAYBE_EXEMPT_MONTHLY_EARNINGS = 870;
const GAVE_UP_WORK = "member_voluntarily_quit_or_reduced_work_below_30_hours_without_good_cause";
// A job and a business count together for the weekly exemption (7 CFR 273.7(b)(1)(vii)); the rules read the job's pay alone.
const businessExempts = (facts: Facts) => {
  const [job, business] = WEEKLY_PAY.map((name) => Number(facts[name] ?? 0));
  return monthsUsed(facts) > 3 && job < 217.50 && job + business >= 217.50;
};
const EARNINGS = ["snap_gross_monthly_earned_income", "snap_countable_earned_income"];
const earnsEnough = (facts: Facts, household: Facts, least = EXEMPT_MONTHLY_EARNINGS) => {
  const hours = [...WORK_HOURS, ...ABAWD_HOURS].map((name) => facts[name]).filter(isNumber);
  return EARNINGS.some((name) => isNumber(household[name]) && Number(household[name]) >= least) &&
    !isNumber(facts.member_weekly_wages) && !(hours.length > 0 && hours.every((value) => Number(value) === 0));
};

/** Whether somebody who lives alone gave up a job and could earn that much: a week's pay exempts them from the work rules (7 CFR 273.7(j)(4)). */
export const weeksPayOpen = (everyone: readonly Facts[]) => everyone.length === 1 && everyone[0][GAVE_UP_WORK] === true && earnsEnough(everyone[0], everyone[0], MAYBE_EXEMPT_MONTHLY_EARNINGS);
export const withWeeksPay = ({ members, ...call }: BuildOptions): BuildOptions => ({ ...call, members: [{ ...members?.[0], facts: { ...members?.[0]?.facts, member_weekly_wages: 218 } }] });

/** A student's business requires 20 hours and 20 times the federal minimum wage (7 CFR 273.5(b)(5)). */
const studentPay = { [OWN_PAY]: 145, [FEDERAL_WAGE]: 7.25 };
/** Whether somebody with a business of their own may have a job too: its weekly pay is stated, or the month's earnings
 *  are more than what the business is said to bring. A month has at most five paydays. From 20 hours on the business's
 *  pay is asked for first. */
const jobBeside = (facts: Facts, household: Facts) =>
  Number(facts[WEEKLY_PAY[0]] ?? 0) > 0 || (!ownPayOpen(facts) && EARNINGS.some((name) => Number(household[name] ?? 0) > 5 * Number(facts[OWN_PAY] ?? 0)));
const maybeTwentyHours = (facts: Facts, household: Facts) => {
  const [all, job, business] = WORK_HOURS.map((name) => (isNumber(facts[name]) ? Number(facts[name]) : null));
  const told = (job ?? 0) + (business ?? 0);
  if ((job !== null && business !== null) || (all !== null && all - told < 20)) return false;
  if (job !== null && isNumber(facts[OWN_PAY])) return Number(facts[OWN_PAY]) >= studentPay[OWN_PAY];
  const earns = [...EARNINGS.map((name) => household[name]), ...WEEKLY_PAY.map((name) => facts[name])].some((value) => isNumber(value) && Number(value) > 0);
  return all !== null || (earns && told === 0) || (job === null && facts[STUDENT_UNFIT] !== true && jobBeside(facts, household));
};
/** Whether only the hours in a job are missing beside those in the business. */
const onlyJobHours = (facts: Facts) => Number(facts[WORK_HOURS[2]] ?? 0) > 0 && !isNumber(facts[WORK_HOURS[1]]);

const STUDENT_TANF = "student_receives_tanf";
const CASH_ASSISTANCE = [
  "member_subject_to_and_complying_with_title_iv_work_requirement", "member_receives_family_assistance_nonemergency_safety_net_or_ssi_benefits",
  "member_paid_family_assistance_or_nonemergency_safety_net_benefits", "member_determined_eligible_for_family_assistance_or_nonemergency_safety_net_benefits",
  "member_authorized_to_receive_family_assistance_nonemergency_safety_net_or_ssi_benefits_but_not_yet_paid", "member_family_assistance_nonemergency_safety_net_or_ssi_benefits_suspended_or_being_recouped", "member_is_ssi_recipient_in_cash_out_state", "member_family_assistance_or_nonemergency_safety_net_grant_amount",
];
/** What the student rule wants to know about work-study and about training by an
 *  employer (7 CFR 273.5(b)(6) and (b)(7)): it exempts nobody on one of them alone. */
const STUDENT_PROGRAMS = [
  ["student_participating_in_state_or_federally_financed_work_study", "work_study_approved_at_snap_application", "work_study_approved_for_school_term", "student_anticipates_working_in_work_study", "work_study_exemption_period_active"],
  ["student_participating_in_on_the_job_training_program", "student_currently_being_trained_by_employer"],
];
/** The rest of a program of which a student states a part, and of which nothing is stated as not so. */
const restOfProgram = (facts: Facts): Facts =>
  Object.fromEntries(STUDENT_PROGRAMS.filter((names) => names.some((name) => facts[name] === true) && !names.some((name) => facts[name] === false))
    .flatMap((names) => names.filter((name) => facts[name] !== true).map((name) => [name, true])));

/** A student whom the student rule lets in is exempt from the work rules and the time limit too (7 CFR 273.7(b)(1)(viii) and 273.24(c)(5)). */
const ELIGIBLE_STUDENT = "member_student_enrolled_at_least_half_time_and_student_eligible";
const exempt = (facts: Facts, add: Facts): Facts => ({ ...add, ...(underStudentRule(facts) && facts[ELIGIBLE_STUDENT] === undefined && { [ELIGIBLE_STUDENT]: true }) });

/** With a no to each of these, "60 or over or disabled" is about the age. */
const NOT_ILL = [CERTIFIED_UNFIT, "member_physically_or_mentally_unfit_for_employment", "member_receives_blindness_or_disability_benefits"];

/** What decides beside a month's earnings: 30 times the federal minimum wage a week. */
export const WEEKS_PAY = "How much does this person earn in a week, before taxes and payroll deductions? If it varies, an average week is enough.";
export const WEEKS_PAY_HINT = "After the user's next message call again with it as `member_weekly_wages` for this person.";
// 80 hours a month are 20 a week for the time limit (7 CFR 273.24(a)(1)(i)). For students the State chooses over what time it averages (7 CFR 273.5(b)(5)).
const HOURS = "How many hours a week does this person work, and is that in a job or in a business of their own? If it varies, say how many hours it is in the whole month.";
const HOURS_HINT = `After the user's next message call again with all of them as \`${WORK_HOURS[0]}\`, and for a student those in a job as \`${WORK_HOURS[1]}\` and those in the business as \`${WORK_HOURS[2]}\`. If the user gives the hours of a whole month, send them as \`${ABAWD_HOURS[1]}\`, and the average week under the other names.`;

/** In a hint: the State's number of weeks in a month. */
const WEEKS = "{weeks}";
type Addition = Facts | ((facts: Facts) => Facts);
/** What a person's facts can say, and the facts that the rules would need beside
 *  them. If those change the answer, the answer is open. `work` marks the cases
 *  on the work rule, `against` the one that can only take an answer away, and
 *  `student` those of which a student has stated a part. In a case with a
 *  question the rules are complete, and only a fact is missing. */
const OPEN_CASES: ReadonlyArray<{ about: string; work?: true; against?: true; student?: true; asks?: string; hint?: string; ends?: readonly Addition[]; when: (facts: Facts, household: Facts) => boolean; add: Addition }> = [
  {
    // No five-year wait, also after the green card (8 U.S.C. 1612(a)(2)(A), 1613(b)(1);
    // 7 CFR 273.4(a)(6)(ii)(B)-(D) and (iv)). The rules ask for it in two facts of their own.
    about: "people with a green card who came as refugees, got asylum or had deportation withheld",
    when: (facts) => facts[GREEN_CARD] === true && NO_WAIT.some((status) => facts[status] === true),
    add: { member_has_eligibility_based_on_earlier_less_rigorous_alien_status: true, member_subsequently_adjusted_to_more_limited_alien_status: true },
  },
  {
    // No wait under 18 (7 CFR 273.4(a)(6)(ii)(J)). An age settles it (withSettledFacts), unless "under 18" is stated as not so.
    about: "children with a green card",
    when: (facts) => facts[GREEN_CARD] === true && facts[UNDER_18] !== true && (ageOf(facts) ?? 18) < 18,
    add: { [UNDER_18]: true },
  },
  {
    // A disability benefit or an obvious illness needs no doctor's paper (7 CFR 273.24(c)(2)). From 60 to 64 the time
    // limit still applies, and "60 or over or disabled" may mean either; the rules refuse more than three months there.
    about: "people who are disabled or too ill to work",
    work: true,
    when: (facts) => facts[CERTIFIED_UNFIT] !== true && ((monthsUsed(facts) >= 3 && tooIll(facts)) || (monthsUsed(facts) > 3 && facts.snap_member_is_elderly_or_disabled === true && (ageOf(facts) ?? 65) < 65 && !NOT_ILL.every((name) => facts[name] === false))),
    add: { [CERTIFIED_UNFIT]: true },
  },
  {
    // Twenty hours of work a week are enough (7 CFR 273.24(a)(1)(i)). The rules read them only under names of
    // their own. The general hours settle it (withSettledFacts), unless something else is stated under those names.
    about: "adults who work 20 hours a week",
    work: true,
    when: (facts) => monthsUsed(facts) >= 3 && WORK_HOURS.some((name) => Number(facts[name] ?? 0) >= 20) && !ABAWD_HOURS.some((name) => isNumber(facts[name])),
    add: { [ABAWD_HOURS[0]]: 20 },
  },
  {
    // Weekly earnings of $217.50 exempt somebody from the time limit, and a month's earnings can mean them.
    // For somebody who gave up a job, snap-needs.ts asks for the week's pay where it changes the result.
    about: "adults who earn $217.50 a week or more",
    work: true,
    when: (facts, household) => businessExempts(facts) || (monthsUsed(facts) > 3 && facts[GAVE_UP_WORK] !== true && earnsEnough(facts, household, MAYBE_EXEMPT_MONTHLY_EARNINGS)),
    add: { member_weekly_wages: 218 },
    asks: WEEKS_PAY,
    hint: WEEKS_PAY_HINT,
  },
  {
    // The same 20 hours, for somebody who states only what a business of their own earns.
    about: "adults with a business of their own",
    work: true,
    when: (facts) => monthsUsed(facts) >= 3 && !businessExempts(facts) && Number(facts[OWN_PAY] ?? 0) > 0 && ![...WORK_HOURS, ...ABAWD_HOURS].some((name) => isNumber(facts[name])),
    add: { [ABAWD_HOURS[0]]: 20 },
    asks: HOURS,
    hint: HOURS_HINT,
  },
  {
    // Three months are the limit (7 CFR 273.24(b)). The rules refuse only more than three.
    about: "the three months that adults can get without 20 hours of work a week or an exemption",
    work: true,
    against: true,
    when: (facts, household) => monthsUsed(facts) >= 3 && Number(facts[MONTHS_USED] ?? 0) <= 3 && !earnsEnough(facts, household),
    add: { [MONTHS_USED]: 4 },
  },
  {
    // Twenty hours of paid work a week are enough (7 CFR 273.5(b)(5)). The student rule reads them only under
    // names of its own, and earnings without any hours leave open how many they are.
    about: "students who work 20 hours a week",
    student: true,
    when: (facts, household) => inCollege(facts) && maybeTwentyHours(facts, household) && !onlyJobHours(facts),
    add: (facts) => exempt(facts, isNumber(facts[WORK_HOURS[1]])
      ? { [WORK_HOURS[2]]: 20, ...(!isNumber(facts[OWN_PAY]) && studentPay) } : { [WORK_HOURS[1]]: 20 }),
    asks: HOURS,
    hint: HOURS_HINT,
  },
  {
    // The same for the hours in a job beside the business.
    about: "students who work 20 hours a week",
    student: true,
    when: (facts, household) => inCollege(facts) && maybeTwentyHours(facts, household) && onlyJobHours(facts),
    add: (facts) => exempt(facts, { [WORK_HOURS[1]]: 20 }),
    asks: "How many hours a week does this person work in a job, not counting the business of their own? If it varies, say how many hours it is in the whole month.",
    hint: `After the user's next message call again with them as \`${WORK_HOURS[1]}\` for this person, 0 if there is no job. If the user gives the hours of a whole month, send the average week under that name, and all hours of the month, with those in the business, as \`${ABAWD_HOURS[1]}\`.`,
  },
  {
    about: "students with a business of their own",
    against: true,
    student: true,
    when: ownPayOpen,
    add: { [WORK_HOURS[2]]: 0 },
    // Nothing, and 20 times the federal minimum wage: each decides by itself, whatever the hours in a job are.
    ends: [{ ...studentPay, [OWN_PAY]: 0 }, (facts) => facts[GAVE_UP_WORK] === true ? exempt(facts, studentPay) : studentPay],
    asks: "How much does this person really earn in a week from the business, after its costs? If that varies, say how much it is in the whole month.",
    hint: `After the user's next message call again with it as \`${OWN_PAY}\` for this person. If the user gives a whole month, send that divided by ${WEEKS}.`,
  },
  {
    // Whom the student rule lets in is exempt from the work rules, also after giving up a job (7 CFR 273.7(b)(1)(viii)).
    // While their week's pay is open (weeksPayOpen), snap-needs.ts decides first whether to ask for it.
    about: "students who gave up a job or cut their hours",
    when: (facts) => inCollege(facts) && facts[GAVE_UP_WORK] === true && !weeksPayOpen([facts]),
    add: (facts) => exempt(facts, {}),
  },
  {
    // Unfit for work exempts (7 CFR 273.5(b)(2)). Benefits for a disability can mean that, also for somebody who says that they can work.
    about: "students who are disabled and can work",
    student: true,
    when: (facts) => inCollege(facts) && illAndAble(facts),
    add: (facts) => exempt(facts, { [STUDENT_UNFIT]: true }),
  },
  {
    // Cash assistance for families exempts (7 CFR 273.5(b)(3)). The general rules read it together with other benefits.
    about: "students who get cash assistance or SSI",
    student: true,
    when: (facts) => inCollege(facts) && facts[STUDENT_TANF] === undefined && CASH_ASSISTANCE.some((name) => facts[name] === true || Number(facts[name] ?? 0) > 0),
    add: (facts) => exempt(facts, { [STUDENT_TANF]: true }),
  },
  {
    about: "students in work-study or in training by an employer",
    student: true,
    when: (facts) => inCollege(facts) && Object.keys(restOfProgram(facts)).length > 0,
    add: (facts) => exempt(facts, restOfProgram(facts)),
  },
];

/** The open cases of somebody who lives alone. */
function casesOf({ program, facts, members }: BuildOptions): typeof OPEN_CASES {
  const [person] = memberFacts({ facts, members });
  // A fact that exempts from the time limit by itself, such as a pregnancy, settles a case on work:
  // the rules' answer stays. It settles no question on immigration.
  const settled = settlesTimeLimit(program, person);
  return OPEN_CASES.filter(({ when, work }) => when(person, facts ?? {}) && !(work && settled));
}

/** The same call with what some of the cases add. */
function withCases(options: BuildOptions, cases: typeof OPEN_CASES): BuildOptions {
  const { facts, members } = options;
  const [person] = memberFacts({ facts, members });
  const added = Object.assign({}, ...cases.map(({ add }) => (typeof add === "function" ? add(person) : add))) as Facts;
  return { ...options, members: [{ ...members?.[0], facts: { ...members?.[0]?.facts, ...added } }] };
}

/** Whether a student has stated a part of what exempts from the student rule. */
export const partlyExempt = (facts: Facts, household: Facts) => OPEN_CASES.some(({ student, when }) => student && when(facts, household));

/** With more than one of them it isn't said which one decides. */
const openCase = ([{ about }, ...more]: typeof OPEN_CASES) =>
  `Axiom can't tell yet whether this person can get SNAP: its rules ${more.length > 0 ? "for this case" : `on ${about}`} aren't complete. Your State's SNAP office can tell you.`;

/** The questions for somebody who lives alone, where nothing but such facts is open, for the table of facts that need another one (snap-needs.ts). */
export function personNeeds(options: BuildOptions): Need[] {
  if (options.program.program_id !== "snap" || householdSize(options) !== 1) return [];
  const cases = casesOf(options);
  const [person] = memberFacts(options);
  if (businessExempts(person) || cases.some(({ asks, student }) => !asks || (student && person[GAVE_UP_WORK] === true))) return [];
  return cases.map((one) => ({ programs: [options.program.slug], open: () => true, other: (call) => withCases(call, [one]), answer: "ask", says: one.asks!, hint: one.hint?.replace(WEEKS, PAY_TO_MONTH[options.program.slug]?.[0] ?? "4.3") }));
}

const questionsOf = (needs: readonly Need[]) => [...new Set(needs.map(({ says }) => says))];
export const wordsOf = (needs: readonly Need[]) => questionsOf(needs).join(" ");
/** The questions of these needs, in one message. */
export const askFor = (program: string, needs: readonly Need[]): HouseholdQuestion => ({
  error: wordsOf(needs),
  questions: questionsOf(needs),
  kind: (needs.length === 1 && needs[0].kind) || "fact_missing",
  program,
  hint: `No amount is given yet. The app puts this question to the user as your reply. Don't answer it yourself: ask and wait. ${[...new Set(needs.map(({ hint }) => hint))].join(" ")}`,
});

export type UndeterminedSnap = { error: string; kind: "snap_not_determined"; program: string; hint: string };

/** Whether the rules find the household eligible, and the amount; or, for
 *  a rule about one person, whether it's met. Null when they gave no answer. */
async function outcome(options: BuildOptions, personal?: string): Promise<{ eligible: boolean; benefit?: number } | null> {
  const { program } = options;
  const outputs = (personal ? [personal] : ["snap_eligible", "snap_benefit"]).map((name) => resolveOutput(program, name));
  const built = buildRequest({ ...options, extraOutputs: undefined, outputsOverride: outputs.map((o) => o.name), mode: "fast" });
  try {
    const { results } = await quickRun(options, built.request);
    const [eligible, benefit] = outputs.map((o) => {
      const value = results.find((r) => r.outputs?.[queryKey(o)] !== undefined)?.outputs[queryKey(o)];
      return value && readOutput(value);
    });
    return eligible?.outcome ? { eligible: eligible.outcome === "holds", benefit: benefit?.numeric } : null;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return null;
  }
}

/** Somebody who lives alone and whose answer is open, or null. The answer for a
 *  household of two or more is withheld already when a member fails a rule
 *  (snap-members.ts). */
async function openPerson(options: BuildOptions): Promise<UndeterminedSnap | HouseholdQuestion | null> {
  const { program } = options;
  if (program.program_id !== "snap" || householdSize(options) !== 1) return null;
  const cases = casesOf(options);
  if (cases.length === 0) return null;
  // Without the one against the person too, and without the missing facts: all of them together could hide that another one changes the answer.
  const ways = [cases, cases.filter(({ against }) => !against), cases.filter(({ asks }) => !asks)].filter((some, i) => some.length > 0 && (i === 0 || some.length < cases.length));
  ways.push(...cases.flatMap((one) => (one.ends ?? []).map((add) => [{ ...one, add }])));
  // Not the amount: in a first month it can be missing for another reason.
  // A looked-up rule about the person is compared itself: citizenship stays settled whatever the months say.
  const asked = program.outputs.find((o) => o.name === options.outputsOverride?.[0] && o.entity === program.member_entity && o.semantics === "judgment")?.name;
  const [now, ...then] = await Promise.all([outcome(options, asked), ...ways.map((some) => outcome(withCases(options, some), asked))]);
  // Two calculations without an answer don't agree on one.
  if (now && then.every((one) => one?.eligible === now.eligible)) return null;
  const questions = personNeeds(options);
  if (questions.length > 0) return askFor(program.slug, [questions[0]]);
  const known = now && then.some((one) => one && one.eligible !== now.eligible);
  return {
    error: known ? openCase(cases) : NOT_CHECKED,
    kind: "snap_not_determined",
    program: program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the person gets an amount or $0, or is or isn't eligible, and don't call again without a fact that the user stated.",
  };
}

/** Whether the income is over Colorado's higher limit, twice the poverty line (10 CCR 2506-1, 4.401.1). There is
 *  none for a household with somebody who is 60 or over or disabled (7 CFR 273.9(a)). */
async function overHigherLimit(options: BuildOptions): Promise<boolean> {
  if (memberFacts(options).some((own) => own.snap_member_is_elderly_or_disabled === true || (ageOf(own) ?? 0) >= 60)) return false;
  const [INCOME, LIMIT] = ["snap_gross_monthly_income", "co_snap_expanded_categorical_gross_income_limit"];
  const found = await readResults(options, [INCOME, LIMIT]);
  return found !== null && Number(found.values[INCOME]) > Number(found.values[LIMIT]);
}

/** Why a SNAP result may not be given for this household, or null. Somebody who
 *  lives alone and fails a rule about the person (citizenship, Social Security
 *  number, student, work) gets the rules' answer, unless that is open: no income
 *  limit changes it. A rule about one person rests on no income limit either. */
export async function undeterminedSnap(given: BuildOptions, personal = false): Promise<UndeterminedSnap | HouseholdQuestion | null> {
  const { program } = given;
  const open = await openPerson(given);
  if (open || personal || !Object.hasOwn(UNDETERMINED, program.slug)) return open;
  // Somebody whose week's pay is asked for (snap-needs.ts): the income decides here, not the job that was given up.
  const options = weeksPayOpen(memberFacts(given)) ? withWeeksPay(given) : given;
  const found = await outcome(options);
  if (!found || (found.eligible && !Number.isFinite(found.benefit))) {
    return { error: NOT_CHECKED, kind: "snap_not_determined", program: program.slug, hint: "Reply with the sentences in `error`, word for word, and give no amount and no verdict." };
  }
  if (found.eligible && found.benefit !== 0) return null;
  // Over Colorado's own limit too there's no amount, whatever else could let somebody in whom the stated facts leave out.
  if (householdSize(given) === 1 && (await overHigherLimit(given)) && (await everybodyPasses(letIn(given), 1, false)) === false) return null;
  // A rule about the person that an open case or a stated fact could lift doesn't settle the answer.
  const lifted = () => letIn(withCases(options, casesOf(options).filter(({ against }) => !against)));
  if (householdSize(options) === 1 && (await everybodyPasses(lifted(), 1, false)) === false) return null;
  return {
    error: UNDETERMINED[program.slug],
    kind: "snap_not_determined",
    program: program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the household gets $0, isn't eligible or is over a limit, and don't look for the reason with another call.",
  };
}
