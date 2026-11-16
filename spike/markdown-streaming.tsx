/** Deterministic transcript rendering, with the production List and row components.
 * No daemon or model is started; controls stand in for incoming message updates. */
import { List, mount, signal, Text, View } from "nsh";
import { TimelineCell } from "../src/transcript";
import { liveTimelineRow } from "../src/timeline";
import type { TimelineRow } from "../src/timeline";
import { palette } from "../src/theme";

const PREFIX = [
  "## Streaming Markdown",
  "",
  "<details><summary>Keep this open</summary>",
  "",
  "Disclosure state survives incoming tokens.",
  "",
  "</details>",
  "",
  "```ts",
  'const stable = "completed code block";',
  "```",
  "",
  "| Component | Status |",
  "| --- | --- |",
  "| Table | Stable |",
  "| Code | Stable |",
  "",
  "",
].join("\n");

function StreamingTranscript() {
  let chunk = 0;
  const row = signal<TimelineRow>(liveTimelineRow("reply-1", PREFIX + "Incoming tokens: 0"));
  const update = (change: Partial<TimelineRow>) => row.set({ ...row(), ...change });
  return (
    <View class="text-foreground" style={{ flex: 1, backgroundColor: palette.background, padding: 24, gap: 12 }}>
      <View style={{ flexDirection: "row", gap: 20 }}>
        <View testID="append" onPress={() => {
          chunk++;
          update({ text: `${row().text} ${chunk}` });
        }}><Text>Append token</Text></View>
        <View testID="settle" onPress={() => update({ live: false, showsMeta: true })}>
          <Text>Finish reply</Text>
        </View>
        <View testID="replace" onPress={() => row.set(liveTimelineRow("reply-2", PREFIX + "New message"))}>
          <Text>Replace message</Text>
        </View>
        <View testID="empty" onPress={() => update({ text: "", live: false, showsMeta: true })}>
          <Text>Empty reply</Text>
        </View>
        <View testID="unfinished" onPress={() => update({ text: PREFIX + "**Unfinished emphasis", live: true })}>
          <Text>Unfinished syntax</Text>
        </View>
      </View>
      <List
        testID="transcript"
        each={[row()]}
        keyExtractor={(item) => item.id}
        estimatedItemSize={520}
        style={{ flex: 1, minHeight: 0 }}
      >
        {(item) => <TimelineCell item={item} />}
      </List>
    </View>
  );
}

mount(StreamingTranscript);
