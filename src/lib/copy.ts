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
  yes: "Yes, we pay for heating or cooling apart from our rent or mortgage.",
  no: "No, heating and cooling are both in our rent or mortgage.",
};
export const PLACE_TO_STAY = {
  question: "Does your household pay anything for a place to stay in the month, or expect to? A motel, a shelter's fee or a share of somebody's rent counts.",
  yes: "Yes, we pay something for a place to stay in the month, or expect to.",
  no: "No, we pay nothing for a place to stay in the month.",
};
export const WHICH_MONTH = {
  question: "Are you asking about a full month of SNAP, or about the month in which you apply?",
  full: "I'm asking about a full month of SNAP.",
  applying: "I'm asking about the month in which I apply for SNAP.",
  first: "I'm asking about the month in which I apply for SNAP, and I apply on its first day.",
};
export const readyQuestion = (text: string): ReadyQuestion | undefined => [HELP, BILL, PLACE_TO_STAY, WHICH_MONTH].find(({ question }) => text.includes(question));
export const readyAnswers = ({ question: _question, ...answers }: ReadyQuestion): string[] => Object.values(answers);
