/** The two columns of the side-by-side comparison. */
import { MarkdownText } from "./MarkdownText";
import { RunningPill } from "./RunningPill";

/** What /api/raw answered. */
export interface RawReply {
  text: string;
  /** The text is Axiom's own, for a program it can't calculate yet, and not
   *  the plain model's. */
  byAxiom: boolean;
}

export const rawReply = (json: { text?: string; error?: string; by?: string }): RawReply => ({
  text: json.text ?? `error: ${json.error ?? "no text"}`,
  byAxiom: json.by === "axiom",
});

/** The plain-model column has no rules engine behind it; say so on every turn. */
const RAW_COLUMN_CAPTION = "Same model, no rules engine. Shown for comparison; don't rely on its figures.";

/** The left column. Its heading names whoever wrote the text. */
export function RawColumn({ reply }: { reply: RawReply | null }) {
  if (reply?.byAxiom) {
    return (
      <Column title="Axiom" caption="The plain model wasn't asked." tone="neutral">
        <RawBubble text={reply.text} />
      </Column>
    );
  }
  return (
    <Column title="OpenAI alone" caption={RAW_COLUMN_CAPTION} tone="neutral">
      {reply ? <RawBubble text={reply.text} /> : <RunningPill label="running" />}
    </Column>
  );
}

export function Column({
  title,
  caption,
  tone,
  children,
}: {
  title: string;
  caption?: string;
  tone: "neutral" | "grounded";
  children: React.ReactNode;
}) {
  return (
    <div
      className="card"
      style={{
        background: tone === "grounded" ? "#f0fdfa" : "white",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div>
        <div style={{ fontWeight: 700, fontSize: 14 }}>{title}</div>
        {caption && <div style={{ fontSize: 12, color: "var(--ink-mute)", marginTop: 2 }}>{caption}</div>}
      </div>
      {children}
    </div>
  );
}

function RawBubble({ text }: { text: string }) {
  return (
    <div className="bubble bubble-assistant" style={{ maxWidth: "none" }}>
      <MarkdownText source={text} />
    </div>
  );
}
