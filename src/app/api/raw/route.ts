/**
 * Plain-LLM endpoint — same model the chat uses, no tools, no axiom
 * grounding. Used by the side-by-side compare-mode in Chat.tsx so each
 * assistant turn can show what the model alone would have said next to
 * the axiom-grounded answer. A question that names a State whose SNAP is
 * paused gets the same reply as on the grounded side: a figure from memory is
 * no better for being compared.
 */
import { generateText, type CoreMessage } from "ai";

import { RAW_SYSTEM } from "@/lib/copy";
import { finbotModel, REASONING_EFFORT } from "@/lib/model";
import { chatTurns, pausedComparison } from "@/lib/paused-answer";
import { enforceRateLimit } from "@/lib/rate-limit";
import { answering, forLog } from "@/lib/server-log";

export const runtime = "nodejs";
export const maxDuration = 300;

export const POST = answering("/api/raw", async (req) => {
  const limited = enforceRateLimit(req);
  if (limited) return limited;
  if (!process.env.OPENAI_API_KEY) {
    return Response.json({ error: "OPENAI_API_KEY not set on the server." }, { status: 500 });
  }
  const body = (await req.json()) as { messages: CoreMessage[] };
  const { messages } = body;
  const reply = pausedComparison(chatTurns(messages));
  if (reply) return Response.json({ text: reply });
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
    console.error("[finbot] /api/raw failed:", forLog(err));
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
});
