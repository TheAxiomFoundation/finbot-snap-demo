/** Static UI copy and the raw-LLM compare-mode prompt. US-only. */

export const INPUT_PLACEHOLDER =
  "Ask about SNAP or income tax where Axiom has encoded the rules...";

export const RAW_SYSTEM = `You are a US benefits and tax assistant. Answer the user's question as helpfully as you can. Use plain language and round dollars. You have no calculation tools, so be clear that any figures are approximate and ask for missing facts rather than inventing them.`;

export const PAGE_METADATA = {
  title: "Chatbot — Axiom-grounded benefits assistant",
  description:
    "An AI assistant that estimates benefits and taxes with the Axiom rules engine, which runs rules Axiom encoded from statutes, regulations, and agency guidance. Estimates, not official determinations.",
  alternates: { canonical: "https://axiom.org/gallery/chatbot" },
};

/** Shared by the chat buttons and the server. Only these complete replies count. */
export const HELP = {
  question: "This month or in the 12 months before, did LEAP, Energy EBT or a similar program pay more than $20 in total toward your household's heating or cooling?",
  yes: "Yes, we got more than $20 in energy assistance this month or in the 12 months before.",
  no: "No, we got $20 or less in energy assistance this month or in the 12 months before.",
};
export const BILL = {
  question: "Do you pay, or expect to pay, for heating or cooling apart from your rent or mortgage? I ask because an energy assistance payment of more than $20 a year, such as LEAP, brings Colorado's heating allowance by itself only if somebody in your household is 60 or over or disabled.",
  yes: "Yes, we pay for heating or cooling apart from our rent or mortgage.",
  no: "No, heating and cooling are both in our rent or mortgage.",
};
export const energyQuestion = (text: string) => [HELP, BILL].find(({ question }) => text.includes(question));
