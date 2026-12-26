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

/** The two-letter code (lower case) for a State as somebody writes it: its
 *  code, its name, or a place with the name in it ("Fresno, California").
 *  Null for anything else. */
export function stateCode(written: string): string | null {
  const text = written.trim().toLowerCase().replace(/\./g, "");
  if (Object.hasOwn(STATE_NAMES, text)) return text;
  // The longest name first: West Virginia contains Virginia.
  const found = Object.entries(STATE_NAMES)
    .flatMap(([code, names]) => names.map((name) => ({ code, name })))
    .sort((a, b) => b.name.length - a.name.length)
    .find(({ name }) => new RegExp(`\\b${name}\\b`).test(text));
  return found?.code ?? null;
}
