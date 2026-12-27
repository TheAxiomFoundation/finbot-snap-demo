/** What a line in the server log may name an error by: the engine's kind, the
 *  AI SDK's and the platform's. The kind of a refusal isn't here: it can say
 *  something about the household (a member who can't get SNAP, a student). */
const KINDS = new Set<unknown>([
  "engine_error",
  "AI_APICallError", "AI_RetryError", "AI_LoadAPIKeyError", "AI_NoSuchModelError", "AI_UnsupportedFunctionalityError",
  "AI_InvalidPromptError", "AI_InvalidMessageRoleError", "AI_MessageConversionError", "AI_InvalidArgumentError",
  "AI_NoSuchToolError", "AI_InvalidToolArgumentsError", "AI_ToolCallRepairError", "AI_ToolExecutionError",
  "AI_EmptyResponseBodyError", "AI_InvalidResponseDataError", "AI_NoContentGeneratedError", "AI_NoObjectGeneratedError",
  "AI_JSONParseError", "AI_TypeValidationError",
  "TypeError", "RangeError", "ReferenceError", "SyntaxError", "AbortError", "TimeoutError",
]);

const kindForLog = (kind: unknown): string | undefined => (KINDS.has(kind) ? String(kind) : undefined);

/** An error as the server log may hold it: its kind or name, its HTTP status,
 *  and the same of the last of several tries. Never its text, nor the request
 *  that an AI SDK error carries: both can repeat the chat or a household's
 *  facts. Anything that isn't on the list is "Error". */
export function forLog(error: unknown, inner = false): string {
  if (!(error instanceof Error)) return "Error";
  const { kind, name, statusCode, lastError } = error as Error & Record<"kind" | "statusCode" | "lastError", unknown>;
  const status = typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 && statusCode;
  return [kindForLog(kind) ?? kindForLog(name) ?? "Error", status, !inner && lastError instanceof Error && forLog(lastError, true)]
    .filter(Boolean).join(" ");
}

/** A tool's call that gave no result: the tool and the program. Not why, nor
 *  how long the answer or the wait was, since each refusal has its own. */
export const logRefusal = (tool: string, program?: string) => console.warn(`[finbot:tool-error] ${[tool, program].filter(Boolean).join(" ")}`);

/** A check beside the calculation failed, and the answer goes on without it.
 *  Which check it was would say something about the household. */
export const logFailedCheck = (program: string) => console.error("[finbot] secondary check failed:", program);

/** A route that answers its own failures. The framework prints an error that
 *  leaves a route in full, and the one for a request that can't be read quotes
 *  it. */
export const answering = (route: string, handle: (req: Request) => Promise<Response>) => async (req: Request): Promise<Response> => {
  try {
    return await handle(req);
  } catch (error) {
    console.error(`[finbot] ${route} failed:`, forLog(error));
    return Response.json(
      { error: "Something went wrong with this request. Please reload the page and ask again." },
      { status: error instanceof SyntaxError ? 400 : 500 }
    );
  }
};
