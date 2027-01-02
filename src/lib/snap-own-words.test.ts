/** What the visitor's words settle about a bill for heating or cooling, and about help with energy costs.
 *  The cases on the compiled rules are in snap-allowance.test.ts. */
import { describe, expect, it } from "vitest";

import type { ChatTurn } from "./snap-household";
import { billAsked, billSaid, COOLING_QUESTION, HEATING_QUESTION, helpSaid, homeOf, LEAP_QUESTION, OWN_BILL_QUESTION } from "./snap-own-words";

const CO = "us-co-snap";
const people = (...ages: number[]) => ({ program: CO, facts: { household_size: ages.length }, members: ages.map((member_age) => ({ facts: { member_age } })) });
const home = homeOf(people(40));
const user = (text: string): ChatTurn => ({ role: "user", text });
const app = (text: string, args?: object): ChatTurn => ({ role: "assistant", text, ...(args && { calls: [{ args, result: { error: text } }] }) });
const after = (question: string, text: string) => [user("SNAP in Colorado?"), app(question), user(text)];
const TWO_QUESTIONS = `${OWN_BILL_QUESTION} How much does your household earn in a month in all?`;

describe("a bill for heating or cooling, in reply to the app's question", () => {
  const REPLIES: Array<[ReturnType<typeof billSaid>, string[]]> = [
    ["no", [
      "No", "No.", "nope, all in the rent", "No, nobody.", "No, heat is in my rent.", "No, I don't", "no we dont", "I don't.", "Neither.", "Not separately", "No bills", "No, it's included", "No it's included", "No not at all", "no, the landlord does", "No, I only pay rent", "No. I earn about $430 a month.",
      "We don\u2019t pay for that separately, the bills go to the owner.", "My landlord handles both heating and cooling", "Heating and cooling are in my rent", "Heating, hot water and cooling are included", "Heat and air are included", "Heat/AC included", "I don't pay for heating or cooling", "i dont pay for heating or cooling", "I'm not paying for heating or cooling",
      "Everything is included", "Both are included.", "It's all included", "All utilities are included", "Heat is in my rent and I have no AC", "Heating and cooling are in my $450 rent", "Heating and cooling are included, rent is $450", "My rent is $450 and heating and cooling are included", "I have no heating and cooling costs", "Heat's included, I don't have air conditioning",
    ]],
    ["cooling", ["Heat is in my rent", "I never pay for heat", "The heat comes with the apartment", "My landlord pays the heating bill", "Yes, heat is in my rent", "No heat bill"]],
    ["heating", ["Cooling is in my rent", "I have no AC", "There's no AC and the heat works"]],
    ["open", [
      "I don't know.", "I don\u2019t know", "Not sure.", "No idea.", "Maybe.", "I have to ask my landlord.", "What about Medicaid?", "How much would it be if I earned $200 more?", "No savings", "I don't pay rent", "I pay the electric bill",
      "My prescriptions are covered", "My prescriptions are all covered", "Both of us are covered by Medicaid", "Heating and cooling are covered by LEAP", "LEAP included heating and cooling", "No, nobody is disabled", "Nobody is over 60", "Yes, my son is disabled", "No thanks", "I don't pay for heating or cooling yet", "I don't pay for heating or cooling in the summer", "My landlord pays for heating and cooling and bills me for it", "The landlord pays heating and cooling and I pay him back", "No, it's billed separately", "I don't pay my landlord for heating and cooling", "Heat included, AC $40 extra", "Heat included, AC separate", "Heating and cooling are included for $40 a month", "Heat is included, AC not included", "Rent is $450", "It's included.", "The landlord pays that.", "Just rent and a phone.",
      "I don't know if heating and cooling are included", "If heating and cooling were in my rent, how much?", "All utilities are included. I only pay for electricity.", "All utilities are included except electricity",
    ]],
    ["yes", [
      "Yes", "I do.", "Yes, I pay Xcel", "I pay Xcel", "We pay for propane", "I pay for both", "We pay for that ourselves", "I pay it", "About $60 a month", "Not much, about $60 a month", "Yes, but I don't know how much.", "Heat isn't included in my rent.", "heat isnt included", "No, it isn't included", "Heating and cooling are included in my electric bill", "Heat is part of my utility bill", "I don't pay much for heating or cooling", "I can't pay my heating bill", "No, but I pay for the AC", "Only cooling",
      "Heat is in my rent but I pay for cooling", "Heat is in my rent and AC is $40", "I don't pay for heat and AC is $40", "There's no AC and heat is $80", "I have no AC and the heat costs $80", "Heat is in my rent, cooling isn't", "My landlord doesn't cover heating or cooling", "I don't pay my landlord for heating and cooling, I pay Xcel",
    ]],
  ];
  it.each(REPLIES)("%s", (word, replies) => {
    for (const reply of replies) expect(billSaid(after(OWN_BILL_QUESTION, reply), home), reply).toBe(word);
  });

  it("with a question on earnings beside it takes an amount for the earnings", () => {
    for (const [reply, word] of [
      ["Not much, about $430 a month", "open"], ["$430", "open"], ["No. About $430 a month.", "no"], ["No, about $430 a month", "no"], ["No, but I earn $430", "no"], ["No. Maybe I'll earn $430.", "no"],
      ["No. I don't know what I'll earn.", "no"], ["Heat is in my rent. I earn $430.", "cooling"], ["Yes, and about $430 a month", "yes"],
    ]) expect(billSaid(after(TWO_QUESTIONS, reply), home), reply).toBe(word as never);
  });

  it("asks for the other one of the two, and the newest word counts", () => {
    const then = (first: string, question: string, second: string) => billSaid([...after(OWN_BILL_QUESTION, first), app(question), user(second)], home);
    for (const [first, second, word] of [
      ["Heat is in my rent", "No", "no"], ["Heat is in my rent", "I don't have one", "no"], ["Heat is in my rent", "Yes", "yes"], ["Heat is in my rent", "$40", "yes"], ["Heat is in my rent", "What about Medicaid?", "cooling"],
      ["No", "Actually, I pay for the AC", "yes"], ["No", "I don't know", "cooling"], ["Yes", "Sorry, no. Heating and cooling are in my rent", "no"],
    ]) expect(then(first, COOLING_QUESTION, second), `${first} | ${second}`).toBe(word as never);
    expect(then("I have no AC", HEATING_QUESTION, "No.")).toBe("no");
  });
});

describe("a bill that nobody has asked for", () => {
  it.each([
    ["I got LEAP. Heating and cooling are in my rent.", "no"], ["I got LEAP and all heating and cooling are included in rent, how much would I get?", "no"], ["All utilities are included.", "no"], ["LEAP paid, but I don't pay for heating or cooling.", "no"],
    ["My landlord handles both heating and cooling.", "no"], ["Heat is in my rent.", "open"], ["I'm not sure whether heating and cooling are included.", "open"], ["Heating and cooling aren't included in my rent.", "yes"], ["I pay for heat", "yes"],
    ["Utilities are $90.", undefined], ["Nobody is disabled. I got LEAP.", undefined], ["Both of us are covered.", undefined], ["I have no savings. Everything is included.", undefined], ["My prescriptions are covered. No savings.", undefined], ["Is heating and cooling in my rent counted?", undefined],
  ])("%s", (text, word) => expect(billSaid([user(text)], home)).toBe(word));
});

describe("help with energy costs", () => {
  it.each([
    ["yes", ["I got LEAP", "leap paid some of it", "I get energy assistance", "I applied for LEAP", "I don't work and get LEAP", "I have no savings and LEAP paid some of it", "I received $100 in Energy EBT for heating.", "I get e-EBT", "energy-ebt paid me", "I have EEBT", "E EBT last year"]],
    ["no", ["I never got LEAP", "No LEAP", "I don't get any LEAP", "nobody got LIHEAP", "I didn't apply for LEAP", "LEAP turned me down", "LEAP didn't pay", "No Energy EBT"]],
    ["open", ["I'm not sure if I got LEAP", "Should I apply for LEAP?"]],
    [undefined, ["It was a leap year", "I have an EBT card", "I get EBT", "My daughter helps me with the heat"]],
  ] as Array<[ReturnType<typeof helpSaid>, string[]]>)("%s, unasked", (word, texts) => {
    for (const text of texts) expect(helpSaid([user(text)], home), text).toBe(word);
  });
  it("in reply to the question", () => {
    for (const [reply, word] of [["Yes", "yes"], ["About $400", "yes"], ["They did", "yes"], ["No", "no"], ["No, never", "no"], ["It didn't", "no"], ["$15", "no"], ["I don't know", "open"]]) {
      expect(helpSaid([user("I'm 70. I got LEAP."), app(LEAP_QUESTION), user(reply)], home), reply).toBe(word as never);
    }
    // A question about it takes back no answer.
    expect(helpSaid([...after(LEAP_QUESTION, "No"), app("$73"), user("Should I apply for LEAP?")], home)).toBe("no");
  });
});

describe("another household", () => {
  const chat = (args: object, reply = "No."): ChatTurn[] => [user("SNAP in Colorado? I got LEAP."), app(OWN_BILL_QUESTION, args), user(reply)];
  it("is one of another State or size, or with somebody of another age", () => {
    for (const args of [people(40), { program: CO, facts: { household_size: 1 } }, { program: CO, facts: { member_age: 40, snap_countable_earned_income: 900 } }]) expect(billSaid(chat(args), home), JSON.stringify(args)).toBe("no");
    for (const args of [people(40, 40), people(22), { ...people(40), program: "us-ny-snap" }, { program: CO, facts: { household_size: 3 } }]) {
      expect(billSaid(chat(args), home), JSON.stringify(args)).toBeUndefined();
      expect(billAsked(chat(args), home)).toBe(false);
      expect(billSaid(chat(args), homeOf(args))).toBe("no");
      expect(helpSaid(chat(args, "No, I never got LEAP."), home)).toBe("yes");
    }
    // The order of the members doesn't matter.
    expect(billSaid(chat(people(40, 5)), homeOf(people(5, 40)))).toBe("no");
    expect(billSaid(chat(people(40, 5)), homeOf(people(40, 40)))).toBeUndefined();
    expect(billSaid(chat(people(40, 40)), homeOf(people(40, 5)))).toBeUndefined();
  });
  it("is the one of the call that put the question, where a turn has several", () => {
    const calls = [{ args: people(22), result: { outputs: [] } }, { args: people(40), result: { error: OWN_BILL_QUESTION } }];
    const both: ChatTurn[] = [user("I got LEAP."), { role: "assistant", text: OWN_BILL_QUESTION, calls }, user("No.")];
    expect([billSaid(both, home), billSaid(both, homeOf(people(22)))]).toEqual(["no", undefined]);
  });
  it("keeps its own answer after one for the other", () => {
    const two = [...chat(people(40)), app("$73", people(40)), user("And my daughter?"), app(OWN_BILL_QUESTION, people(22)), user("Yes, she pays Xcel.")];
    expect([billSaid(two, home), billSaid(two, homeOf(people(22))), billSaid(two, homeOf(people(30)))]).toEqual(["no", "yes", undefined]);
  });
  it("has unasked words from the turn before its own calculation", () => {
    const told = [user("Heating and cooling are in my rent."), app("$73", people(40)), user("And for two of us?")];
    expect([billSaid(told, home), billSaid(told, homeOf(people(40, 41)))]).toEqual(["no", undefined]);
  });
});
