/** Every sentence the app can write into an answer has its Spanish pair. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { noAmountsFor } from "./amount-years";
import { getCatalog, getProgram } from "./catalog";
import { askForAll, SENTENCES } from "./child-tax-credit";
import { AMOUNT_LEFT_OUT } from "./paused-answer";
import { PAUSED_PROGRAMS, pausedReply, pausedStatesIn } from "./paused-programs";
import { givenLines, takenAsGiven } from "./snap-given";
import { ageContradiction, CITY_QUESTION, questionBefore, SNAP_QUESTION, STATE_QUESTION } from "./snap-household";
import { MEMBER_CANNOT_GET_SNAP } from "./snap-members";
import { UNDETERMINED } from "./snap-undetermined";
import { forVisitor, inSpanish, languageOf, PAIRS, wroteSentence } from "./spanish";
import { deductionAnswer } from "./standard-deduction";
import { FAMILIES, STOPS, withoutOneByOne } from "./stopped-results";

/** Words that every English sentence of the app has one of. */
const ENGLISH = /\b(the|and|your?|is|are|isn't|can't|yet|for|of|with|its|this|that|how|what|which|who|please|people|person|month|nobody|everybody|or)\b/i;
const user = (text: string) => [{ role: "user" as const, text }];
const source = (file: string) => readFileSync(path.resolve(__dirname, file), "utf8");

/** Whatever the app can write, from the places that hold it. */
const written: string[] = [
  ...Object.values(SENTENCES), askForAll(), AMOUNT_LEFT_OUT, deductionAnswer(getCatalog().amounts),
  ...STOPS.flatMap((stop) => [stop.sentence, withoutOneByOne(stop.sentence), stop.without ?? ""]),
  ...FAMILIES.flatMap((family) => [family.question, family.none]),
  ...Object.keys(PAUSED_PROGRAMS).map(pausedReply), ...STOPS.filter((stop) => !stop.outputs).map((stop) => pausedReply(stop.program)),
  SNAP_QUESTION, STATE_QUESTION, CITY_QUESTION, MEMBER_CANNOT_GET_SNAP, ...Object.values(UNDETERMINED), noAmountsFor(2027),
  // The questions of snap-members.ts and the lines of the app's own tax answer stand only in the code.
  ...[...source("snap-members.ts").matchAll(/const ask = "([^"]+)"|error: `([^`$]+) \$\{ask\}`/g)].map(([, ask, error]) => ask ?? error),
  ...[...source("child-tax-credit.ts").matchAll(/lines\.push\("([^"]+)"\)/g)].map(([, line]) => line),
].filter(Boolean);

describe("the pairs", () => {
  it("cover every sentence that the app can write", () => {
    expect(written.length).toBeGreaterThan(75);
    for (const sentence of written) {
      const spanish = inSpanish(sentence);
      expect(spanish, sentence).not.toMatch(ENGLISH);
      expect(spanish.match(/\d[\d,.]*\d|\d/g), sentence).toEqual(sentence.match(/\d[\d,.]*\d|\d/g));
    }
  });

  it("are used, each of them", () => {
    const all = written.join("\n");
    const lines = [
      "This assumes that you have no other income, and that the IRS hasn't denied you this credit in an earlier year.",
      "Is anybody in your household 60 or over, or disabled?", "If one of these is wrong, tell me.",
    ];
    expect(PAIRS.map(([english]) => english).filter((english) => !all.includes(english) && !lines.includes(english))).toEqual([]);
  });

  it("cover the sentences with a State, a year or an amount in them", () => {
    for (const [english, spanish] of [
      ["Axiom can calculate the child tax credit only for 2026 so far. The IRS or a tax preparer can tell you the amount.", "Por ahora, Axiom puede calcular el crédito tributario por hijos solo para 2026. El IRS o un preparador de impuestos puede decirle la cantidad."],
      ["**Your earned income tax credit for 2026 is $3,923.** This assumes", "**Su crédito tributario por ingreso del trabajo (EITC) de 2026 es de $3,923.** This assumes"],
      ["Your regular tax for 2026, before credits, is $1,585.", "Su impuesto regular de 2026, antes de los créditos, es de $1,585."],
      [
        "This assumes a total income of no more than $400,000, no income but wages, and no other tax credits.",
        "Esto supone un ingreso total de no más de $400,000, que no hay más ingresos que el salario y que no hay otros créditos tributarios.",
      ],
      ["This assumes no income but wages and no other tax credits.", "Esto supone que no hay más ingresos que el salario y que no hay otros créditos tributarios."],
      ["This assumes no other tax credits.", "Esto supone que no hay otros créditos tributarios."],
    ]) expect(inSpanish(english)).toBe(spanish);
    expect(inSpanish(pausedReply("us-nc-snap"))).toMatch(/^Axiom todavía no puede calcular SNAP para Carolina del Norte: /);
    const age = (ages: number[]) => ageContradiction(getProgram("us-co-snap")!, { members: ages.map((member_age) => ({ facts: { member_age } })) })!.error;
    expect(inSpanish(age([64]))).toBe(
      "La persona tiene 64 años, pero no se indicó como persona de 60 años o más o con discapacidad, así que Axiom no calculó SNAP. ¿Hay alguien en su hogar que tenga 60 años o más o una discapacidad?"
    );
    expect(inSpanish(age([64, 30, 71]))).toMatch(/^La persona 1 tiene 64 años y la persona 3 tiene 71 años, pero/);
  });

  it("cover the line on what a SNAP result took as given", () => {
    const line = (slug: string, facts: object, members?: object[]) =>
      inSpanish(givenLines([{ result: "$298", facts: takenAsGiven({ program: getProgram(slug)!, period: "2026-01", facts, ...(members && { members }) } as never) }]));
    const alone = line("us-co-snap", { household_size: 1, household_lives_in_application_state: true });
    expect(alone).toMatch(/^Esto supone: usted vive en Colorado, 1 persona, .*, nadie tiene 60 años o más ni una discapacidad, .*sin .* ni .*, se cumplen las reglas de trabajo\. Si algo de esto no es correcto, dígamelo\.$/);
    for (const text of [
      alone, line("us-ny-snap", { household_size: 1, household_resides_in_new_york_city: true }), line("us-ny-snap", { household_size: 3, household_resides_in_new_york_city: false }),
      line("us-ca-snap", { snap_gross_monthly_earned_income: 1800, household_shelter_costs_incurred: 1200.5 }, [{ facts: { member_is_us_citizen: true } }, { facts: { member_is_us_citizen: false } }]),
    ]) expect(text).not.toMatch(ENGLISH);
    expect(inSpanish("$571 takes as given: you live in Colorado, 2 people.\n\n$646 takes as given: you live in Colorado, 3 people."))
      .toBe("$571 supone: usted vive en Colorado, 2 personas.\n\n$646 supone: usted vive en Colorado, 3 personas.");
    expect(inSpanish("$571 and $646 takes as given: you live in Colorado, 2 people.")).toBe("$571 y $646 suponen: usted vive en Colorado, 2 personas.");
  });
});

describe("the visitor's language", () => {
  it("is the one of the last message, by a closed list of words", () => {
    for (const text of [
      "¿Cuánto es mi crédito tributario por hijos?", "Soy madre soltera con dos hijos y gané $40,000", "Cuanto recibo de SNAP en Georgia", "¿Cuánto es mi child tax credit?",
      "Vivo en Los Angeles y no tengo ingresos", "head of household, gané $15,000", "Sí", "gracias", "cupones de alimentos en Texas", "Mis hijos viven conmigo",
    ]) expect(languageOf(user(text)), text).toBe("es");
    for (const text of [
      "Single dad, kids 8 and 5 with SSNs, $40,000 in wages in 2026. What's my EITC?", "How much SNAP would I get in Los Angeles?", "TANF in Texas for a family of three?", "My son lives in El Paso",
      "Food stamps in Georgia", "Yes, both live with me", "Maximum SNAP, 4 people, Colorado", "I live in Las Vegas, NM",
    ]) expect(languageOf(user(text)), text).toBe("en");
    // Nothing to go by, or something of both.
    for (const text of ["EITC 2026", "$0", "Hola, how much SNAP do I get?"]) expect(languageOf(user(text)), text).toBe("both");
    expect(languageOf([])).toBe("both");
  });

  it("goes by an earlier message where the last one has no word of either", () => {
    const chat = (...texts: string[]) => texts.flatMap((text) => [{ role: "user", text }, { role: "assistant", text: "How much? ¿Cuánto?" }]);
    expect(languageOf(chat("¿Cuánto es mi crédito?", "$0"))).toBe("es");
    expect(languageOf(chat("How much is my credit?", "$0"))).toBe("en");
    expect(languageOf(chat("How much is my credit?", "¿Y en Texas?"))).toBe("es");
  });

  it("decides what goes out, and leaves the other words as they are", () => {
    const text = `Texto del modelo: $2,200.\n\n${SENTENCES.notDenied}`;
    expect(forVisitor(text, user("How much is it?"))).toBe(text);
    expect(forVisitor(text, user("¿Cuánto es?"))).toBe(`Texto del modelo: $2,200.\n\n${inSpanish(SENTENCES.notDenied)}`);
    expect(forVisitor(text, user("$0"))).toBe(`${text}\n\n${inSpanish(SENTENCES.notDenied)}`);
  });
});

describe("a chat in Spanish about SNAP", () => {
  it("gets each question once", () => {
    const program = getProgram("us-co-snap")!;
    const first = { role: "user" as const, text: "¿Cuánto SNAP recibo en Colorado? Vivo solo." };
    const question = questionBefore(program, [first])!.error;
    for (const asked of [question, inSpanish(question), forVisitor(question, [])]) {
      expect(wroteSentence(asked, SNAP_QUESTION)).toBe(true);
      expect(questionBefore(program, [first, { role: "assistant", text: asked }, { role: "user", text: "Nada, y nadie." }])).toBeNull();
    }
  });

  it("knows a paused State by its Spanish name", () => {
    expect(pausedStatesIn("Vivo en Carolina del Norte")).toEqual(["us-nc-snap"]);
    expect(pausedStatesIn("Vivo en Carolina del Sur")).toEqual(["us-sc-snap"]);
    expect(pausedStatesIn("I live in North Carolina")).toEqual(["us-nc-snap"]);
  });
});
