/** Throwaway probe: one prompt shown with and without `breaks`, so the line
 * breaks a prompt keeps can be measured as the height of its paragraph rather
 * than by reading a Markdown source the parser no longer rewrites. */
import { mount, View } from "nsh";
import { MarkdownBody } from "../../src/markdownView";

/** Three prose lines. Joined they fit one line at this width; kept apart they
 * draw three. */
const PROMPT = "alpha\nbeta\ngamma";

function Probe() {
  return (
    <View style={{ width: 480, padding: 24, backgroundColor: "#000000", gap: 24 }}>
      <View testID="probe-flow" style={{ width: 400 }}>
        <MarkdownBody text={PROMPT} testID="probe-flow-text" />
      </View>
      <View testID="probe-breaks" style={{ width: 400 }}>
        <MarkdownBody text={PROMPT} testID="probe-breaks-text" breaks />
      </View>
    </View>
  );
}

mount(Probe);
