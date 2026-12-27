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
import { EngineError, readOutput, runCompiled } from "./engine";
import { buildRequest, queryKey, resolveOutput, type BuildOptions, type Facts } from "./request-builder";
import { memberFacts, statedAge } from "./snap-household";
import { everybodyPasses, householdSize, monthsUsed, MONTHS_USED } from "./snap-members";

/** What the visitor reads in place of the result, by program. */
export const UNDETERMINED: Readonly<Record<string, string>> = {
  "us-co-snap":
    "Axiom can't tell yet whether this household can get SNAP in Colorado. Colorado has a higher income limit and often no savings limit, so please ask your county office.",
};

const GREEN_CARD = "member_is_lawful_permanent_resident";
const NO_WAIT = ["member_is_refugee", "member_is_asylee", "member_has_deportation_or_removal_withheld"];
const UNDER_18 = "member_is_under_age_eighteen";
const CERTIFIED_UNFIT = "member_medically_certified_physically_or_mentally_unfit_for_employment";
const tooIll = (facts: Facts) => facts.member_physically_or_mentally_unfit_for_employment === true || facts.member_receives_blindness_or_disability_benefits === true;

/** What a person's facts can say, and the facts that the rules would need beside
 *  them. If those change the answer, the answer is open. */
const OPEN_CASES: ReadonlyArray<{ about: string; when: (facts: Facts) => boolean; add: Facts }> = [
  {
    // No five-year wait, also after the green card (8 U.S.C. 1612(a)(2)(A), 1613(b)(1);
    // 7 CFR 273.4(a)(6)(ii)(B)-(D) and (iv)). The rules ask for it in two facts of their own.
    about: "people with a green card who came as refugees, got asylum or had deportation withheld",
    when: (facts) => facts[GREEN_CARD] === true && NO_WAIT.some((status) => facts[status] === true),
    add: { member_has_eligibility_based_on_earlier_less_rigorous_alien_status: true, member_subsequently_adjusted_to_more_limited_alien_status: true },
  },
  {
    // No wait under 18 (7 CFR 273.4(a)(6)(ii)(J)). The rules don't take it from the age.
    about: "children with a green card",
    when: (facts) => facts[GREEN_CARD] === true && facts[UNDER_18] === undefined && (statedAge(facts) ?? 18) < 18,
    add: { [UNDER_18]: true },
  },
  {
    // A disability benefit or an obvious illness needs no doctor's paper (7 CFR 273.24(c)(2)).
    about: "people too ill to work",
    when: (facts) => monthsUsed(facts) >= 3 && tooIll(facts) && facts[CERTIFIED_UNFIT] !== true,
    add: { [CERTIFIED_UNFIT]: true },
  },
  {
    // Three months are the limit (7 CFR 273.24(b)). The rules refuse only more than three.
    about: "the three months that adults without enough work can get",
    when: (facts) => monthsUsed(facts) >= 3 && Number(facts[MONTHS_USED] ?? 0) <= 3,
    add: { [MONTHS_USED]: 4 },
  },
];

/** With more than one of them it isn't said which one decides. */
const openCase = ([about, ...more]: string[]) =>
  `Axiom can't tell yet whether this person can get SNAP: its rules ${more.length > 0 ? "for this case" : `on ${about}`} aren't complete. The State's SNAP office can tell you.`;

export type UndeterminedSnap = { error: string; kind: "snap_not_determined"; program: string; hint: string };

/** Whether the rules find the household eligible, and for more than $0. Null
 *  when they gave no answer. */
async function outcome(options: BuildOptions): Promise<{ eligible: boolean; benefit: boolean } | null> {
  const { program } = options;
  const outputs = ["snap_eligible", "snap_benefit"].map((name) => resolveOutput(program, name));
  const built = buildRequest({ ...options, extraOutputs: undefined, outputsOverride: outputs.map((o) => o.name), mode: "fast" });
  try {
    const { results } = await runCompiled(program.slug, built.request);
    const [eligible, benefit] = outputs.map((o) => {
      const value = results.find((r) => r.outputs?.[queryKey(o)] !== undefined)?.outputs[queryKey(o)];
      return value && readOutput(value);
    });
    return eligible?.outcome ? { eligible: eligible.outcome === "holds", benefit: benefit?.numeric !== 0 } : null;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return null;
  }
}

/** Somebody who lives alone and whose answer is open, or null. The answer for a
 *  household of two or more is withheld already when a member fails a rule
 *  (snap-members.ts). */
async function openPerson(options: BuildOptions): Promise<UndeterminedSnap | null> {
  const { program, facts, members } = options;
  if (program.program_id !== "snap" || householdSize(options) !== 1) return null;
  const [person] = memberFacts({ facts, members });
  const cases = OPEN_CASES.filter(({ when }) => when(person));
  if (cases.length === 0) return null;
  const added = Object.assign({}, ...cases.map(({ add }) => add)) as Facts;
  const turned = { ...options, members: [{ ...members?.[0], facts: { ...members?.[0]?.facts, ...added } }] };
  // Not the amount: in a first month it can be missing for another reason.
  const [now, then] = await Promise.all([outcome(options), outcome(turned)]);
  if (now?.eligible === then?.eligible) return null;
  return {
    error: openCase(cases.map(({ about }) => about)),
    kind: "snap_not_determined",
    program: program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the person gets an amount or $0, or is or isn't eligible, and don't call again without a fact that the user stated.",
  };
}

/** Why a SNAP result may not be given for this household, or null. Somebody who
 *  lives alone and fails a rule about the person (citizenship, Social Security
 *  number, student, work) gets the rules' answer, unless that is open: no income
 *  limit changes it. A rule about one person rests on no income limit either. */
export async function undeterminedSnap(options: BuildOptions, personal = false): Promise<UndeterminedSnap | null> {
  const { program } = options;
  const open = await openPerson(options);
  if (open || personal || !Object.hasOwn(UNDETERMINED, program.slug)) return open;
  const found = await outcome(options);
  if (found?.eligible && found.benefit) return null;
  if (householdSize(options) === 1 && (await everybodyPasses(options, 1, false)) === false) return null;
  return {
    error: UNDETERMINED[program.slug],
    kind: "snap_not_determined",
    program: program.slug,
    hint: "Reply with the sentences in `error`, word for word. Don't say that the household gets $0, isn't eligible or is over a limit, and don't look for the reason with another call.",
  };
}
