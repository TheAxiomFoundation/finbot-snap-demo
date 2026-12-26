import { STOPS } from "../src/lib/stopped-results";

/** For the tests of what the tools say about the two paused credits' own rules:
 *  gives the credits again, as after the pause. The function returned puts the
 *  pause back. */
export function liftCreditPause(): () => void {
  const at = STOPS.findIndex((stop) => stop.brief);
  const paused = STOPS.splice(at, STOPS.filter((stop) => stop.brief).length);
  return () => {
    STOPS.splice(at, 0, ...paused);
  };
}
