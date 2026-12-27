import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STATUTORY_AMENDMENTS } from "./amendments";
import { allCorpusPaths, getCatalog } from "./catalog";
import { corpusPathToUrl, legalIdToUrl } from "./legal-links";

const corpusPathOf = (url: string) => url.slice(corpusPathToUrl("").length);

// Corpus documents as the live API served them on 2026-10-26, trimmed.
const REGULATION_273_4 = {
  heading: "Citizenship and alien status",
  body:
    "(a) Household members meeting citizenship or alien status requirements. No person is eligible to participate in the Program unless that person is:\n\n" +
    "(1) A U.S. citizen 1 ;\n\n(6) An individual who is both a qualified alien as defined in paragraph (a)(6)(i) of this section and an eligible alien ...\n\n" +
    "(B) An alien admitted as a refugee under section 207 of the INA;\n\n(C) An alien granted asylum under section 208 of the INA;",
  source_url: "https://www.ecfr.gov/current/title-7/chapter-II/subchapter-C/part-273#p-273.2",
};
const STATUTE_2015_F = {
  heading: "Aliens",
  body:
    "No individual who is a member of a household otherwise eligible to participate in the supplemental nutrition assistance program under this section shall be eligible ... unless he or she is—\n\n" +
    "(1) a resident of the United States; and\n\n(2) either— (A) a citizen or national of the United States; (B) an alien lawfully admitted for permanent residence as an immigrant ...; (C) an alien who has been granted the status of Cuban and Haitian entrant ...; or (D) an individual who lawfully resides in the United States in accordance with a Compact of Free Association ...",
  source_url: "https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title7-section2015&num=0&edition=prelim",
};

/** Serve `docs` (citation path → document) as the corpus API; record each
 *  requested path. */
function stubCorpus(docs: Record<string, object>): string[] {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = decodeURI(String(url).split("/documents/")[1]);
      requested.push(path);
      const doc = docs[path];
      return doc ? new Response(JSON.stringify({ data: doc }), { status: 200 }) : new Response("{}", { status: 404 });
    })
  );
  return requested;
}

// Each test gets a fresh module, so fetchCitation's cache never leaks across.
beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});
const load = () => import("./citations");
const EARLIER =
  "For periods that end before 2025-07-04, the law then in force was 7 CFR 273.4 as it stood before P.L. 119-21, §10108; this result does not establish which version of the text it returns.";

describe("the address of a citation", () => {
  it("is the catalog's own, or one above it, however the id is spelled, and no other is fetched", async () => {
    const requested = stubCorpus({ "us/statute/7/2015": STATUTE_2015_F, "us/statute/7/2015/f": STATUTE_2015_F, "us/regulation/7/273/4": REGULATION_273_4 });
    const { fetchCitation } = await load();
    for (const [id, path] of [
      ["us:statutes/7/2015/f?rent=2846", "us/statute/7/2015/f"], ["us:statute/7/2015/f", "us/statute/7/2015/f"], ["us:statutes/7/2015/F/", "us/statute/7/2015/f"],
      ["us/statute/7/2015/f", "us/statute/7/2015/f"], ["us:statutes/7/2015", "us/statute/7/2015"], ["us:statute/7/2015", "us/statute/7/2015"],
      ["us:regulations/7/273/4", "us/regulation/7/273/4"], ["us:regulations/7/273/./4", "us/regulation/7/273/4"],
      ["us:regulations/7/273/5/../4", "us/regulation/7/273/4"], ["us:regulations//7/273/4", "us/regulation/7/273/4"],
      ["us:regulations/../../../documents/us/regulation/7/273/4", "us/regulation/7/273/4"], ["us:regulation/7/273/4#snap_member_eligible", "us/regulation/7/273/4"],
    ]) {
      requested.length = 0;
      expect(await fetchCitation(id), id).toMatchObject({ resolved: true, citation_path: path, url: corpusPathToUrl(path), body_excerpt: expect.any(String) });
      expect(requested, id).toEqual([path]);
    }
    requested.length = 0;
    for (const id of ["us:statutes/7/2015/f/rent/2846", "us:statutes/7/2015/f&rent=2846", "us:statutes/99/1", "us:statutes/7/2015/../rent/2846", "us:regulations/../../../../us/regulation/7/273/4", "rent $2846", "", "constructor", "us:statutes/7/2015/\ud800"]) {
      expect(await fetchCitation(id), id).toMatchObject({ resolved: false, resolution: "not_fetched", body_excerpt: null });
    }
    expect(requested).toEqual([]);
    const above = (path: string) => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
    const byStructure = (id: string) => corpusPathOf(legalIdToUrl(id));
    const evidence = STATUTORY_AMENDMENTS.flatMap((amendment) => amendment.evidence.map((source) => source.citation_path));
    const catalog = new Set([...Object.entries(allCorpusPaths()).flatMap(([id, declared]) => [...above(declared), ...above(byStructure(id))]), ...evidence.flatMap(above)]);
    await fc.assert(fc.asyncProperty(fc.constantFrom("us:statutes/", "us:regulations/7/", ""), fc.string(), async (start, text) => {
      requested.length = 0;
      await fetchCitation(start + text);
      expect(requested.filter((path) => !catalog.has(path))).toEqual([]);
    }), { numRuns: 300, seed: 98 });
  });

  it("is fetched for every document that an amendment rests on", async () => {
    const { fetchCitation } = await load();
    const paths = [...new Set(STATUTORY_AMENDMENTS.flatMap((amendment) => amendment.evidence.map((source) => source.citation_path)))];
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const requested = stubCorpus({ [path]: STATUTE_2015_F });
      const id = path.replace("/", ":");
      expect(await fetchCitation(id), id).toMatchObject({ resolved: true, citation_path: path });
      expect(requested, id).toEqual([path]);
    }
  });

  it("comes from the id as it was written, with its query, and each spelling has its own place in the cache", async () => {
    // The catalog gives this id another document than its own path does.
    const [id, session] = ["us-ga:statutes/48/48-7-20", "us-ga/statute/session-laws/2026/hb463/document-1"];
    expect(allCorpusPaths()[id]).toBe(session);
    const requested = stubCorpus({ "us-ga/statute/48/48-7-20": { heading: "The Code section", body: "Its text" }, [session]: { heading: "The session law", body: "..." } });
    const { fetchCitation } = await load();
    expect(await fetchCitation(id)).toMatchObject({ heading: "The session law", body_excerpt: null, resolution: "rulespec_declared" });
    expect(await fetchCitation(`${id}?text`)).toMatchObject({ heading: "The Code section", body_excerpt: "Its text", citation_path: "us-ga/statute/48/48-7-20" });
    expect(await fetchCitation(id)).toMatchObject({ heading: "The session law" });
    expect(requested).toEqual([session, "us-ga/statute/48/48-7-20"]);
  });

  it("says that there is no text only when our site says so, and otherwise that it can't be had now", async () => {
    const answers: Record<string, () => Response> = {
      none: () => new Response("{}", { status: 404 }), down: () => new Response("", { status: 503 }), busy: () => new Response("", { status: 429 }),
      broken: () => new Response("<html>"), away: () => { throw new TypeError("fetch failed"); }, found: () => Response.json({ data: { heading: "Found", body: "Text" } }),
    };
    // 7 CFR 273.9 is asked for at its path in the catalog first, then at its own.
    for (const [first, second, resolution] of [
      ["none", "none", "not_found"], ["down", "down", "unavailable"], ["busy", "busy", "unavailable"], ["broken", "broken", "unavailable"], ["away", "away", "unavailable"],
      ["down", "none", "unavailable"], ["none", "away", "unavailable"], ["down", "found", "structural_fallback"], ["found", "down", "rulespec_declared"],
    ]) {
      vi.resetModules();
      const turns = [first, second];
      vi.stubGlobal("fetch", vi.fn(async () => answers[turns.shift()!]()));
      const { fetchCitation } = await load();
      const found = resolution !== "not_found" && resolution !== "unavailable";
      expect(await fetchCitation("us:regulations/7-cfr/273/9"), `${first}, ${second}`).toMatchObject({ resolution, resolved: found, body_excerpt: found ? "Text" : null });
    }
  });

  it("is the same as before for every id in the catalog and those above them", async () => {
    // Before, an id went to its declared path, then to its own, whatever they were.
    // 7 USC 2015(f) goes first: 7 CFR 273.4 fetches it too, as the law that amended it, and it stays in the cache.
    const ids = [...new Set(["us:statutes/7/2015/f", ...Object.keys(allCorpusPaths()).flatMap((id) => id.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/")))])];
    expect(ids.length).toBeGreaterThan(6_000);
    const requested = stubCorpus({});
    const { fetchCitation } = await load();
    const wrong: string[] = [];
    for (const id of ids) {
      requested.length = 0;
      await fetchCitation(id);
      const declared = allCorpusPaths()[id];
      if (JSON.stringify(requested) !== JSON.stringify([...(declared ? [declared] : []), corpusPathOf(legalIdToUrl(id))])) wrong.push(id);
    }
    expect(wrong).toEqual([]);
  });

  it("is fetched for every id in the catalog", async () => {
    const requested = stubCorpus({});
    const { fetchCitation } = await load();
    const fetched = await Promise.all(Object.keys(allCorpusPaths()).map((id) => fetchCitation(id)));
    expect(fetched.filter(({ resolution }) => resolution !== "not_found")).toEqual([]);
    const seen = new Set(requested);
    expect(Object.values(allCorpusPaths()).filter((path) => !seen.has(path))).toEqual([]);
  });

  it("has a path in the catalog for every id that a result can cite", () => {
    const known = allCorpusPaths();
    const cited = getCatalog().programs.flatMap((program) => program.outputs.flatMap((output) => (output.id ? [output.id.split("#")[0]] : [])));
    expect(cited.filter((id) => !known[id])).toEqual([]);
  });
});

describe("fetchCitation on an amended module", () => {
  it("returns the CFR text with the amended statute it applies, at the declared corpus paths", async () => {
    const requested = stubCorpus({ "us/regulation/7/273/4": REGULATION_273_4, "us/statute/7/2015/f": STATUTE_2015_F });
    const { fetchCitation } = await load();
    const c = await fetchCitation("us:regulations/7-cfr/273/4#snap_member_citizenship_or_alien_status_eligible");

    expect(requested).toEqual(["us/regulation/7/273/4", "us/statute/7/2015/f"]);
    expect(c).toMatchObject({
      legal_id: "us:regulations/7-cfr/273/4",
      citation_path: "us/regulation/7/273/4",
      resolution: "rulespec_declared",
      resolved: true,
      url: "https://app.axiom-foundation.org/us/regulation/7/273/4",
      source_url: "https://www.ecfr.gov/current/title-7/section-273.4",
    });
    const amended = c.amended_by!;
    expect(amended).toMatchObject({
      legal_id: "us:statutes/7/2015/f",
      citation: "7 U.S.C. 2015(f)",
      enacted_by: "P.L. 119-21, §10108",
      effective: "2025-07-04",
      applies_from: "2025-08-01",
      heading: "Aliens",
      resolved: true,
      url: "https://app.axiom-foundation.org/us/statute/7/2015/f",
      source_url: STATUTE_2015_F.source_url,
    });
    expect(amended.body_excerpt).toContain("(D) an individual who lawfully resides in the United States in accordance with a Compact of Free Association");
    expect(amended.note).toContain(
      "The 7 CFR 273.4 text in the corpus still contains the passage that P.L. 119-21, §10108, amending 7 U.S.C. 2015(f) effective 2025-07-04, superseded: it lists refugees (7 CFR 273.4(a)(6)(ii)(B)) among the aliens eligible for SNAP"
    );
    expect(amended.note).toContain(EARLIER);
    expect(amended.note).not.toMatch(/has not been updated|text states the law/);
    expect(amended.note).not.toContain("Periods that start before 2025-08-01");
    expect(amended.note).toContain("refugees");
    expect(amended.note).toContain("for periods from 2025-08-01");
    expect(amended.evidence.map((e) => e.url)).toContain(
      "https://app.axiom-foundation.org/us/guidance/usda/fns/snap-obbb-alien-eligibility-implementation-memo/page-3"
    );
  });

  // A revised regulation, an empty or placeholder body, or no document at
  // all gets no superseded-passage sentence. No body is ever offered as the
  // earlier version: the corpus text is undated.
  const revised = { ...REGULATION_273_4, body: REGULATION_273_4.body.replace("(B) An alien admitted as a refugee under section 207 of the INA;", "") };
  it.each([
    ["a revised regulation", revised],
    ["an empty body", { ...REGULATION_273_4, body: "" }],
    ["a placeholder body", { ...REGULATION_273_4, body: ". . ." }],
    ["no document", undefined],
  ])("says nothing about the superseded passage for %s", async (_, doc) => {
    stubCorpus({ ...(doc && { "us/regulation/7/273/4": doc }), "us/statute/7/2015/f": STATUTE_2015_F });
    const { fetchCitation } = await load();
    const note = (await fetchCitation("us:regulations/7-cfr/273/4")).amended_by!.note;
    expect(note).toBe(
      "Axiom's encoded 7 CFR 273.4 rules apply 7 U.S.C. 2015(f) as amended by P.L. 119-21, §10108 (effective 2025-07-04) for periods from 2025-08-01. " +
        EARLIER
    );
  });

  it("finds the superseded passage whatever its whitespace", async () => {
    const rewrapped = { ...REGULATION_273_4, body: REGULATION_273_4.body.replace("admitted as a refugee", "admitted as a\n  refugee") };
    stubCorpus({ "us/regulation/7/273/4": rewrapped, "us/statute/7/2015/f": STATUTE_2015_F });
    const { fetchCitation } = await load();
    const note = (await fetchCitation("us:regulations/7-cfr/273/4")).amended_by!.note;
    expect(note).toContain("still contains the passage");
    expect(note).toContain(EARLIER);
  });

  it("still names the amendment when the corpus is unreachable, without claiming anything about the text", async () => {
    stubCorpus({});
    const { fetchCitation } = await load();
    const c = await fetchCitation("us:regulations/7-cfr/273/4");
    expect(c).toMatchObject({ resolved: false, resolution: "not_found", body_excerpt: null, citation_path: "us/regulation/7/273/4" });
    expect(c.amended_by).toMatchObject({ legal_id: "us:statutes/7/2015/f", resolved: false, body_excerpt: null });
    expect(c.amended_by!.note).not.toContain("still contains the passage");
    expect(c.amended_by!.note).toContain(EARLIER);
  });

  it("adds nothing to a module no amendment is registered for", async () => {
    const requested = stubCorpus({ "us/statute/7/2015/f": STATUTE_2015_F });
    const { fetchCitation } = await load();
    const c = await fetchCitation("us:statutes/7/2015/f");
    expect(c.amended_by).toBeUndefined();
    expect(requested).toEqual(["us/statute/7/2015/f"]);
  });
});

describe("checkedSourceUrl", () => {
  const section = fc.record({
    title: fc.integer({ min: 1, max: 50 }),
    part: fc.integer({ min: 1, max: 999 }),
    sec: fc.integer({ min: 1, max: 99 }),
  });

  it("keeps an eCFR anchor that names the cited section", async () => {
    const { checkedSourceUrl } = await load();
    fc.assert(fc.property(section, fc.constantFrom("", "(a)", "(a)(6)"), ({ title, part, sec }, para) => {
      const url = `https://www.ecfr.gov/current/title-${title}/part-${part}#p-${part}.${sec}${para}`;
      expect(checkedSourceUrl(`us/regulation/${title}/${part}/${sec}`, url)).toBe(url);
    }), { seed: 1 });
  });

  it("replaces an anchor that names another section with the cited section's page", async () => {
    const { checkedSourceUrl } = await load();
    fc.assert(fc.property(section, fc.integer({ min: 1, max: 99 }), ({ title, part, sec }, other) => {
      fc.pre(other !== sec);
      const url = `https://www.ecfr.gov/current/title-${title}/part-${part}#p-${part}.${other}`;
      expect(checkedSourceUrl(`us/regulation/${title}/${part}/${sec}`, url)).toBe(
        `https://www.ecfr.gov/current/title-${title}/section-${part}.${sec}`
      );
    }), { seed: 2 });
    expect(checkedSourceUrl("us/regulation/7/273/4", REGULATION_273_4.source_url)).toBe(
      "https://www.ecfr.gov/current/title-7/section-273.4"
    );
    // 273.2 is not 273.20, and 273.20 is not 273.2.
    expect(checkedSourceUrl("us/regulation/7/273/20", "https://www.ecfr.gov/current/title-7/part-273#p-273.2")).toBe(
      "https://www.ecfr.gov/current/title-7/section-273.20"
    );
    expect(checkedSourceUrl("us/regulation/7/273/2", "https://www.ecfr.gov/current/title-7/part-273#p-273.20")).toBe(
      "https://www.ecfr.gov/current/title-7/section-273.2"
    );
  });

  it("leaves other links and other documents alone", async () => {
    const { checkedSourceUrl } = await load();
    expect(checkedSourceUrl("us/regulation/7/273/4", null)).toBeNull();
    expect(checkedSourceUrl("us/statute/7/2015/f", STATUTE_2015_F.source_url)).toBe(STATUTE_2015_F.source_url);
    expect(checkedSourceUrl("us/statute/7/2015", "https://www.ecfr.gov/current/title-7/part-273#p-273.2")).toBe(
      "https://www.ecfr.gov/current/title-7/part-273#p-273.2"
    );
    expect(checkedSourceUrl("us/regulation/7/273/4", "https://www.ecfr.gov/current/title-7/part-273")).toBe(
      "https://www.ecfr.gov/current/title-7/part-273"
    );
  });
});

describe("citationUrl", () => {
  it("links every catalog output's declared corpus document", async () => {
    const { citationUrl } = await load();
    const corpusPaths = allCorpusPaths();
    const ids = [...new Set(getCatalog().programs.flatMap((p) => p.outputs.flatMap((o) => (o.id ? [o.id] : []))))];
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const declared = corpusPaths[id.split("#")[0]];
      if (declared) expect(citationUrl(id)).toBe(corpusPathToUrl(declared));
    }
    expect(citationUrl("us:regulations/7-cfr/273/4#snap_member_citizenship_or_alien_status_eligible")).toBe(
      "https://app.axiom-foundation.org/us/regulation/7/273/4"
    );
  });

  it("falls back to the structural link for an undeclared legal id", async () => {
    const { citationUrl } = await load();
    expect(citationUrl("us:statutes/99/1/a")).toBe("https://app.axiom-foundation.org/us/statute/99/1/a");
  });
});
