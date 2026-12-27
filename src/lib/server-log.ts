/** An error as the server log may hold it: its kind or name, and its status.
 *  Never its text, nor the request that an AI SDK error carries: both can
 *  repeat the chat or a household's facts. */
export function forLog(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  const { kind, name, statusCode, lastError } = error as Error & { kind?: string; statusCode?: number; lastError?: unknown };
  return [kind ?? name, statusCode, lastError !== undefined && forLog(lastError)].filter(Boolean).join(" ");
}
