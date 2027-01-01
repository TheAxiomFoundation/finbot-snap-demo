/** The day on which every unit test runs: one in the year whose tax rules the
 *  release holds. A call that names no period takes today's, so without this the
 *  tests on 2026 would change with the calendar. A test about another day sets it
 *  itself. */
import { vi } from "vitest";

vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T12:00:00Z") });
