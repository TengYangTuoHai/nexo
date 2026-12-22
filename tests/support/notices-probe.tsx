/** Throwaway probe: daemon-owned notice rows on their own, so their layout can
 * be checked and screenshotted without a daemon, a thread, or an agent. */
import { mount, View } from "nsh";
import { palette } from "../../src/theme";
import { NoticeRowView } from "../../src/transcriptNotice";
import type { NoticeRow } from "../../src/timeline";

const NOTICES: NoticeRow[] = [
  {
    kind: "notice",
    id: "retry",
    at: null,
    text: "Retrying model request (attempt 2/5) [RATE_LIMIT]: rate limited (next attempt in 1.5s)",
  },
  {
    kind: "notice",
    id: "plan",
    at: null,
    text: "Plan mode is on",
  },
  {
    kind: "notice",
    id: "goal",
    at: null,
    text: "Goal: Ship the DSH event coverage",
  },
];

function Probe() {
  return (
    <View
      testID="probe"
      style={{ width: 720, padding: 24, gap: 8, backgroundColor: palette.background }}
    >
      <Each of={NOTICES} key={(row) => row.id}>
        {(row) => <NoticeRowView row={row} />}
      </Each>
    </View>
  );
}

mount(Probe);
