/** A user turn whose prompt holds a long unbreakable token, followed by the
 * next row: the bubble's wrapped text must push that row down, not let it draw
 * over the bubble. Stands in for the transcript's list without a daemon. */
import { mount, Text, View } from "nsh";
import { UserMessage } from "../../src/transcript";
import type { UserMessageRow } from "../../src/timeline";

const LONG_PROMPT = [
  "帮我看看 为什么本地 xz收到的是",
  "SRB_UL_REQ=65535,2,1,17A946A75D070741310BF664F011110002C42675C407F0F00",
  "而远端收到的是",
  "0".repeat(600),
].join("\n");

function row(id: string, text: string): UserMessageRow {
  return {
    kind: "user",
    id,
    text,
    images: [],
    files: [],
    at: 0,
    groupedWithPrevious: false,
    groupedWithNext: false,
    continuesSteer: false,
  };
}

function Probe() {
  return (
    <View style={{ width: 1000, padding: 24, backgroundColor: "#ffffff", flexDirection: "column" }}>
      <UserMessage row={() => row("long", LONG_PROMPT)} />
      <View testID="next-row" style={{ height: 24 }}>
        <Text style={{ fontSize: 14 }}>Analyzing the request</Text>
      </View>
    </View>
  );
}

mount(Probe);
