import artifactsLock from "../../artifacts.lock.json";

/**
 * Verified pin dates keyed by `${release_tag}@${engine.ref.slice(0, 12)}`.
 * When either the rulespec-us release tag or axiom-rules-engine ref moves in
 * artifacts.lock.json, add the new verified pin date here so UI and README
 * as-of lines stay tied to the live pin.
 */
const PIN_DATES: Record<string, string> = {
  "program-artifacts-16a667719019@98af0dcec5a0": "Oct 9, 2026",
};

export interface PinLock {
  repo: string;
  release_tag: string;
  corpus_sha: string;
  engine: {
    repo: string;
    ref: string;
  };
}

export function pinKey(releaseTag: string, engineRef: string): string {
  return `${releaseTag}@${engineRef.slice(0, 12)}`;
}

export function releaseDateForPin(releaseTag: string, engineRef: string): string {
  const key = pinKey(releaseTag, engineRef);
  const date = PIN_DATES[key];
  if (!date) {
    throw new Error(
      `Missing verified pin date in src/lib/pin-stamp.ts for ${key}.`,
    );
  }
  return date;
}

export function formatPinAsOf(lock: PinLock): string {
  const date = releaseDateForPin(lock.release_tag, lock.engine.ref);
  return `As of ${date}: rulespec-us ${lock.release_tag} (${lock.corpus_sha.slice(0, 8)}), axiom-rules-engine ${lock.engine.ref.slice(0, 8)}.`;
}

const lock = artifactsLock as PinLock;

export const PIN_RELEASE_DATE = releaseDateForPin(lock.release_tag, lock.engine.ref);
export const PIN_RELEASE_TAG = lock.release_tag;
export const PIN_RULESPEC_SHA = lock.corpus_sha;
export const PIN_ENGINE_REPO = lock.engine.repo;
export const PIN_ENGINE_REF = lock.engine.ref;
export const PIN_AS_OF_LINE = formatPinAsOf(lock);
