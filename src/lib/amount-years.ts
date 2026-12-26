/**
 * Amounts that hold for one year only: the tax brackets and credits, and the
 * yearly tables of two States. The rules hold them for `LAST_YEAR`, and the
 * engine would go on with the same amounts for every later year.
 *
 * So these programs give nothing for a later year. Which year is meant doesn't
 * rest on the model: the app reads it in the visitor's own messages, and where
 * nobody named one, it's the current year.
 *
 * With a release that holds the next year's amounts, `LAST_YEAR` moves on; the
 * test of this file fails until it does.
 */
import { periodStartDate } from "./annual-updates";
import type { CatalogProgram } from "./catalog";
import { defaultPeriodFor } from "./request-builder";
import type { ChatTurn } from "./snap-household";

/** The last year for which the rules hold these amounts. */
export const LAST_YEAR = 2026;

/** The programs, each with the period that stands for `LAST_YEAR`. SNAP isn't
 *  among them: its answer names the year of its standards. */
export const YEARLY: ReadonlyMap<string, string> = new Map([
  ["us-fiit", String(LAST_YEAR)],
  ["us-ny-income-tax", String(LAST_YEAR)],
  ["us-ak-tanf", `${LAST_YEAR}-12`],
  ["us-md-tca", `${LAST_YEAR}-12`],
]);

export const noAmountsFor = (year: number): string => `We don't have the ${year} amounts yet. I can calculate ${LAST_YEAR}: just write "${LAST_YEAR}".`;

/** A chat about one of these programs. */
const ABOUT = /\b(tax(es)?|eitc|eic|ctc|credits?|refunds?|irs|deductions?|brackets?|alaska|maryland|impuestos?|creditos?|reembolsos?|deduccion(es)?)\b/;
const NEXT_YEAR =
  /\b(next|coming|following|upcoming) (tax |calendar )?year\b|\b(proximo|siguiente|nuevo) ano\b|\bano (que viene|proximo|siguiente|entrante|nuevo)\b/;
const AFTER = new RegExp(`\\b(after|beyond|past|despues de(l)?) (the year |ano )?${LAST_YEAR}\\b`);
const IN_WORDS = [/\b(twenty[- ]twenty[- ]seven|dos mil veintisiete)\b/, /\b(twenty[- ]twenty[- ]eight|dos mil veintiocho)\b/];

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The years that a message names, from the one before `LAST_YEAR` on. An
 *  earlier one is mostly somebody's year of birth. */
function yearsIn(text: string, now: Date): number[] {
  const words = plain(text);
  return [
    ...[...words.matchAll(/(?<![\d$.,])20\d\d(?!\d|[.,]\d)/g)].map(([year]) => Number(year)).filter((year) => year >= LAST_YEAR - 1),
    ...(NEXT_YEAR.test(words) ? [now.getFullYear() + 1] : []),
    ...(AFTER.test(words) ? [LAST_YEAR + 1] : []),
    ...IN_WORDS.flatMap((pattern, i) => (pattern.test(words) ? [2027 + i] : [])),
  ];
}

/** The year the visitor asks about: the latest one in the last message that
 *  names any. Without one it's the current year. */
export function yearAsked(turns: readonly ChatTurn[], now = new Date()): { year: number; named: boolean } {
  const named = turns.filter((turn) => turn.role === "user").map((turn) => yearsIn(turn.text, now)).filter((years) => years.length > 0).at(-1);
  return named ? { year: Math.max(...named), named: true } : { year: now.getFullYear(), named: false };
}

/** The period for a call, and the sentence in place of its results where they
 *  would be a later year's. A visitor who wrote "2026" gets 2026 also where
 *  the call names no period. */
export function amountYear(
  program: CatalogProgram, requested: string | undefined, turns?: readonly ChatTurn[], now = new Date()
): { period: string | undefined; past: string | null } {
  const last = YEARLY.get(program.slug);
  if (!last) return { period: requested, past: null };
  const asked = turns && yearAsked(turns, now);
  const period = requested?.trim() ? requested : asked?.named && asked.year === LAST_YEAR ? last : requested;
  const starts = Number(periodStartDate(period?.trim() || defaultPeriodFor(program, now)).slice(0, 4));
  const year = Math.max(starts, asked?.year ?? 0);
  return { period, past: year > LAST_YEAR ? noAmountsFor(year) : null };
}

/** What stands in place of an amount from the model's own knowledge, where the
 *  visitor asks about a later year of one of these programs; or null. */
export function laterYear(turns: readonly ChatTurn[], now = new Date()): string | null {
  const { year } = yearAsked(turns, now);
  return year > LAST_YEAR && turns.some((turn) => turn.role === "user" && ABOUT.test(plain(turn.text))) ? noAmountsFor(year) : null;
}

/** The numbers the visitor wrote: an answer may repeat them. */
export const numbersIn = (turns: readonly ChatTurn[]): number[] =>
  turns.filter((turn) => turn.role === "user").flatMap((turn) => [...turn.text.matchAll(/\d[\d,]*/g)].map(([digits]) => Number(digits.replace(/,/g, ""))));
