/**
 * Programs whose rules end with a year.
 *
 * The release says how long each rule holds (`versions` in the catalog). Where a
 * published result has a last day, the engine calculates nothing of the program
 * for a later period. So a call without a period, or with one after that day, is
 * calculated for the last year that the rules have. From the next January 1 on the
 * app says above the answer which year that is, whatever the visitor or the
 * assistant wrote. Today these programs are the income taxes, and the sentence
 * names them.
 */
import type { TextStreamPart, ToolSet } from "ai";

import { periodStartDate } from "./annual-updates";
import { getCatalog, type CatalogOutput, type CatalogProgram } from "./catalog";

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

/** Whether the catalog says that one result holds on a day after the program's last
 *  one: a version of its own covers the day, or it has none and rests on a condition
 *  that the release answers by the year (the senior deduction ends with 2028). */
export function holdsOn(program: CatalogProgram, output: CatalogOutput, day: string): boolean {
  if (output.versions) return output.versions.some(({ effective_from, effective_to = day }) => effective_from <= day && day <= effective_to);
  const byYear = new Set(Object.values(program.inputs).flat().filter((slot) => slot.default_by_period).map((slot) => slot.name));
  return [output, ...program.outputs.filter(({ name }) => output.zero_unless?.includes(name))].some(({ requires }) => requires?.some(({ slot }) => byYear.has(slot)));
}

/** What a result says about its year: the sentence goes to the visitor, this to the assistant. */
interface ForLastYear { calculated_year: number; year_hint: string }
export const yearSentence = (year: number) => `The income tax amounts here are for ${year}. Axiom doesn't have the amounts for later years yet.`;

/** The period to calculate for. `output` is given for a look-up: a single result that
 *  holds in the period asked for keeps it. */
export function periodFor(program: CatalogProgram, period: string | undefined, output?: CatalogOutput, now = new Date()): { period?: string; year?: ForLastYear } {
  const last = lastDay(program);
  if (!last) return { period };
  const later = period !== undefined && periodStartDate(period) > last;
  if (later && output && holdsOn(program, output, periodStartDate(period))) return { period };
  const at = later ? last.slice(0, period.length) : period;
  const [lastYear, thisYear] = [Number(last.slice(0, 4)), now.getUTCFullYear()];
  const year = at ? Number(at.slice(0, 4)) : Math.min(lastYear, thisYear);
  if (year !== lastYear || !(later || thisYear > lastYear)) return { period: at };
  return { period: at, year: { calculated_year: year, year_hint: `Call every income tax amount here ${year}. Don't call it the amount of a later year.` } };
}

/** The answer with the sentence on its year: once, before the first text after a
 *  result for the last year, or by itself where the answer ends or breaks off without
 *  one. All other text goes through as it comes, in its order. Only the same sentence,
 *  written by the assistant too, is taken out; one from before the result is enough. */
export function withYearSentence<IN, TOOLS extends ToolSet>(answer: TransformStream<IN, TextStreamPart<TOOLS>>): TransformStream<IN, TextStreamPart<TOOLS>> {
  type Out = TransformStreamDefaultController<TextStreamPart<TOOLS>>;
  let sentence = "";
  let said = false;
  /** The text that went out. */
  let sent = "";
  /** The end of the text, as long as it can be the beginning of the sentence. */
  let held = "";
  /** The assistant's own sentence was just taken out: the space after it goes too. */
  let cut = false;
  /** The sentence went out by itself: what still comes starts a paragraph. */
  let alone = false;
  const write = (out: Out, text: string) => {
    sent += text;
    out.enqueue({ type: "text-delta", textDelta: text });
  };
  const say = (out: Out, text: string) => {
    said = true;
    alone = !text;
    write(out, [sent && "\n\n".slice(/\n{0,2}$/.exec(sent)![0].length), sentence, text && `\n\n${text}`].join(""));
  };
  const put = (out: Out, words: string) => {
    const text = cut || alone || (sentence && !said) ? words.trimStart() : words;
    if (!text) return;
    const before = alone ? "\n\n" : "";
    cut = alone = false;
    if (sentence && !said) say(out, text);
    else write(out, before + text);
  };
  const plain = (text: string) => text.replaceAll("\u2019", "'");
  const read = (out: Out, text: string) => {
    held += text;
    for (let at = plain(held).indexOf(sentence); at >= 0; at = plain(held).indexOf(sentence)) {
      put(out, held.slice(0, at));
      held = held.slice(at + sentence.length);
      cut = true;
    }
    let keep = Math.min(held.length, sentence.length - 1);
    while (keep > 0 && !sentence.startsWith(plain(held.slice(-keep)))) keep--;
    put(out, held.slice(0, held.length - keep));
    held = held.slice(held.length - keep);
  };
  const rest = (out: Out) => {
    put(out, held);
    held = "";
  };
  /** An answer that ends or breaks off without a word after its result still says the year. */
  const end = (out: Out) => {
    rest(out);
    if (sentence && !said) say(out, "");
  };
  const readable = answer.readable.pipeThrough(new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
    transform(part, out) {
      if (part.type === "text-delta") {
        if (sentence) read(out, part.textDelta);
        else write(out, part.textDelta);
        return;
      }
      if (part.type === "error" || part.type === "finish" || (part.type === "step-finish" && part.finishReason !== "tool-calls")) end(out);
      else rest(out);
      const { calculated_year } = ((part.type === "tool-result" && (part as unknown as { result?: unknown }).result) || {}) as Partial<ForLastYear>;
      if (calculated_year && !sentence) {
        sentence = yearSentence(calculated_year);
        said = plain(sent).includes(sentence);
      }
      out.enqueue(part);
    },
    flush: end,
  }));
  return { readable, writable: answer.writable };
}
