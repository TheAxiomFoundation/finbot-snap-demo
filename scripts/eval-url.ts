import { BASE_PATH } from "../src/lib/base-path";

/** App address the eval scripts call, without a trailing slash.
 *  FINBOT_EVAL_URL is used as given, so it must include the base path. */
export function evalBaseUrl(override: string | undefined, defaultPort = 3000): string {
  return (override ?? `http://localhost:${defaultPort}${BASE_PATH}`).replace(/\/+$/, "");
}
