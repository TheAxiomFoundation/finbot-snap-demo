/**
 * Shared builder for the describe_program payload. Used by the
 * describe_program tool and by the server-side pre-fetch in /api/chat —
 * the pre-fetch injects this exact payload into the system prompt so the
 * model gets the slot surface without spending an LLM round-trip on it.
 */
import { allowanceDescribeNote, allowanceSlots } from "./added-allowances";
import { annualUpdateNoticesAt, periodStartDate } from "./annual-updates";
import { slotDefaultAt, type CatalogProgram } from "./catalog";
import { programDisclosures } from "./catalog-overlay";
import { defaultPeriodFor, memberCountSlotNames, synthesizesMembers } from "./request-builder";
import { requiredSnapFacts, RESIDENCE_SLOT } from "./snap-household";

/** Compact one-token slot description:
 *  `name:dtype`, `=default` when non-zero/false, `{1=joint,2=separate}` for
 *  enum codes (labels reduced to their distinctive tails), `(eq 12)` for
 *  equality-gate values, `(+rule)` for computed allowances the rules add
 *  to the slot, trailing `*` for branch-selector flags, `(required)` in place
 *  of a default for a fact the user must give. */
function describeSlot(s: CatalogProgram["inputs"][string][number], periodStart: string, required: boolean): string {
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
  if (required) out += "(required)";
  else if (!(value === false || value === 0 || value === "")) out += `=${value}`;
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

export function describeProgramPayload(program: CatalogProgram, inputsSearch?: string) {
  const INPUT_CAP = 120;
  const filter = inputsSearch?.toLowerCase();
  const inputs: Record<string, { slots: string[]; omitted: number; aux_hidden?: number }> = {};
  const defaultOverrides: Record<string, boolean | number | string> = {};
  const periodStart = periodStartDate(defaultPeriodFor(program));
  const required = requiredSnapFacts(program);
  // The residence input is the tools' to set, from the State the user names.
  const isRequired = (name: string) => required.some((f) => f.name === name) || (required.length > 0 && name === RESIDENCE_SLOT);
  for (const [entity, slots] of Object.entries(program.inputs)) {
    const matching = slots.filter((s) => !filter || s.name.toLowerCase().includes(filter));
    // Without a search filter, show only slots on the published-output
    // path — the auxiliary majority can't move the headline and would
    // drown the ones that do (and bloat every later model step).
    const relevant = filter ? matching : matching.filter((s) => !s.aux);
    const offered = relevant.filter((s) => required.length === 0 || s.name !== RESIDENCE_SLOT);
    const shown = offered.slice(0, INPUT_CAP);
    inputs[entity] = {
      slots: shown.map((s) => describeSlot(s, periodStart, isRequired(s.name))),
      omitted: offered.length - shown.length,
      ...(filter ? {} : { aux_hidden: matching.length - relevant.length }),
    };
    for (const s of slots) {
      if (s.default_source === "overlay" && !isRequired(s.name)) defaultOverrides[s.name] = slotDefaultAt(s, periodStart);
    }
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
    total_outputs: program.outputs.length,
    inputs,
    ...(required.length > 0 && {
      required_facts: required.map((f) => `${f.name}: ${f.takes}`),
      required_facts_note:
        "The user must say these; they have no default. Until all are said and in the request, compute and lookup_value return the questions to put instead of a result (a table value by household size needs the State only). Never fill one in yourself.",
    }),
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
