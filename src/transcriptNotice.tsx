/** Daemon-owned transcript notes — model retries, plan mode, todo and goal
 * changes — drawn as quiet lines in the flow rather than agent prose. */

import { Text, View } from "nsh";
import { CONTENT_MAX_WIDTH } from "./appModel";
import { palette } from "./theme";
import type { NoticeRow } from "./timeline";

const NOTICE_FONT_SIZE = 13;
const NOTICE_LINE_HEIGHT = 20;

export function NoticeRowView(props: { row: () => NoticeRow }) {
  const row = () => props.row();
  return (
    <View
      testID={`system-notice-${row().id}`}
      style={{
        width: "100%",
        maxWidth: CONTENT_MAX_WIDTH,
        alignSelf: "center",
        paddingHorizontal: 4,
        paddingVertical: 2,
      }}
    >
      <Text
        style={{
          color: palette.mutedForeground,
          fontSize: NOTICE_FONT_SIZE,
          lineHeight: NOTICE_LINE_HEIGHT,
        }}
      >
        {row().text}
      </Text>
    </View>
  );
}
