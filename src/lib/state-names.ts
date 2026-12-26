/** USPS code → names a user might write. Pure geography, not program data. */
export const STATE_NAMES: Record<string, string[]> = {
  al: ["alabama"], ak: ["alaska"], az: ["arizona"], ar: ["arkansas"],
  ca: ["california"], co: ["colorado"], ct: ["connecticut"], de: ["delaware"],
  fl: ["florida"], ga: ["georgia"], hi: ["hawaii"], id: ["idaho"],
  il: ["illinois"], in: ["indiana"], ia: ["iowa"], ks: ["kansas"],
  ky: ["kentucky"], la: ["louisiana"], me: ["maine"], md: ["maryland"],
  ma: ["massachusetts"], mi: ["michigan"], mn: ["minnesota"], ms: ["mississippi"],
  mo: ["missouri"], mt: ["montana"], ne: ["nebraska"], nv: ["nevada"],
  nh: ["new hampshire"], nj: ["new jersey"], nm: ["new mexico"],
  ny: ["new york", "nyc"], nc: ["north carolina"], nd: ["north dakota"],
  oh: ["ohio"], ok: ["oklahoma"], or: ["oregon"], pa: ["pennsylvania"],
  ri: ["rhode island"], sc: ["south carolina"], sd: ["south dakota"],
  tn: ["tennessee"], tx: ["texas"], ut: ["utah"], vt: ["vermont"],
  va: ["virginia"], wa: ["washington"], wv: ["west virginia"],
  wi: ["wisconsin"], wy: ["wyoming"], dc: ["district of columbia", "washington dc"],
};

/** Codes that are words in capitals too ("OK", "HI"): read after "in", "to" or
 *  "from" only. */
const WORD_CODES = new Set(["in", "or", "me", "ok", "hi", "oh"]);
/** Codes that also stand for something else ("no ID", "VA disability", "an MA"):
 *  read after "in", "to", "from", a comma or a bracket only. */
const DOUBLE_CODES = new Set(["id", "va", "ma", "pa", "la", "md", "ms", "al", "de"]);

const NAMES_LONGEST_FIRST = Object.entries(STATE_NAMES)
  .flatMap(([code, names]) => names.map((name) => ({ code, length: name.length, pattern: new RegExp(`\\b${name.replace(/ /g, "[\\s,]+")}\\b`, "gi") })))
  .sort((a, b) => b.length - a.length);

const CODE_PATTERNS = Object.keys(STATE_NAMES).map((code) => {
  const upper = code.toUpperCase();
  const lower = `[${upper[0]}${code[0]}]${code[1]}`; // "ga" or "Ga"
  const place = "\\b(?:[Ii][Nn]|[Tt][Oo]|[Ff][Rr][Oo][Mm])\\s+";
  const source = WORD_CODES.has(code)
    ? `${place}${upper}(?![\\w-])`
    : DOUBLE_CODES.has(code)
      ? `(?:${place}|[,(]\\s*)${upper}(?![\\w-])|,\\s*${lower}(?=\\s*(?:[.,;:!?)]|\\d{5}|$))`
      : `(?<![\\w-])${upper}(?![\\w-])|(?:${place}|,\\s*)${lower}(?![\\w-])`;
  return { code, pattern: new RegExp(source, "g") };
});

/** The States a text names, as two-letter codes in the order named: by full
 *  name ("New York City" is New York), by postal code in capitals, or by the
 *  code in small letters after a comma, "in", "to" or "from". A closed list on
 *  purpose: a city alone names no State. */
export function statesNamed(text: string): string[] {
  let rest = text.replace(/\b([A-Za-z])\.\s?([A-Za-z])\b\.?/g, "$1$2");
  const alone = rest.trim().replace(/[.!?]+$/, "").toLowerCase();
  if (Object.hasOwn(STATE_NAMES, alone) && !WORD_CODES.has(alone)) return [alone];
  const found: Array<{ code: string; at: number }> = [];
  // The longest name first, blanked once read: West Virginia names no Virginia.
  for (const { code, pattern } of NAMES_LONGEST_FIRST) {
    rest = rest.replace(pattern, (name, at: number) => {
      found.push({ code, at });
      return ";".repeat(name.length);
    });
  }
  for (const { code, pattern } of CODE_PATTERNS) for (const match of rest.matchAll(pattern)) found.push({ code, at: match.index });
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.code))];
}

/** The one State a text names, or null when it names none or several. */
export function stateCode(text: string): string | null {
  const named = statesNamed(text);
  return named.length === 1 ? named[0] : null;
}

/** The State somebody says they live in, by one of two forms: "I live in ..."
 *  or "moved ... to ...". Null otherwise. */
export function residenceIn(text: string): string | null {
  const forms = [...text.matchAll(/\b(?:(?:i|we)\s+(?:(?:now|currently|both|all)\s+)?live\s+(?:now\s+)?in|moved\b[^.!?\n]*?\bto)\s([^.!?\n]*)/gi)];
  return forms.map((form) => statesNamed(` in ${form[1]}`)[0]).filter(Boolean).at(-1) ?? null;
}

/** The States a message is about: the one its writer lives in, if it says so
 *  ("I live in New York, my sister in Georgia"), else all it names. */
export function statesMeant(text: string): string[] {
  const home = residenceIn(text);
  return home ? [home] : statesNamed(text);
}
