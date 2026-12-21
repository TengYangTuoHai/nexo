/** Throwaway probe: the transcript minimap on its own, with three seeded turns,
 * so its strips, hover preview and press selection can be checked and
 * screenshotted without a daemon, a thread, or an agent. */
import { mount, signal, Text, View } from "nsh";
import { palette } from "../../src/theme";
import { TranscriptMinimap } from "../../src/transcriptMinimapView";
import type { MinimapItem } from "../../src/transcriptMinimap";

const ITEMS: readonly MinimapItem[] = [
  {
    id: "m1",
    rowIndex: 0,
    userText: "继续 605 s 后镜头 pan 期间未稳定跟踪，帮我检查一下。",
    assistantText: "我看了跟踪结果，问题出在 605 秒附近的关键帧丢失。",
  },
  {
    id: "m2",
    rowIndex: 2,
    userText: "Second prompt about the minimap preview",
    assistantText: "The second answer explains what changed in the rail.",
  },
  {
    id: "m3",
    rowIndex: 4,
    userText: "Third prompt",
    assistantText: null,
  },
];

function Probe() {
  const selected = signal("none");
  const width = signal(0);
  const height = signal(0);
  return (
    <View
      testID="probe"
      onLayout={(event) => {
        width.set(event.bounds.size.width);
        height.set(event.bounds.size.height);
      }}
      style={{ flex: 1, position: "relative", backgroundColor: palette.background }}
    >
      <View style={{ position: "absolute", top: 40, left: 120, right: 120 }}>
        <Text style={{ color: palette.mutedForeground, fontSize: 14, lineHeight: 22 }}>
          A seeded transcript lane stands in for the message flow.
        </Text>
      </View>
      <TranscriptMinimap
        items={() => ITEMS}
        viewportWidth={width}
        viewportHeight={height}
        visibleRows={() => ({ first: 0, last: 4 })}
        rowCount={() => 5}
        onSelect={(item) => selected.set(item.id)}
      />
      <Text
        testID="selected-item"
        style={{ position: "absolute", top: 12, right: 16, color: palette.foreground, fontSize: 12 }}
      >
        {selected()}
      </Text>
    </View>
  );
}

mount(Probe);
