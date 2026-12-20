import { expect, test } from "nsh/test";
import agyMark from "../assets/agy-mark.svg";
import codexMark from "../assets/codex-mark.svg";
import claudeMark from "../assets/claude-mark.svg";
import dshMark from "../assets/dsh-mark.svg";
import ompMark from "../assets/omp-mark.svg";
import piMark from "../assets/pi-mark.svg";

/** An asset's intrinsic size must be small enough to sit in a row.
 *
 * An `<Image>` draws at the size its style gives it, but the runtime also reads
 * the asset's own size. `pi-mark.svg` declared only a viewBox, so it measured
 * ~469pt while drawn at 13pt, and that measured height reached the sidebar's
 * scroll content: the thread list could be scrolled hundreds of points past its
 * last row, which carried the Working and Settled shelves off the bottom. The
 * asset now declares 64pt; a mark drawn at 13pt keeps this well under a row. */
test("an agent's mark measures at a size a row can hold", () => {
  for (const mark of [piMark, dshMark, codexMark, claudeMark, ompMark, agyMark]) {
    expect(mark.size.width).toBeLessThanOrEqual(96);
    expect(mark.size.height).toBeLessThanOrEqual(96);
  }
});
