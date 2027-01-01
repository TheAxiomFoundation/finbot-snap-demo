/**
 * Programs whose rules end with a year, and the year a visitor asks about.
 *
 * The release says how long each rule holds (`versions` in the catalog). Where a
 * published result has a last day, the engine calculates nothing of the program
 * for a later period. So a call that names no year gets the last one that the
 * rules have, and the app says so above the amount (paused-answer.ts). Somebody
 * who asks for a later year gets no amount, and is offered the last one.
 */
import { getCatalog, type CatalogProgram } from "./catalog";
import type { ChatTurn } from "./snap-household";

/** By program: the first day on which the rules of a published result end. */
const LAST_DAYS = new Map(getCatalog().programs.flatMap(({ slug, certified_outputs, outputs }) => {
  const ends = outputs.filter(({ name }) => certified_outputs.includes(name)).flatMap(({ versions = [] }) => {
    const days = versions.map(({ effective_to }) => effective_to ?? "");
    return days.length > 0 && !days.includes("") ? [days.sort().at(-1)!] : [];
  });
  return ends.length > 0 ? [[slug, ends.sort()[0]] as const] : [];
}));

/** The last day for which the program calculates, or undefined if its rules go on. */
export const lastDay = ({ slug }: Pick<CatalogProgram, "slug">): string | undefined => LAST_DAYS.get(slug);

export const LATER_YEAR = "year_not_available";
export const yearNote = (year: number, later: number) => `This is for ${year}. Axiom doesn't have the ${later} amounts yet.`;
export const laterYearReply = (later: number, last: number) => `Axiom doesn't have the ${later} amounts yet. I can calculate ${last}: just write "${last}".`;

const NEXT_YEAR = /\b(next|coming|following|upcoming) (tax |calendar )?year\b|\b(proximo|siguiente|nuevo) ano\b|\bano (que viene|proximo|siguiente|entrante|nuevo)\b/;
const IN_WORDS = /\b(?:twenty[- ]twenty[- ]|dos mil veinti)(six|seis|seven|siete|eight|ocho)\b/g;
const WORDS: Record<string, number> = { six: 2026, seis: 2026, seven: 2027, siete: 2027, eight: 2028, ocho: 2028 };

/** The years that a text names, from the one before `last` on: an earlier one is
 *  mostly somebody's year of birth. An amount of money isn't a year. */
function yearsIn(text: string, last: number, now: Date): number[] {
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return [
    ...[...words.matchAll(/(?<![\d$.,])20\d\d(?!\d|[.,]\d|\s*(?:dollars|usd|bucks|dolares)\b)/g)].map(([year]) => Number(year)).filter((year) => year >= last - 1),
    ...[...words.matchAll(IN_WORDS)].map(([, word]) => WORDS[word]),
    ...(NEXT_YEAR.test(words) ? [now.getFullYear() + 1] : []),
    ...(new RegExp(`\\b(after|beyond|despues del?) (the year |ano )?${last}\\b`).test(words) ? [last + 1] : []),
  ];
}

/** The year a visitor asks about, in English or Spanish: the latest one in their
 *  last message that names any. */
export function yearNamed(chat: readonly ChatTurn[], last: number, now = new Date()): number | undefined {
  const named = chat.filter(({ role }) => role === "user").map(({ text }) => yearsIn(text, last, now)).filter((years) => years.length > 0).at(-1);
  return named && Math.max(...named);
}

interface CallPeriod {
  period?: string;
  /** The sentence above the results. */
  year_note?: string;
  /** What the tools return in their place. */
  refused?: { error: string; kind: string; program: string; hint: string };
}

/** The period to calculate for, and the sentence above its results or in their place.
 *  A later year in the call counts only if the visitor named one too: the assistant
 *  knows today's date. Without a chat (scripts, tests) the call's year counts. */
export function periodFor(program: CatalogProgram, period: string | undefined, chat?: readonly ChatTurn[], now = new Date()): CallPeriod {
  const last = Number(lastDay(program)?.slice(0, 4) ?? 0);
  if (!last) return { period };
  const called = period ? Number(period.slice(0, 4)) : 0;
  const named = chat ? yearNamed(chat, last, now) : undefined;
  if (called > last && (!chat || (named ?? 0) > last)) {
    const hint = "Nothing was calculated. Reply with the sentences in `error`, word for word. Give no amount for that year, also not from memory, and calculate another year only if the user asked for it too.";
    return { period, refused: { error: laterYearReply(called, last), kind: LATER_YEAR, program: program.slug, hint } };
  }
  const kept = called > last ? undefined : period;
  const year = kept ? called : Math.min(last, now.getFullYear());
  const later = Math.max(now.getFullYear(), called, named ?? 0);
  const says = later > last && named !== year && (!kept || (chat !== undefined && year === last));
  return { period: kept, ...(says && { year_note: yearNote(year, later) }) };
}
