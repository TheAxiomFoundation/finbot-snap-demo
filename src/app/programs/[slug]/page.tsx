import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { annualUpdateNoticesAt, periodStartDate } from "@/lib/annual-updates";
import { getCatalog, getProgram } from "@/lib/catalog";
import { programDisclosures } from "@/lib/catalog-overlay";
import { citationUrl } from "@/lib/citations";
import { programCoverageStatus } from "@/lib/coverage";
import { isPaused, pausedNotice } from "@/lib/paused-programs";
import { PIN_ENGINE_REF, PIN_ENGINE_REPO, PIN_RELEASE_DATE } from "@/lib/pin-stamp";
import { defaultPeriodFor } from "@/lib/request-builder";
import { neverGiven, partialStops, publishedResults } from "@/lib/stopped-results";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return getCatalog().programs.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const program = getProgram(slug);
  return {
    title: program ? `${program.display_name} — Axiom rules engine` : "Program not found",
    description: program?.description,
  };
}

export default async function ProgramPage({ params }: PageProps) {
  const { slug } = await params;
  const program = getProgram(slug);
  if (!program) notFound();
  const catalog = getCatalog();
  const paused = isPaused(program.slug);

  const publishedSet = new Set(program.certified_outputs);
  const incompleteSet = new Set(program.acknowledged_incomplete);
  const given = new Set(publishedResults(program).published_outputs);
  const publishedOutputs = program.outputs.filter((o) => publishedSet.has(o.name));
  const never = neverGiven(program.slug);
  const otherOutputCount = program.outputs.filter((o) => !publishedSet.has(o.name) && !never.has(o.name)).length;

  return (
    <main style={{ maxWidth: 980, margin: "0 auto", padding: "40px 20px 80px" }}>
      <div style={{ marginBottom: 8 }}>
        <Link href="/programs" className="mono" style={{ fontSize: 13, textDecoration: "underline", textUnderlineOffset: 3 }}>
          ← all programs
        </Link>
      </div>
      <h1 style={{ fontSize: 28, fontWeight: 700 }}>{program.display_name}</h1>
      <p style={{ color: "#374151", margin: "6px 0 4px" }}>{program.description}</p>
      <p className="tool-coverage-status">{paused ? "Paused" : programCoverageStatus(program)}</p>
      {(paused
        ? [pausedNotice(program.slug)]
        : [
            ...partialStops(program.slug).map((stop) => stop.sentence),
            ...programDisclosures(program),
            ...annualUpdateNoticesAt(program, periodStartDate(defaultPeriodFor(program))),
          ]
      ).map((note) => <p key={note} className="tool-coverage-status">{note}</p>)}
      <p className="mono" style={{ fontSize: 12, color: "#6b7280", marginBottom: 20 }}>
        {program.slug} · period {program.evaluation_period} · {program.counts.derived} rules ·{" "}
        {program.counts.parameters} parameters ·{" "}
        <a
          className="cite"
          href={`https://github.com/${catalog.repo}/blob/${catalog.corpus_sha}/${program.spec_path}`}
          target="_blank"
          rel="noreferrer"
        >
          spec @ {catalog.corpus_sha.slice(0, 12)}
        </a>{" "}
        · as of {PIN_RELEASE_DATE} · axiom-rules-engine{" "}
        <a
          className="cite"
          href={`https://github.com/${PIN_ENGINE_REPO}/commit/${PIN_ENGINE_REF}`}
          target="_blank"
          rel="noreferrer"
        >
          {PIN_ENGINE_REF.slice(0, 8)}
        </a>
      </p>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Entities</h2>
        <div className="mono" style={{ fontSize: 13 }}>
          primary: <strong>{program.primary_entity}</strong>
          {program.member_entity && (
            <>
              {" · "}members: <strong>{program.member_entity}</strong>
            </>
          )}
          {program.relations.filter((r) => r.used).length > 0 && (
            <>
              {" · "}relations:{" "}
              {program.relations
                .filter((r) => r.used)
                .map((r) => r.name.split("#").pop()!.replace(/^relation\./, "") + (r.related_entity ? `→${r.related_entity}` : ""))
                .join(", ")}
            </>
          )}
        </div>
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>
          Published outputs
          {otherOutputCount > 0 && !paused && (
            <span style={{ fontSize: 12, fontWeight: 400, color: "#6b7280" }}>
              {" "}
              (+{otherOutputCount} more encoded rules readable via lookup_value)
            </span>
          )}
        </h2>
        <div style={{ display: "grid", gap: 8 }}>
          {publishedOutputs.map((output) => (
            <div key={output.name} className="card" style={{ padding: 12 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                <span className="mono" style={{ fontWeight: 600, fontSize: 13 }}>{output.name}</span>
                <span className="badge badge-source" style={{ fontSize: 10 }}>{output.entity}</span>
                <span className="mono" style={{ fontSize: 11, color: "#6b7280" }}>
                  {output.semantics}
                  {output.unit ? ` · ${output.unit}` : ""}
                  {output.period ? ` · ${output.period}` : ""}
                </span>
                {output.name === program.primary_output && given.has(output.name) && (
                  <span className="badge badge-exact" style={{ fontSize: 10 }}>primary</span>
                )}
                {!given.has(output.name) && (
                  <span className="badge badge-range" style={{ fontSize: 10 }}>not calculated yet</span>
                )}
                {incompleteSet.has(output.name) && (
                  <span
                    className="badge"
                    style={{ fontSize: 10, background: "#fef3c7", color: "#92400e", border: "1px solid #fcd34d" }}
                  >
                    acknowledged incomplete
                  </span>
                )}
              </div>
              {output.id && (
                <div style={{ marginTop: 4 }}>
                  <a className="cite" style={{ fontSize: 11 }} href={citationUrl(output.id)} target="_blank" rel="noreferrer">
                    {output.id}
                  </a>
                </div>
              )}
              {output.source && (
                <div style={{ fontSize: 11, color: "#374151", marginTop: 2 }}>{output.source}</div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Input slots</h2>
        {Object.entries(program.inputs).map(([entity, slots]) => (
          <details key={entity} style={{ marginBottom: 10 }} open={slots.length <= 40}>
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 14 }}>
              {entity} ({slots.length})
            </summary>
            <div
              className="mono"
              style={{
                fontSize: 11,
                lineHeight: 1.8,
                marginTop: 6,
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
                gap: "0 16px",
              }}
            >
              {slots.map((slot) => (
                <div key={slot.name}>
                  {slot.name}
                  <span style={{ color: "#6b7280" }}>
                    : {slot.dtype} = {JSON.stringify(slot.default)}
                    {slot.default_source
                      ? ` (${slot.default_source}${
                          slot.default_by_period
                            ? `; ${JSON.stringify(slot.default_by_period.otherwise)} from ${slot.default_by_period.before}`
                            : ""
                        })`
                      : ""}
                    {slot.enum
                      ? ` {${Object.entries(slot.enum)
                          .map(([v, label]) => `${v}${label ? `=${label}` : ""}`)
                          .join(", ")}}`
                      : ""}
                    {slot.eq_hints?.length ? ` (eq ${slot.eq_hints.join("|")})` : ""}
                  </span>
                  {slot.variant_switch && (
                    <span title="Branch selector — flips which rules apply." style={{ color: "#92400e" }}> *</span>
                  )}
                </div>
              ))}
            </div>
          </details>
        ))}
      </section>
    </main>
  );
}
