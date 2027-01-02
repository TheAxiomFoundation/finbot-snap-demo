/**
 * Shared builder for the describe_program payload. Used by the
 * describe_program tool and by the server-side pre-fetch in /api/chat —
 * the pre-fetch injects this exact payload into the system prompt so the
 * model gets the slot surface without spending an LLM round-trip on it.
 */
import { allowanceDescribeNote, allowanceSlots } from "./added-allowances";
import { annualUpdateNoticesAt, periodStartDate } from "./annual-updates";
import { slotDefaultAt, type CatalogProgram } from "./catalog";
import { CATALOG_OVERLAY, programDisclosures } from "./catalog-overlay";
import { addedFacts } from "./snap-added-facts";
import { defaultPeriodFor, FEDERAL_WAGE, federalWage, GENERAL_WAGE, memberCountSlotNames, synthesizesMembers } from "./request-builder";
import { shownProgram, withheldReplies } from "./withheld-results";

/** Compact one-token slot description:
 *  `name:dtype`, `=default` when non-zero/false, `{1=joint,2=separate}` for
 *  enum codes (labels reduced to their distinctive tails), `(eq 12)` for
 *  equality-gate values, `(+rule)` for computed allowances the rules add
 *  to the slot, trailing `*` for branch-selector flags. */
function describeSlot(s: CatalogProgram["inputs"][string][number], periodStart: string): string {
  let out = `${s.name}:${s.dtype}`;
  if (s.enum) {
    const labels = Object.values(s.enum);
    const prefix = commonPrefix(labels.filter(Boolean));
    const entries = Object.entries(s.enum)
      .map(([value, label]) => `${value}${label ? `=${label.slice(prefix.length) || label}` : ""}`)
      .join(",");
    out += `{${entries}}`;
  }
  const value = slotDefaultAt(s, periodStart);
  if (!(value === false || value === 0 || value === "")) out += `=${value}`;
  if (s.eq_hints?.length) out += `(eq ${s.eq_hints.join("|")})`;
  if (s.added_allowances?.length) out += `(+${s.added_allowances.map((a) => a.rule).join("+")})`;
  if (s.variant_switch) out += "*";
  if (s.aux) out = "~" + out;
  return out;
}

function commonPrefix(strings: string[]): string {
  if (strings.length < 2) return "";
  let prefix = strings[0];
  for (const s of strings.slice(1)) {
    while (!s.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

export function describeProgramPayload(encoded: CatalogProgram, inputsSearch?: string) {
  const program = shownProgram(encoded);
  const INPUT_CAP = 120;
  const filter = inputsSearch?.toLowerCase();
  const inputs: Record<string, { slots: string[]; omitted: number; aux_hidden?: number }> = {};
  const defaultOverrides: Record<string, boolean | number | string> = {};
  const periodStart = periodStartDate(defaultPeriodFor(program));
  const hints: Record<string, string> = {};
  for (const [entity, slots] of Object.entries(program.inputs)) {
    // The app sets the minimum wage. In Colorado, results on quitting a job and on suitable work read the federal one too.
    const set = federalWage(program) === null ? [] : program.slug === "us-co-snap" ? [GENERAL_WAGE] : [FEDERAL_WAGE, GENERAL_WAGE];
    const matching = slots.filter((s) => (!filter || s.name.toLowerCase().includes(filter)) && !set.includes(s.name));
    // Without a search filter, show only slots on the published-output
    // path — the auxiliary majority can't move the headline and would
    // drown the ones that do (and bloat every later model step).
    const relevant = filter ? matching : matching.filter((s) => !s.aux);
    const shown = relevant.slice(0, INPUT_CAP);
    inputs[entity] = {
      slots: shown.map((s) => describeSlot(s, periodStart)),
      omitted: relevant.length - shown.length,
      ...(filter ? {} : { aux_hidden: matching.length - relevant.length }),
    };
    for (const { name } of shown) {
      const hint = CATALOG_OVERLAY[program.slug]?.hints?.[name];
      if (hint) hints[name] = hint;
    }
    for (const s of slots) {
      if (s.default_source === "overlay") defaultOverrides[s.name] = slotDefaultAt(s, periodStart);
    }
  }
  // Facts that the app takes and no rule reads.
  for (const { name, means } of addedFacts(program.slug)) {
    if (filter && !name.includes(filter)) continue;
    inputs[program.primary_entity].slots.push(`${name}:bool`);
    hints[name] = means;
  }
  const shortName = (name: string) => name.split("#").pop()!.replace(/^relation\./, "");
  const memberCountSlots = (program.inputs[program.primary_entity] ?? []).filter(synthesizesMembers).map((slot) => slot.name);
  // With no member entity, members[] sets the count inputs on any entity.
  const noMemberCountSlots = program.member_entity ? [] : memberCountSlotNames(program);
  return {
    slug: program.slug,
    display_name: program.display_name,
    description: program.description,
    default_period: defaultPeriodFor(program),
    primary_entity: program.primary_entity,
    member_entity: program.member_entity,
    relations: program.relations
      .filter((r) => r.used)
      .map((r) => ({ name: shortName(r.name), related_entity: r.related_entity })),
    primary_output: program.primary_output,
    published_outputs: program.certified_outputs,
    acknowledged_incomplete: program.acknowledged_incomplete,
    disclosures: [
      ...programDisclosures(program),
      ...annualUpdateNoticesAt(program, periodStart),
    ],
    ...(withheldReplies(program.slug).length > 0 && { not_available: withheldReplies(program.slug) }),
    total_outputs: program.outputs.length,
    inputs,
    ...(Object.keys(hints).length > 0 && { input_hints: hints }),
    ...(Object.keys(defaultOverrides).length > 0 && {
      default_overrides: defaultOverrides,
      default_overrides_note:
        "Curated defaults for law-variant/administrative inputs (already applied; override only if the user's situation differs).",
    }),
    slot_legend:
      "{1=a,2=b} enum codes (use ONLY listed codes; unlisted values fall through to the default branch) · (eq N) a value some rules require exactly — set it when ordinarily true and disclose · (+name) the rules add the computed allowance name to this slot, so the slot excludes the costs it stands in for (see notes) · trailing * = branch selector that flips which rules apply, set deliberately · leading ~ = auxiliary slot NOT on the published-output path: setting it cannot change the headline, prefer the non-~ sibling",
    notes: [
      "Facts you don't provide take the default shown after = (false/0 when none is shown) — state the defaults you rely on.",
      "aux_hidden counts auxiliary slots not on the published-output path (they can't change the headline); pass inputs_search to see them.",
      program.member_entity
        ? `Members: pass members[] (facts use ${program.member_entity}-scope slots)${memberCountSlots.length ? `, or a count fact (${memberCountSlots.join(", ")}) to synthesize identical members` : ""}.`
        : noMemberCountSlots.length
          ? `This program has no member entity; only top-level facts apply. State the household size in ${noMemberCountSlots.join(", ")} (members[] without facts sets it too).`
          : "This program has no member entity; only top-level facts apply and members[] is refused.",
      "Any of the total_outputs encoded outputs can be read with lookup_value or compute extra_outputs.",
      ...allowanceSlots(program).map((slot) => allowanceDescribeNote(program, slot, periodStart)),
    ],
  };
}
