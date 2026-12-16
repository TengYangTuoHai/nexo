/** Keeps a popover mounted while its surface fades out. `closing` is true only
 * during that exit, which is what `nsh`'s `Overlay` takes to stop answering
 * presses, Escape and back while the exit runs. */
import { cleanup, effect, signal } from "nsh";
import type { JSX } from "nsh";
import { MOTION, duration } from "../motion";

export function ClosingPresence(props: {
  when: () => boolean;
  children: (closing: () => boolean) => JSX.Element;
}): JSX.Element {
  const mounted = signal(props.when());
  const closing = signal(false);
  let timer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    if (props.when()) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      closing.set(false);
      mounted.set(true);
      return;
    }
    if (!mounted() || timer !== null) return;
    const ms = duration(MOTION.instant);
    if (ms <= 0) {
      closing.set(false);
      mounted.set(false);
      return;
    }
    closing.set(true);
    timer = setTimeout(() => {
      timer = null;
      mounted.set(false);
      closing.set(false);
    }, ms);
  });

  cleanup(() => {
    if (timer !== null) clearTimeout(timer);
  });

  return (
    <If when={mounted()}>
      {() => props.children(() => closing())}
    </If>
  );
}
