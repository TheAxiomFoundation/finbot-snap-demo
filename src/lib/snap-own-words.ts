/**
 * What the visitor has said of the two facts that Colorado's heating allowance
 * hangs on: a bill of their own for heating or cooling, and help with energy
 * costs such as LEAP (snap-allowance.ts).
 *
 * A "no" has to cover heating and cooling: it's a plain no to the app's
 * question, or a sentence that names both. The newest word counts. A word that
 * settles something holds for the household that it was said of, and not for
 * another one that the chat comes to. Words in no such form settle nothing, so
 * the app asks.
 */
import { memberFacts, statedAge, type ChatTurn, type Household } from "./snap-household";

/** Who gets Colorado's allowance without a bill: 7 U.S.C. 2014(e)(6)(C). */
export const OWN_BILL_QUESTION =
  "Do you pay, or expect to pay, for heating or cooling apart from your rent or mortgage? I ask because an energy assistance payment of more than $20 a year, such as LEAP, brings Colorado's heating allowance by itself only if somebody in your household is 60 or over or disabled.";
/** The same for the one of the two that an answer has left open. */
export const COOLING_QUESTION =
  "Do you pay, or expect to pay, for cooling apart from your rent or mortgage, such as electricity for an air conditioner? A bill for cooling alone brings Colorado's heating allowance too.";
export const HEATING_QUESTION = "Do you pay, or expect to pay, for heating apart from your rent or mortgage? A bill for heating alone brings Colorado's heating allowance too.";
export const BILL_QUESTIONS = { open: OWN_BILL_QUESTION, cooling: COOLING_QUESTION, heating: HEATING_QUESTION } as const;
export const LEAP_QUESTION = "In the last 12 months, did LEAP, Energy EBT or a similar program pay more than $20 toward your household's heating or cooling?";

/** What was said of one thing. "open" is somebody who can't say, or an answer that settles nothing. */
export type Word = "yes" | "no" | "open";
type Topic = "heating" | "cooling" | "aid";
type Said = Partial<Record<Topic, Word>>;

// -- The household that a turn is about --------------------------------------

/** A household as far as the calls for two of them can be told apart: its State, its size and its members' ages. */
export interface Home {
  program: string;
  size: number;
  ages: Array<number | null>;
}
export const homeOf = ({ program, facts, members }: Household & { program?: unknown }): Home => ({
  program: String(program),
  size: Math.max(Number(facts?.household_size) || 0, members?.length ?? 0),
  ages: memberFacts({ facts, members }).map(statedAge),
});
function sameHome(one: Home | undefined, two: Home): boolean {
  if (!one) return true;
  // Somebody of an age that nobody has in the other household, whose ages are all stated.
  const more = (some: Home, all: Home) => all.ages.every((age) => age !== null) && some.ages.some((age) => age !== null && !all.ages.includes(age));
  return one.program === two.program && (!one.size || !two.size || one.size === two.size) && !more(one, two) && !more(two, one);
}
/** The household of an assistant's turn: of the SNAP call that put one of these questions, or else of the first one. */
function homeIn({ calls = [] }: ChatTurn, questions: readonly string[] = []): Home | undefined {
  const call = calls.find(({ result }) => questions.some((question) => JSON.stringify(result ?? null).includes(question))) ?? calls[0];
  return call && homeOf((call.args ?? {}) as Household & { program?: unknown });
}

// -- The visitor's words -----------------------------------------------------

const HEAT = "(?:heat\\w*|furnace)";
const COOL = "(?:cool\\w*|air[- ]?con\\w*|a\\/?c|central air|(?<=\\bheat(?:ing)?(?: and |\\/| & ))air)";
const EITHER = `(?:${HEAT}|${COOL})(?: (?:bills?|costs?|expenses?))?`;
const LANDLORD = "(?:landlord|landlady|building|owner|apartment complex|housing authority|property manager|management)s?";
const MY = "(?:my|our|the)";
const RENT = `${MY} (?:\\$?[\\d,]+ )?(?:rent|lease)`;
const NOT_PAY = "(?:(?:do not|don't|does not|doesn't|never|no longer|won't) (?:ever )?(?:have to )?pay(?! (?:much|a lot|that much|too much|very much|more|all|the (?:full|whole)))|(?:not|aren't|isn't) (?:paying|billed|charged))";
const words = (...parts: string[]) => new RegExp(parts.join("|"), "i");

const NAMED: Array<[Topic, RegExp]> = [["heating", words(`\\b${HEAT}\\b`)], ["cooling", words(`\\b${COOL}\\b`)]];
/** Both of them named as one thing, as in "heating, hot water and cooling". */
const TOGETHER = words(`\\b${EITHER}(?:,? (?:hot water|water|gas|electric\\w*|lights))*(?:,| and| or| nor| &|\\/)+ ?(?:${MY} |any |no )?${EITHER}\\b`);
const ENERGY = words("\\b(electric\\w*|gas|xcel|propane|power)\\b");
/** Help with energy costs, by the names that it has in Colorado. Energy EBT is a payment of it on the EBT card. */
const HELP = words(
  "\\bleap\\b(?! years?\\b)", "\\bl\\.e\\.a\\.p\\b", "\\bli-?heap\\b", "\\b(energy|e)[- ]?ebt\\b", "\\bebt (card )?(payment )?for (energy|heat\\w*)\\b", "\\benergy (electronic )?benefits?\\b",
  "\\b(energy|utility|heating|fuel) (assistance|aid|subsidy)\\b", "\\b(energy|heating|fuel) programs?\\b",
);

const PLAIN_NO = words("^\\W*(no|nope|nah|neither|none|not at all|not separately)(?=\\s*([,.;:!)\u2013\u2014-]|$|(i|we|it|it's|that|that's|there|there's|my|our|the|all|nobody|not|sir)\\b))[\\s,.;:!)\u2013\u2014-]*");
const PLAIN_YES = words("^\\W*(yes|yeah|yep|yup|yea|sure|correct|right|(i|we) do(?! not))\\b");
const UNSURE = words("\\b(do not|don't|did not|didn't|does not|doesn't) (know|understand)\\b", "\\b(not|un) ?(sure|certain)\\b", "\\bno (idea|clue)\\b", "\\b(dunno|idk|maybe|perhaps|probably|partly|partially|sometimes|mostly|used to|yet|summer|winter)\\b", "\\b(have|need) to (ask|check|look)\\b");
/** Words on something else than a bill: "I don't know what I'll earn". */
const ELSEWHERE = words("\\b(know|understand|sure|certain|idea|clue|ask|check|look)\\b( \\w+)? (what|how|when|where|who|whether|if|about)\\b", "\\b(earn|make|work|job|income|savings|hours|rent)\\b");
/** A question, or something that isn't so yet. */
const SUPPOSED = words("^\\W*(are|is|do(?! not)|does|did|can|could|would|should|will|what|how|why|when|which|who)\\b", "\\b(if|once|unless|suppose|until|would|might)\\b");

/** An answer on the other half of the question, which speaks of age and disability. */
const ON_PEOPLE = words("\\b(disab\\w*|elderly|seniors?|60|(over|under|above|below|older|younger)( than)? \\d+)\\b");
/** What the landlord takes back. */
const CHARGED_ON = words("\\b(bill|bills|billed|charge|charges|charged) (me|us)\\b", `\\b(pay|pays|paying|repay|reimburse) (him|her|them|${MY} ${LANDLORD})\\b`, "\\b(it|that|they|those)('s|'re| is| are) (billed |paid |charged )?(separate|separately|extra)\\b");
const NOT_IN_RENT = words(`(\\bnot|n't|\\bnever) (\\w+ )?(included|covered|part of|in)( in| by)? ${RENT}\\b`, "(\\bnot|n't|\\bnever) (\\w+ )?(included|covered)\\b", "\\b(is|are) not\\W*$", "\\b(isn't|aren't)\\W*$", `\\b(neither|none|no)\\b.*\\b(included|covered|in ${RENT})\\b`, `\\b(rent|${LANDLORD}) (does not|doesn't|do not|don't|won't|never) \\w+`, `\\b(included|covered|part|in|on)( of| in| on| with| by| under)? ${MY} (?!rent)(\\w+ ){0,2}(bills?|electric\\w*|utilit\\w*|gas|power|xcel)\\b`);
const IN_RENT = words(`\\bincluded\\b`, `\\b(in|part of|covered by) ${RENT}\\b`, "\\brent (includes|covers)\\b", `\\bcomes? with ${MY} (rent|apartment|unit|place)\\b`, `\\b${LANDLORD} (also )?(pays?|covers?|provides?|handles?|supplies|supply|includes?|takes? care of)\\b`, `\\b(paid|covered|provided|handled) by ${MY} ${LANDLORD}\\b`);
/** "I don't pay". */
const PAYS_NO = words(`(^\\W*|\\b(i|we|nobody|no one|my household|our household)('m|'re| am| are| is)? (\\w+ )?)${NOT_PAY}\\b`, "\\b(i|we) pay nothing\\b");
/** "I have no air conditioner", "no heating or cooling bills". */
const HAS_NO = words(`\\b(no|(do not|don't) (have|use|own|run))\\s+((a|an|any|separate|extra|central|own)\\s+){0,2}((bills?|costs?) for )?${EITHER}((,| and| or| nor|\\/)+ ?(any |no )?${EITHER})*`);
/** A no that names nothing, so that it's one to what the app has asked for. */
const NO_TO_THAT = words(
  `^\\W*(i|we) (${NOT_PAY}( for)?( (it|that|this|those|them|either|any|anything|any of (it|that|them)))?( (separately|extra|apart|myself|ourselves|at all))*|(do not|don't)( have (one|any|that|those|either))?|have none)\\W*$`,
  "^\\W*((i|we) have |there's |there are |there is )?no (separate |extra |such )?(bills?|costs?|charges?)\\W*$",
);
const ALL_IN_RENT = words(`\\butilities\\b`, "^\\W*(it's |that's |it is |that is )?all\\b", "\\b(both|everything|all of (it|that|them))\\b(?! of (us|my|our))");
const PAYS = words("\\b(pay|pays|paying|paid|bills?|costs?|separately|myself|ourselves)\\b", "\\$\\s?\\d", "^\\W*(just|only)\\b");
/** The rent itself, whose amount is no bill. */
const RENT_AMOUNT = words("(\\$?[\\d,]+ )?\\b(rent|lease)\\b( (is |of )?(about )?\\$?[\\d,]+)?");
/** "I pay for that", in reply. */
const PAYS_THAT = words("^\\W*(i|we) (do |have to |also )?pay( for)? (it|that|them|those|this|both|everything|all)\\b");
const AMOUNT = words("\\$\\s?(\\d[\\d,]*(?:\\.\\d+)?)", "\\b(\\d[\\d,]*(?:\\.\\d+)?) ?(?:dollars|bucks)\\b");

const GOT = "(?:get|got|gotten|receive|received|receiving|getting|have|had|on|been on|apply for|applied for|qualify for)";
const NO_HELP = words("\\b(no|without|without any|denied|nor|no (help|money|payments?) (from|through)) $", `\\b(do not|don't|did not|didn't|never|have not|haven't|has not|hasn't|not|nobody|no one) (ever )?(${GOT} )+((any|a|the|money|help|payments?|anything|from|through) ){0,3}$`);
const NO_HELP_AFTER = words("^\\W*((has|have|had|was|were) )?(denied|refused|rejected|turned (me|us) down)\\b", "^ (did not|didn't|never|hasn't|has not|haven't|have not)( (\\w+ )?(pay|paid|help|helped|give|given|gave|cover|covered)\\b|\\W*$)");

const TERM = `(?:the )?(?:${HEAT}|${COOL})(?: bill)? (?:is|isn't|are|aren't|comes|runs|costs(?= (?:\\$|\\d|me|us|about|extra)))`;
const STARTS = `(?:i|we|it|it's|my|our|there|there's|that|that's|they|he|she|just|only|how|what|would|can|all|both|(?:the )?(?:${LANDLORD}|rent|bills?)|${TERM})`;
/** Where a new statement begins within a sentence. */
const BREAKS = words("(?<=[.!?])\\s+", "\\n+", "[;:]\\s*", "\\s+[-\u2013\u2014]\\s+", ",?\\s+(?:but|though|although|however|while|because|since|except)\\s+", `,\\s+(?:and |so |or )?(?=${STARTS}\\b)`, `\\s+and\\s+(?=(?:i|we)\\b)`, `(?<=\\b(?:rent|lease|included|separately|${LANDLORD}|(?:no|any|pay|pay for) (?:${HEAT}|${COOL})))\\s+and\\s+(?=${TERM}\\b)`);
const clausesOf = (text: string) => text.replaceAll("\u2019", "'").replace(/\b(do|does|did|is|are|has|have|wo|ai)nt\b/gi, "$1n't").split(BREAKS).filter((clause) => clause.trim());

/** What one statement says of a bill. `asked` is what the app has just asked for, `alone` in a question by itself. */
function billIn(clause: string, asked: readonly Topic[], alone: boolean): Said {
  const as = (topics: readonly Topic[], word: Word): Said => Object.fromEntries(topics.map((topic) => [topic, word]));
  const topicsIn = (text: string) => NAMED.filter(([, names]) => names.test(text)).map(([topic]) => topic);
  const named = topicsIn(clause);
  if (UNSURE.test(clause)) return as(named.length > 0 ? named : ELSEWHERE.test(clause) ? [] : asked, "open");
  if (SUPPOSED.test(clause)) return {};
  if (NOT_IN_RENT.test(clause)) return as(named.length > 0 ? named : asked, IN_RENT.test(clause.replace(NOT_IN_RENT, " ")) ? "open" : "yes");
  if (named.length > 0) {
    const without = HAS_NO.exec(clause);
    if (without) return { ...as(named, "open"), ...as(topicsIn(without[0]), "no") };
    // Of a sentence with both of them in two halves nobody knows which one is meant. And LEAP covers a bill, while the landlord takes it away.
    const both = TOGETHER.test(clause) && !AMOUNT.test(clause.replace(RENT_AMOUNT, " "));
    if (PAYS_NO.test(clause) || (IN_RENT.test(clause) && !(HELP.test(clause) && !/\b(rent|landlord)\b/i.test(clause)))) return as(named, named.length === 1 || both ? "no" : "open");
    return PAYS.test(clause) && !words(NOT_PAY).test(clause) ? as(named, "yes") : asked.length > 0 ? as(named, "open") : {};
  }
  if (ALL_IN_RENT.test(clause) && IN_RENT.test(clause) && (asked.length > 0 || /\butilities\b/i.test(clause))) return as(["heating", "cooling"], "no");
  if (NO_TO_THAT.test(clause)) return as(asked, "no");
  // Somebody who pays for electricity hasn't said that it's for heat.
  return PAYS_THAT.test(clause) || (ENERGY.test(clause) && PAYS.test(clause) && !/\belectric/i.test(clause) && !words(NOT_PAY).test(clause)) || (alone && AMOUNT.test(clause) && !ELSEWHERE.test(clause)) ? as(asked, "yes") : {};
}

/** What one statement says of help with energy costs: "named" where it asks about it. */
function helpIn(clause: string, asked: boolean): Word | "named" | null {
  const found = HELP.exec(clause);
  const [, dollars, bucks] = (asked && AMOUNT.exec(clause)) || [];
  if (dollars ?? bucks) return Number((dollars ?? bucks)!.replaceAll(",", "")) > 20 ? "yes" : "no";
  if (UNSURE.test(clause)) return found || (asked && !ELSEWHERE.test(clause)) ? "open" : null;
  if (found) return NO_HELP.test(clause.slice(0, found.index)) || NO_HELP_AFTER.test(clause.slice(found.index + found[0].length)) ? "no" : SUPPOSED.test(clause) ? "named" : "yes";
  if (!asked) return null;
  return /^\W*(it|they|we|i) (did not|didn't|never|have not|haven't)\b/i.test(clause) ? "no" : /^\W*(it|they|we|i) (did|paid|got|received)\b/i.test(clause) ? "yes" : null;
}

/** What one turn says. `asked` is what the app's turn before it asked for. */
function saidIn(text: string, asked: readonly Topic[], alone: boolean): Said & { asksOfHelp?: true } {
  const said: Said & { asksOfHelp?: true } = {};
  const bill = asked.filter((topic) => topic !== "aid");
  const clauses = clausesOf(text);
  // "All utilities are included. I only pay for electricity." leaves cooling open.
  const separate = clauses.some((clause) => ENERGY.test(clause) && !NAMED.some(([, names]) => names.test(clause)));
  // "No, nobody is disabled" answers the other half of the question.
  const answers = clauses.some((clause) => ON_PEOPLE.test(clause)) ? asked.filter((topic) => topic === "aid") : asked;
  let yes = false;
  for (const clause of clauses) {
    const no = asked.length > 0 && !UNSURE.test(clause) ? PLAIN_NO.exec(clause) : null;
    if (no) for (const topic of answers) said[topic] = "no";
    else if (PLAIN_YES.test(clause) && !UNSURE.test(clause)) {
      for (const topic of answers) said[topic] = "yes";
      yes = true;
    }
    const rest = no ? clause.slice(no[0].length) : clause;
    const found = separate && ALL_IN_RENT.test(rest) && !NAMED.some(([, names]) => names.test(rest)) ? {} : billIn(rest, bill, alone);
    // "Yes, heat is in my rent" says no to one of them, and its yes isn't one to the other.
    if (yes && Object.values(found).includes("no")) for (const topic of bill) said[topic] = "open";
    Object.assign(said, found);
    const help = helpIn(rest, asked.includes("aid"));
    if (help === "named") said.asksOfHelp = true;
    else if (help) said.aid = help;
  }
  if (clauses.some((clause) => CHARGED_ON.test(clause))) for (const topic of ["heating", "cooling"] as const) if (said[topic] === "no") said[topic] = "open";
  return said;
}

/** What the visitor has said of this household, and whether the app has asked for a bill of its own. */
function saidOf(chat: readonly ChatTurn[], home: Home): Said & { asked: boolean } {
  const all: Said & { asked: boolean } = { asked: false };
  const asks = ({ text }: ChatTurn) => [...Object.values(BILL_QUESTIONS), LEAP_QUESTION].filter((question) => text.includes(question));
  chat.forEach((turn, i) => {
    const before = chat[i - 1]?.role === "assistant" ? chat[i - 1] : undefined;
    const questions = asks(turn.role === "assistant" ? turn : before ?? turn);
    // An answer is about the household of its question, and other words are about the one that is calculated next.
    const about = turn.role === "assistant" ? homeIn(turn, questions) : before && questions.length > 0 ? homeIn(before, questions) : chat.slice(i + 1).map((later) => homeIn(later)).find(Boolean);
    const own = sameHome(about, home);
    if (turn.role === "assistant") {
      if (own && questions.some((question) => question !== LEAP_QUESTION)) all.asked = true;
      return;
    }
    const topics = new Set(questions.flatMap((question): Topic[] => (question === LEAP_QUESTION ? ["aid"] : question === COOLING_QUESTION ? ["cooling"] : question === HEATING_QUESTION ? ["heating"] : ["heating", "cooling"])));
    const { asksOfHelp, ...said } = saidIn(turn.text, [...topics], before?.text.match(/\?/g)?.length === 1);
    // What opens a question holds for every household, and what settles one for its own.
    for (const [topic, word] of Object.entries(said) as Array<[Topic, Word]>) if (own || (topic === "aid" && word !== "no")) all[topic] = word;
    if (asksOfHelp) all.aid ??= "open";
  });
  return all;
}

/** Whether the visitor has said that this household pays for heating or cooling apart from its rent. Otherwise the part
 *  that is still to be asked for, and undefined where nobody has spoken of it. */
export function billSaid(chat: readonly ChatTurn[], home: Home): "yes" | "no" | keyof typeof BILL_QUESTIONS | undefined {
  const { heating, cooling, asked } = saidOf(chat, home);
  if (heating === "yes" || cooling === "yes") return "yes";
  if (heating === "no" && cooling === "no") return "no";
  if (!asked) return heating || cooling ? "open" : undefined;
  return heating === "no" ? "cooling" : cooling === "no" ? "heating" : "open";
}
/** Whether the app has asked for it. */
export const billAsked = (chat: readonly ChatTurn[], home: Home): boolean => saidOf(chat, home).asked;
/** Whether it got help with energy costs, in the visitor's words. */
export const helpSaid = (chat: readonly ChatTurn[], home: Home): Word | undefined => saidOf(chat, home).aid;
