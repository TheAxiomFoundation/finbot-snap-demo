import artifactsLock from "../../artifacts.lock.json";

/**
 * Verified release dates for pinned rulespec-us program-artifacts tags.
 * When artifacts.lock.json moves to a new release tag, add its publication
 * date here so UI as-of lines stay tied to the live pin.
 */
const PIN_RELEASE_DATES: Record<string, string> = {
  "program-artifacts-16a667719019": "Oct 9, 2026",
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

export function releaseDateForTag(releaseTag: string): string {
  const date = PIN_RELEASE_DATES[releaseTag];
  if (!date) {
    throw new Error(
      `Missing verified release date in src/lib/pin-stamp.ts for pinned tag ${releaseTag}.`,
    );
  }
  return date;
}

export function formatPinAsOf(lock: PinLock): string {
  const date = releaseDateForTag(lock.release_tag);
  return `As of ${date}: rulespec-us ${lock.release_tag} (${lock.corpus_sha.slice(0, 8)}), axiom-rules-engine ${lock.engine.ref.slice(0, 8)}.`;
}

const lock = artifactsLock as PinLock;

export const PIN_RELEASE_DATE = releaseDateForTag(lock.release_tag);
export const PIN_RELEASE_TAG = lock.release_tag;
export const PIN_RULESPEC_REPO = lock.repo;
export const PIN_RULESPEC_SHA = lock.corpus_sha;
export const PIN_ENGINE_REPO = lock.engine.repo;
export const PIN_ENGINE_REF = lock.engine.ref;
export const PIN_AS_OF_LINE = formatPinAsOf(lock);
