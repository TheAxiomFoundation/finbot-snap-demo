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

/** Questions with ready answers, shared by the chat buttons and the server. Only these complete replies count (snap-questions.ts). */
export type ReadyQuestion = { question: string } & Record<string, string>;
export const HELP = {
  question: "This month or in the 12 months before, did LEAP, Energy EBT or a similar program pay more than $20 in total toward your household's heating or cooling?",
  yes: "Yes, we got more than $20 in energy assistance this month or in the 12 months before.",
  no: "No, we got $20 or less in energy assistance this month or in the 12 months before.",
};
export const BILL = {
  question: "Do you pay, or expect to pay, for heating or cooling apart from your rent or mortgage? I ask because an energy assistance payment of more than $20 a year, such as LEAP, brings Colorado's heating allowance by itself only if somebody in your household is 60 or over or disabled.",
  yes: "Yes, we pay or expect to pay for heating or cooling separately.",
  no: "No, we don't pay or expect to pay for heating or cooling separately.",
};
export const PLACE_TO_STAY = {
  question: "Does your household pay anything for a place to stay in the month, or expect to? A motel, a shelter's fee or a share of somebody's rent counts.",
  yes: "Yes, we pay something for a place to stay in the month, or expect to.",
  no: "No, we don't pay or expect to pay for a place to stay in the month.",
};
/** Before a question that the answer has shown already: other words don't settle it. */
export const CHOOSE = "Please choose one of the answers below, so that I read it right.";
export const readyQuestion = (text: string): ReadyQuestion | undefined => [HELP, BILL, PLACE_TO_STAY].find(({ question }) => text.includes(question));
export const readyAnswers = ({ question: _question, ...answers }: ReadyQuestion): string[] => Object.values(answers);
