/**
 * Plain-LLM endpoint — same model the chat uses, no tools, no axiom
 * grounding. Used by the side-by-side compare-mode in Chat.tsx so each
 * assistant turn can show what the model alone would have said next to
 * the axiom-grounded answer. A question for a program that is paused in the
 * State it names gets the same reply as on the grounded side, and `by` says
 * that it is Axiom's: a figure from memory is no better for being compared.
 */
import { generateText, type CoreMessage } from "ai";

import { RAW_SYSTEM } from "@/lib/copy";
import { finbotModel, REASONING_EFFORT } from "@/lib/model";
import { chatTurns, pausedComparison } from "@/lib/paused-answer";
import { enforceRateLimit } from "@/lib/rate-limit";
import { forVisitor } from "@/lib/spanish";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  const limited = enforceRateLimit(req);
  if (limited) return limited;
  if (!process.env.OPENAI_API_KEY) {
    return Response.json({ error: "OPENAI_API_KEY not set on the server." }, { status: 500 });
  }
  const body = (await req.json()) as { messages: CoreMessage[] };
  const { messages } = body;
  const turns = chatTurns(messages);
  const reply = pausedComparison(turns);
  if (reply) return Response.json({ text: forVisitor(reply, turns), by: "axiom" });
  try {
    const r = await generateText({
      model: finbotModel(),
      system: RAW_SYSTEM,
      messages,
      temperature: 0.2,
      providerOptions: { openai: { reasoningEffort: REASONING_EFFORT } },
    });
    return Response.json({ text: r.text });
  } catch (err) {
    console.error("[finbot] /api/raw failed:", err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
