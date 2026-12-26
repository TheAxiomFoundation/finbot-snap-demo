/** The day on which every test runs: one in the year whose amounts the rules
 *  hold (amount-years.ts). Without it, the tests that name no year would fail
 *  from the next January 1. A test about another day sets it itself. */
import { vi } from "vitest";

vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T12:00:00Z") });
