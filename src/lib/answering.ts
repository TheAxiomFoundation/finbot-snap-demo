/** A route that answers its own failures. The framework prints an error that
 *  leaves a route in full, and the one for a request that can't be read quotes
 *  it. Nothing in src/ writes to the server's log (chat-privacy.test.ts). */
export const answering = (handle: (req: Request) => Promise<Response>) => async (req: Request): Promise<Response> => {
  try {
    return await handle(req);
  } catch (error) {
    return Response.json(
      { error: "Something went wrong with this request. Please reload the page and ask again." },
      { status: error instanceof SyntaxError ? 400 : 500 }
    );
  }
};
