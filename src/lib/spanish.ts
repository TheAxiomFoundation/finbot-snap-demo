/**
 * The app's own sentences in Spanish.
 *
 * Whatever the app writes into an answer itself has its pair here: why a
 * result is missing, who can tell, a question, an assumption. The rest of the
 * code works with the English sentence, in tools, history and tests. Spanish
 * comes in as the last step before an answer goes out (`forVisitor`), so the
 * two can't differ in what they stop.
 *
 * The visitor's last message decides, by a short closed list of words. In
 * doubt both languages go out, one below the other.
 *
 * The test of this file goes through every sentence the app can write, and
 * fails for one without a pair.
 */

const STATES: Readonly<Record<string, string>> = {
  "New York": "Nueva York", "North Carolina": "Carolina del Norte", "South Carolina": "Carolina del Sur",
};
const state = (name: string) => STATES[name] ?? name;
/** A State's name in a text, under its English or its Spanish name. */
export const stateNames = (name: string): string[] => (STATES[name] ? [name, STATES[name]] : [name]);

const EITC = "crédito tributario por ingreso del trabajo (EITC)";
const CTC = "crédito tributario por hijos";
const PREPARER = "El IRS o un preparador de impuestos puede";

/** Sentence by sentence, so that one that ends several texts stands here once. */
export const PAIRS: ReadonlyArray<readonly [string, string]> = [
  // -- The tax credits -------------------------------------------------------
  ["The child tax credit may be larger than your tax here, and then you may get only part of the rest.", `En este caso, el ${CTC} puede ser mayor que su impuesto, y entonces es posible que reciba solo una parte del resto.`],
  ["Axiom can't calculate that part yet.", "Axiom todavía no puede calcular esa parte."],
  ["The credit for other dependents may be larger than your tax here, and then you don't get the rest.", "En este caso, el crédito por otros dependientes puede ser mayor que su impuesto, y entonces no recibe el resto."],
  ["Axiom can't calculate the amount yet.", "Axiom todavía no puede calcular la cantidad."],
  ["Axiom can calculate the child tax credit so far only in simple cases: income from wages, and no other credits, adjustments or special rules.", `Por ahora, Axiom puede calcular el ${CTC} solo en casos sencillos: ingresos de un salario, sin otros créditos, ajustes ni reglas especiales.`],
  ["Axiom couldn't check the child tax credit just now, so it isn't shown.", `Axiom no pudo comprobar el ${CTC} en este momento, por eso no se muestra.`],
  ["What is your total income for the year before deductions (your adjusted gross income)?", "¿Cuál es su ingreso total del año antes de las deducciones (su ingreso bruto ajustado)?"],
  ["The credit gets smaller for high incomes.", "El crédito es menor cuando los ingresos son altos."],
  ["Axiom needs it for your earned income tax credit.", `Axiom lo necesita para su ${EITC}.`],
  ["Axiom can't calculate the earned income tax credit yet for somebody with income from abroad.", `Axiom todavía no puede calcular el ${EITC} de una persona con ingresos del extranjero.`],
  ["These amounts are without the additions for age and blindness.", "Estas cantidades no incluyen los aumentos por edad y por ceguera."],
  [
    "Somebody who can be claimed as a dependent, or who files separately while the spouse itemizes, may get less.",
    "Una persona a la que otra puede declarar como dependiente, o que presenta una declaración por separado mientras su cónyuge detalla las deducciones, puede recibir menos.",
  ],
  ["A State's income tax can have its own amounts. Source: IRS, Rev. Proc. 2025-32.", "El impuesto sobre los ingresos de un estado puede tener sus propias cantidades. Fuente: IRS, Rev. Proc. 2025-32."],
  ["This assumes that your income from investments is within the limit for this credit.", "Esto supone que sus ingresos por inversiones no pasan del límite de este crédito."],
  ["Axiom can't give your earned income tax credit here either.", `En este caso, Axiom tampoco puede darle su ${EITC}.`],
  ["Axiom needs this for the child tax credit: when the credit is larger than your tax, you may get only part of the rest.", `Axiom necesita este dato para el ${CTC}: cuando el crédito es mayor que su impuesto, es posible que reciba solo una parte del resto.`],
  ["A fact from earlier in this chat keeps Axiom from calculating the child tax credit.", `Por un dato anterior de este chat, Axiom no puede calcular el ${CTC}.`],
  ["If it no longer applies, please ask again in a new chat.", "Si ese dato ya no corresponde, vuelva a preguntar en un chat nuevo."],
  ["This assumes that the IRS hasn't denied you this credit in an earlier year.", "Esto supone que el IRS no le ha negado este crédito en un año anterior."],
  ["This assumes that you have no other income, and that the IRS hasn't denied you this credit in an earlier year.", "Esto supone que usted no tiene otros ingresos y que el IRS no le ha negado este crédito en un año anterior."],
  ["I have to calculate your child tax credit again before I can name an amount.", `Tengo que volver a calcular su ${CTC} antes de poder decirle una cantidad.`],
  ["Please ask me for it once more.", "Por favor, pregúntemelo otra vez."],
  ["With this income there is no earned income tax credit.", `Con estos ingresos no hay ${EITC}.`],
  ["Please ask for your earned income tax credit in a separate question, with each child's age, how long the child lived with you, and whether all of you have Social Security numbers.", `Pregunte por su ${EITC} en una pregunta aparte, con la edad de cada hijo, cuánto tiempo vivió con usted y si todos tienen número de Seguro Social.`],
  ["Please ask about the other program in a separate question.", "Pregunte por el otro programa en una pregunta aparte."],
  ["Axiom can't put together the final federal income tax yet: a step between the regular tax and the credits is missing.", "Axiom todavía no puede calcular el impuesto federal final sobre los ingresos: falta un paso entre el impuesto regular y los créditos."],
  ["Axiom can calculate the regular tax, the child tax credit and the earned income credit separately.", `Axiom puede calcular por separado el impuesto regular, el ${CTC} y el crédito por ingreso del trabajo.`],
  ["I left out an amount that Axiom didn't calculate.", "He omitido una cantidad que Axiom no calculó."],
  ["Axiom can give the child tax credit only in simple cases where all of it is certain to be paid.", `Axiom puede dar el ${CTC} solo en casos sencillos en los que es seguro que se paga completo.`],
  ["Axiom can't say yet how much of the child tax credit can be paid out: the yearly increase of that amount is missing.", `Axiom todavía no puede decir cuánto del ${CTC} se puede pagar: falta el aumento anual de esa cantidad.`],
  ["Axiom can't calculate the child tax credit for years before 2025: the amount per child was different then.", `Axiom no puede calcular el ${CTC} para los años anteriores a 2025: entonces la cantidad por hijo era distinta.`],
  ["Axiom can't give this income limit: it's from before 2018.", "Axiom no puede dar este límite de ingresos: es de antes de 2018."],
  ["It can give the current one for the child tax credit, and the IRS or a tax preparer can tell you more.", `Puede dar el límite actual del ${CTC}, y el IRS o un preparador de impuestos puede darle más información.`],
  ["Axiom can't calculate the child tax credit and the earned income credit yet for somebody whose credit was denied before.", `Axiom todavía no puede calcular el ${CTC} ni el ${EITC} de una persona a la que ya le negaron el crédito.`],
  ["The IRS or a tax preparer can tell you the amount.", `${PREPARER} decirle la cantidad.`],
  ["The IRS or a tax preparer can tell you the amount for that year.", `${PREPARER} decirle la cantidad de ese año.`],
  ["The IRS or a tax preparer can tell you the final amount.", `${PREPARER} decirle la cantidad final.`],
  ["The IRS or a tax preparer can tell you whether you can claim them.", `${PREPARER} decirle si usted puede reclamarlos.`],
  ["Otherwise the IRS or a tax preparer can tell you the amount.", "En los demás casos, el IRS o un preparador de impuestos puede decirle la cantidad."],

  // -- Cash assistance and property tax --------------------------------------
  ["Your State's cash assistance office can tell you whether you qualify and for how much.", "La oficina de asistencia en efectivo de su estado puede decirle si usted califica y cuánto recibiría."],
  ["Axiom can't calculate Florida's cash assistance (TCA) yet: its rules don't use the payment standard for the amount, so the result would always be $0.", "Axiom todavía no puede calcular la asistencia en efectivo de Florida (TCA): sus reglas no usan el pago estándar para la cantidad, así que el resultado siempre sería $0."],
  ["Axiom can't calculate CalWORKs for California yet: the increases since 1996 and the current income limits are missing.", "Axiom todavía no puede calcular CalWORKs de California: faltan los aumentos desde 1996 y los límites de ingresos actuales."],
  ["Axiom can't calculate cash assistance for Indiana yet: the income limit and the deduction for work expenses are missing.", "Axiom todavía no puede calcular la asistencia en efectivo de Indiana: faltan el límite de ingresos y la deducción por gastos de trabajo."],
  ["Axiom can't calculate cash assistance for Kansas yet: its rules don't count a family's income, and a part for shelter is missing.", "Axiom todavía no puede calcular la asistencia en efectivo de Kansas: sus reglas no cuentan los ingresos de la familia, y falta una parte para la vivienda."],
  ["Axiom can't calculate cash assistance for New York yet: its rules use one county's rent limit for the whole State, and the part of the wages that doesn't count is missing.", "Axiom todavía no puede calcular la asistencia en efectivo de Nueva York: sus reglas usan el límite de alquiler de un solo condado para todo el estado, y falta la parte del salario que no se cuenta."],
  ["Axiom can't calculate the property tax deferral for Illinois yet: the amount the State's fund has available is missing, so the result would always be $0.", "Axiom todavía no puede calcular el aplazamiento del impuesto sobre la propiedad de Illinois: falta la cantidad disponible en el fondo del estado, así que el resultado siempre sería $0."],
  ["Your county collector can tell you whether you qualify and for how much.", "El recaudador de impuestos de su condado puede decirle si usted califica y por qué cantidad."],
  ["Axiom can give Alaska's maximum cash assistance by family size, but not a family's own amount yet: the deductions from income and the savings test don't reach it.", "Axiom puede dar la asistencia en efectivo máxima de Alaska según el tamaño de la familia, pero todavía no la cantidad de cada familia: el cálculo no incluye las deducciones de los ingresos ni la prueba de ahorros."],
  ["Axiom can't say yet whether a family in Utah qualifies for cash assistance: the income limit is missing.", "Axiom todavía no puede decir si una familia de Utah califica para la asistencia en efectivo: falta el límite de ingresos."],
  ["Axiom can't say yet whether a family in Texas qualifies for cash assistance: its rules don't apply the needs test.", "Axiom todavía no puede decir si una familia de Texas califica para la asistencia en efectivo: sus reglas no aplican la prueba de necesidad."],
  ["Axiom can't calculate Georgia's cash assistance for a family with income yet: the deduction from wages is missing, so the amount could be too low.", "Axiom todavía no puede calcular la asistencia en efectivo de Georgia para una familia con ingresos: falta la deducción del salario, así que la cantidad podría ser demasiado baja."],
  ["This is Georgia's amount for a family without income.", "Esta es la cantidad de Georgia para una familia sin ingresos."],
  ["Axiom can't calculate it with income yet: the deduction from wages is missing.", "Axiom todavía no puede calcularla con ingresos: falta la deducción del salario."],
  ["Axiom can't calculate Texas's cash assistance for a family with income yet: the deductions from income are missing, so the amount could be wrong.", "Axiom todavía no puede calcular la asistencia en efectivo de Texas para una familia con ingresos: faltan las deducciones de los ingresos, así que la cantidad podría ser incorrecta."],
  ["This is the Texas amount for a family without income.", "Esta es la cantidad de Texas para una familia sin ingresos."],
  ["Axiom can't calculate it with income yet: the deductions from income are missing.", "Axiom todavía no puede calcularla con ingresos: faltan las deducciones de los ingresos."],
  ["Is there a child under 18 in your family, or somebody who is pregnant?", "¿Hay en su familia un hijo menor de 18 años o una persona embarazada?"],
  ["Georgia's cash assistance is for families with a child under 18 or somebody who is pregnant.", "La asistencia en efectivo de Georgia es para familias con un hijo menor de 18 años o una persona embarazada."],
  ["Who takes care of the children: one parent, two parents, or neither of them?", "¿Quién cuida a los niños: uno de los padres, los dos o ninguno de ellos?"],
  ["Texas's cash assistance is for families with children.", "La asistencia en efectivo de Texas es para familias con hijos."],
  ["Is there a child under 18 in your family, or one under 19 who is a full-time student?", "¿Hay en su familia un hijo menor de 18 años, o uno menor de 19 que estudia a tiempo completo?"],
  ["Alabama's cash assistance is for families with a child under 18, or under 19 for a full-time student.", "La asistencia en efectivo de Alabama es para familias con un hijo menor de 18 años, o menor de 19 si estudia a tiempo completo."],

  // -- SNAP ------------------------------------------------------------------
  ["Axiom can't calculate the SNAP amount for the first month yet: that month is counted from the day you apply, and this step is missing.", "Axiom todavía no puede calcular la cantidad de SNAP del primer mes: ese mes se cuenta desde el día en que usted hace la solicitud, y falta ese paso."],
  ["It can calculate a full month.", "Sí puede calcular un mes completo."],
  ["Your State's SNAP office can tell you the amount for the first one.", "La oficina de SNAP de su estado puede decirle la cantidad del primer mes."],
  ["Your State's SNAP office can tell you whether you qualify and for how much.", "La oficina de SNAP de su estado puede decirle si usted califica y cuánto recibiría."],
  ["I can still explain the law, or estimate other programs.", "Sí puedo explicarle la ley o hacer un cálculo aproximado de otros programas."],
  ["Axiom can't give this savings limit: it's the law's amount before the yearly increases.", "Axiom no puede dar este límite de ahorros: es la cantidad de la ley antes de los aumentos anuales."],
  ["It can give the increased one, and your State's SNAP office can tell you more.", "Puede dar la cantidad ya aumentada, y la oficina de SNAP de su estado puede darle más información."],
  ["Before I calculate SNAP: how much money does your household have in cash and bank accounts, and is anybody in it 60 or over, or disabled?", "Antes de calcular SNAP: ¿cuánto dinero tiene su hogar en efectivo y en cuentas de banco, y hay alguien en el hogar que tenga 60 años o más o una discapacidad?"],
  ["Which State do you live in now?", "¿En qué estado vive usted ahora?"],
  ["Do you live in New York City?", "¿Vive usted en la ciudad de Nueva York?"],
  ["Is anybody in your household 60 or over, or disabled?", "¿Hay alguien en su hogar que tenga 60 años o más o una discapacidad?"],
  ["Axiom can't calculate SNAP yet for a household where one member can't get it.", "Axiom todavía no puede calcular SNAP para un hogar en el que una persona no puede recibirlo."],
  ["The others may still qualify, so please ask your SNAP office.", "Es posible que las demás califiquen; por favor, pregunte en su oficina de SNAP."],
  ["Axiom needs one more answer before it calculates SNAP.", "Axiom necesita una respuesta más antes de calcular SNAP."],
  ["Is the student enrolled at least half time?", "¿El estudiante está inscrito al menos a medio tiempo?"],
  ["Axiom needs to know about everybody in the household before it calculates SNAP.", "Axiom necesita saber de todas las personas del hogar antes de calcular SNAP."],
  ["Who lives in the household, and is there anybody in it who can't get SNAP?", "¿Quién vive en el hogar, y hay alguien que no puede recibir SNAP?"],
  ["How many people live in your household?", "¿Cuántas personas viven en su hogar?"],
  ["Axiom can't tell yet whether this household can get SNAP in Colorado.", "Axiom todavía no puede decir si este hogar puede recibir SNAP en Colorado."],
  ["Colorado has a higher income limit and often no savings limit, so please ask your county office.", "Colorado tiene un límite de ingresos más alto y muchas veces ningún límite de ahorros; por favor, pregunte en la oficina de su condado."],
  ["If one of these is wrong, tell me.", "Si algo de esto no es correcto, dígamelo."],
];

/** The questions for the child tax credit, which the app puts together. */
const QUESTIONS: ReadonlyArray<readonly [string, string]> = [
  ["how do you file: single, jointly, separately or as head of household", "¿Cómo declara sus impuestos: como soltero, en conjunto, por separado o como cabeza de familia?"],
  ["how much did you earn from work in the year", "¿Cuánto ganó por su trabajo en el año?"],
  ["what is your taxable income, after deductions", "¿Cuál es su ingreso tributable, después de las deducciones?"],
];
const ASKED = Array.from({ length: 7 }, (_, i) => QUESTIONS.filter((_, k) => (i + 1) & (1 << k))).map((some): readonly [string, string] => {
  const words = some.map(([english]) => english).join(", and ");
  return [`${words[0].toUpperCase()}${words.slice(1)}?`, some.map(([, spanish]) => spanish).join(" ")];
});

/** The longest first: none is cut by a shorter one inside it. */
const SENTENCES = [...PAIRS, ...ASKED].sort(([a], [b]) => b.length - a.length);

const and = (items: string[], last = "y") => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`);
const GAPS: Readonly<Record<string, string>> = {
  "don't check a household's savings or whether it lives in the State": "no comprueban los ahorros del hogar ni si vive en el estado",
  "don't test whether a household qualifies at all": "no comprueban si un hogar califica",
};
const NAME = "([A-Z][a-z]+(?: [A-Z][a-z]+)?)";
/** Sentences with a State, a year or an amount in them. */
const TEMPLATES: ReadonlyArray<readonly [RegExp, (...found: string[]) => string]> = [
  [/We don't have the (\d{4}) amounts yet\. I can calculate (\d{4}): just write "\2"\./g, (_, year, last) => `Todavía no tenemos las cantidades de ${year}. Puedo calcular ${last}: escriba solo "${last}".`],
  [/Axiom can calculate the child tax credit only for (\d{4}) so far\./g, (_, year) => `Por ahora, Axiom puede calcular el ${CTC} solo para ${year}.`],
  [/The federal standard deduction for (\d{4}):/g, (_, year) => `La deducción estándar federal de ${year}:`],
  [/^- Single: (?=\$)/g, () => "- Soltero: "],
  [/^- Married filing separately: (?=\$)/g, () => "- Casado que presenta una declaración por separado: "],
  [/^- Head of household: (?=\$)/g, () => "- Cabeza de familia: "],
  [/^- Married filing jointly, or a qualifying surviving spouse: (?=\$)/g, () => "- Casados que presentan una declaración conjunta, o cónyuge sobreviviente que reúne los requisitos: "],
  [
    /Somebody who is 65 or older gets (\$[\d,]+) more, and somebody who is blind gets (\$[\d,]+) more as well\./g,
    (_, age, blind) => `Una persona de 65 años o más recibe ${age} más, y una persona ciega recibe también ${blind} más.`,
  ],
  [
    /For somebody who is married or a surviving spouse, each addition is (\$[\d,]+), and on a joint return both spouses can have them\./g,
    (_, amount) => `Para una persona casada o un cónyuge sobreviviente, cada aumento es de ${amount}, y en una declaración conjunta pueden recibirlos los dos cónyuges.`,
  ],
  [/Your earned income tax credit for (\d{4}) is (\$[\d,.]*\d)\./g, (_, year, amount) => `Su ${EITC} de ${year} es de ${amount}.`],
  [/Your regular tax for (\d{4}), before credits, is (\$[\d,.]*\d)\./g, (_, year, amount) => `Su impuesto regular de ${year}, antes de los créditos, es de ${amount}.`],
  [
    /This assumes ((?:a total income of no more than \$[\d,]+|no income but wages|no other tax credits|, and | and |, )+)\./g,
    (_, list) => `Esto supone ${and(list.split(/, and | and |, (?=no )/).map((item) =>
      item.replace("a total income of no more than", "un ingreso total de no más de").replace("no income but wages", "que no hay más ingresos que el salario").replace("no other tax credits", "que no hay otros créditos tributarios")))}.`,
  ],
  [
    new RegExp(`Axiom can't calculate cash assistance for ${NAME} yet: the standard its rules measure against is missing, so the result would always be \\$0\\.`, "g"),
    (_, name) => `Axiom todavía no puede calcular la asistencia en efectivo de ${state(name)}: falta la cantidad de referencia de sus reglas, así que el resultado siempre sería $0.`,
  ],
  [
    new RegExp(`Axiom can't calculate SNAP for ${NAME} yet: its \\1 rules (${Object.keys(GAPS).join("|")}), so an amount could be wrong\\.`, "g"),
    (_, name, gap) => `Axiom todavía no puede calcular SNAP para ${state(name)}: sus reglas para ese estado ${GAPS[gap]}, así que una cantidad podría ser incorrecta.`,
  ],
  [
    /((?:The person|Person \d+) is \d+(?: and Person \d+ is \d+)*), but wasn't given as 60 or over or disabled, so Axiom didn't calculate SNAP\./g,
    (_, people) => `${people.replace(/The person is (\d+)/, "La persona tiene $1 años").replace(/Person (\d+) is (\d+)/g, "La persona $1 tiene $2 años").replace(/ and La/g, " y la")}, pero no se indicó como persona de 60 años o más o con discapacidad, así que Axiom no calculó SNAP.`,
  ],
];

/** The parts of the line on what a SNAP result took as given (snap-given.ts).
 *  A fact without words of its own there keeps its English name. */
const KINDS: Readonly<Record<string, string>> = {
  earnings: "ingresos del trabajo", "other income": "otros ingresos", "rent or mortgage": "alquiler o hipoteca", savings: "ahorros",
  "child care": "cuidado de niños", "child support paid": "manutención de hijos pagada", "medical costs": "gastos médicos",
};
const KIND = Object.keys(KINDS).join("|");
const GIVEN: ReadonlyArray<readonly [RegExp, string | ((...found: string[]) => string)]> = [
  [/^This takes as given: /, "Esto supone: "],
  [/^(.*?) takes as given: /, (_, results) => (/ and (?=\S+$)/.test(results) ? `${results.replace(/ and (?=\S+$)/, " y ")} suponen: ` : `${results} supone: `)],
  [/New York State outside New York City, Nassau and Suffolk/g, "el estado de Nueva York fuera de la ciudad de Nueva York, Nassau y Suffolk"],
  [/New York City and Nassau or Suffolk County/g, "la ciudad de Nueva York y el condado de Nassau o Suffolk"],
  [/Nassau or Suffolk County/g, "el condado de Nassau o Suffolk"],
  [/New York City/g, "la ciudad de Nueva York"],
  [/you live in New York\b/g, "usted vive en Nueva York"],
  [/you don't live in New York\b/g, "usted no vive en Nueva York"],
  [/you live in /g, "usted vive en "],
  [/you don't live in /g, "usted no vive en "],
  [new RegExp(`(\\$[\\d,.]*\\d) a month in (${KIND})`, "g"), (_, amount, kind) => `${amount} al mes de ${KINDS[kind]}`],
  [/(\$[\d,.]*\d) in savings/g, "$1 en ahorros"],
  [new RegExp(`\\bno ((?:${KIND})(?:(?:, | or )(?:${KIND}))*)`, "g"), (_, list) => {
    const items = [...list.matchAll(new RegExp(KIND, "g"))].map(([kind]) => KINDS[kind].replace(" o ", " ni "));
    return `sin ${and(items, "ni")}`;
  }],
  [/no heating or cooling paid separately/g, "sin calefacción ni aire acondicionado pagados aparte"],
  [/heating or cooling paid separately/g, "calefacción o aire acondicionado pagados aparte"],
  [/everybody is 60 or over or disabled/g, "todos tienen 60 años o más o una discapacidad"],
  [/nobody is 60 or over or disabled/g, "nadie tiene 60 años o más ni una discapacidad"],
  [/everybody is a U\.S\. citizen/g, "todos son ciudadanos de EE. UU."],
  [/nobody is a U\.S\. citizen/g, "nadie es ciudadano de EE. UU."],
  [/everybody has a Social Security number/g, "todos tienen número de Seguro Social"],
  [/nobody has a Social Security number/g, "nadie tiene número de Seguro Social"],
  [/everybody is in college/g, "todos estudian en la universidad"],
  [/nobody is in college/g, "nadie estudia en la universidad"],
  [/is 60 or over or disabled/g, "tiene 60 años o más o una discapacidad"],
  [/isn't a U\.S\. citizen/g, "no es ciudadana de EE. UU."],
  [/has no Social Security number/g, "no tiene número de Seguro Social"],
  [/is in college/g, "estudia en la universidad"],
  [/no immigration status given/g, "sin estatus migratorio indicado"],
  [/five years in that status/g, "cinco años con ese estatus"],
  [/(\d+) months? already used without meeting the work rule/g, (_, n) => `${n} ${n === "1" ? "mes ya usado" : "meses ya usados"} sin cumplir la regla de trabajo`],
  [/the work rules are met/g, "se cumplen las reglas de trabajo"],
  [/nobody gets cash assistance or SSI/g, "nadie recibe asistencia en efectivo ni SSI"],
  [/1 person gets cash assistance or SSI/g, "1 persona recibe asistencia en efectivo o SSI"],
  [/(\d+) people get cash assistance or SSI/g, "$1 personas reciben asistencia en efectivo o SSI"],
  [/(\d+) people: each /g, "$1 personas, cada una "],
  [/the person /g, "la persona "],
  [/1 person\b/g, "1 persona"],
  [/(\d+) people\b/g, "$1 personas"],
  [/: yes\b/g, ": sí"],
];

/** A text with the app's own sentences in Spanish; whatever isn't one of them
 *  stays as it is. */
export function inSpanish(text: string): string {
  return text.split("\n").map((line) => {
    let words = line;
    if (/(^This| )takes as given: /.test(words)) for (const [pattern, spanish] of GIVEN) words = words.replace(pattern, spanish as string);
    for (const [english, spanish] of SENTENCES) words = words.replaceAll(english, spanish);
    for (const [pattern, spanish] of TEMPLATES) words = words.replace(pattern, spanish);
    return words;
  }).join("\n");
}

type Turns = ReadonlyArray<{ role: string; text: string }>;
/** Words of the one language that the other doesn't have. Not among them: what
 *  stands in both ("no", "me", "son") or in a place's name ("los", "la", "el",
 *  "del"). */
const ENGLISH = /\b(the|and|my|our|is|are|am|was|were|how|what|whats|which|who|where|i|im|ive|we|were|you|your|have|has|had|with|would|will|do|does|did|can|get|it|this|that|there|live|lives|earn|earned|kids|yes|thanks|please)\b/;
const SPANISH =
  /\b(que|cual|cuales|quien|como|cuando|donde|cuanto|cuanta|cuantos|cuantas|por|para|sin|mis|nuestr[oa]s?|soy|somos|estoy|estamos|es|esta|tengo|tiene|tenemos|tienen|gano|gana|gane|ganamos|vivo|vive|viven|vivimos|trabajo|trabaja|hij[oa]s?|nin[oa]s?|esposo|esposa|solter[oa]|casad[oa]s?|madre|padre|familia|ano|anos|mes|meses|ingresos?|impuestos?|creditos?|salarios?|sueldo|dinero|dolares|ayuda|cupones|estampillas|alquiler|renta|recibir|recibo|recibimos|puedo|podemos|calificar|califico|quiero|necesito|gracias|hola|si|tambien|pero|y|una|un|en|con|nadie|todos|ninguno)\b/;
/** English words that a Spanish sentence takes over, as in "mi child tax
 *  credit": they count only where nothing speaks for Spanish. */
const TAKEN_OVER =
  /\b(for|of|in|to|people|person|income|food|stamps?|child|children|family|household|tax(es)?|credits?|refund|wages|rent|month|monthly|year|single|married|jointly|benefits?|maximum|amount|cash|assistance|much|eligible|qualify|savings?)\b/;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ");

/** The language of the visitor's last message. One without any of the words
 *  ("$0", "2026", "Utah") goes by the message before it. "both" where a
 *  message has words of each, and where no message has any. */
export function languageOf(turns: Turns): "en" | "es" | "both" {
  for (const { text } of turns.filter((turn) => turn.role === "user").reverse()) {
    const words = plain(text);
    const [english, spanish] = [ENGLISH.test(words), SPANISH.test(words) || /[¿¡ñ]/.test(text)];
    if (english && spanish) return "both";
    if (spanish) return "es";
    if (english || TAKEN_OVER.test(words)) return "en";
  }
  return "both";
}

/** An answer as it goes out. In both languages a paragraph with one of the
 *  app's sentences stands twice, English first. */
export function forVisitor(text: string, turns: Turns): string {
  const language = languageOf(turns);
  if (language === "en") return text;
  if (language === "es") return inSpanish(text);
  return text.split("\n\n").flatMap((paragraph) => {
    const spanish = inSpanish(paragraph);
    return spanish === paragraph ? [paragraph] : [paragraph, spanish];
  }).join("\n\n");
}

/** Whether the app wrote this sentence in a text, in either language. */
export const wroteSentence = (text: string, sentence: string): boolean => text.includes(sentence) || text.includes(inSpanish(sentence));
