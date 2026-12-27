/** Static UI copy and the raw-LLM compare-mode prompt. US-only. */

import { BASE_PATH } from "./base-path";

export const INPUT_PLACEHOLDER =
  "Ask about SNAP, TANF, or income tax where Axiom has encoded the rules...";

/** Always in view beside the input field, in every chat: an amount that the
 *  model writes from memory has no call that could bring the notice under its
 *  answer (paused-credits.ts). The link leads to the reasons. */
export const PAUSED_LINE =
  "Paused for now: amounts of the child tax credit and the earned income tax credit. An amount for them in a chat doesn't come from Axiom's rules.";
export const PAUSED_LINE_HREF = `${BASE_PATH}/programs/us-fiit`;

export const RAW_SYSTEM = `You are a US benefits and tax assistant. Answer the user's question as helpfully as you can. Use plain language and round dollars. You have no calculation tools, so be clear that any figures are approximate and ask for missing facts rather than inventing them.`;

export const PAGE_METADATA = {
  title: "Chatbot — Axiom-grounded benefits assistant",
  description:
    "An AI assistant that estimates benefits and taxes with the Axiom rules engine, which runs rules Axiom encoded from statutes, regulations, and agency guidance. Estimates, not official determinations.",
  alternates: { canonical: "https://axiom.org/gallery/chatbot" },
};
