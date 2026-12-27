/** Everything that the server writes to its log: one fixed line when something
 *  of ours fails. Nothing about a request, so nobody can read from the log what
 *  somebody asked or how a calculation turned out. Nothing else in src/ writes
 *  to the console (chat-privacy.test.ts). */
const FAILURES = {
  engine: "the engine returned an error",
  calculation: "a calculation failed before the engine answered, or in our own code",
  document: "a legal text could not be fetched",
  answer: "an answer broke off, at the model's provider or in our own code",
  request: "a request failed in our own code",
};

const written = new Map<keyof typeof FAILURES, number>();

/** Each line at most once a minute: how often it stood there would say how many
 *  calculations an answer took. */
export function logFailure(failure: keyof typeof FAILURES): void {
  const now = Date.now();
  if (now - (written.get(failure) ?? -Infinity) < 60_000) return;
  written.set(failure, now);
  console.error(`[finbot] ${FAILURES[failure]}`);
}

/** A route that answers its own failures. The framework prints an error that
 *  leaves a route in full, and the one for a request that can't be read quotes
 *  it. */
export const answering = (handle: (req: Request) => Promise<Response>) => async (req: Request): Promise<Response> => {
  try {
    return await handle(req);
  } catch (error) {
    const unreadable = error instanceof SyntaxError;
    if (!unreadable) logFailure("request");
    return Response.json(
      { error: "Something went wrong with this request. Please reload the page and ask again." },
      { status: unreadable ? 400 : 500 }
    );
  }
};
