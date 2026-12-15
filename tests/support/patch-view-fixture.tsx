/** Throwaway probe: the workspace panel's patch view on its own, fed the patch
 * text a daemon would answer with, so what the diff view draws for a change can
 * be measured and screenshotted without a thread or a Git working tree. */
import { mount, View } from "nsh";
import { PatchView } from "../../src/workspaceChangesPanel";
import type { WorkspaceRead } from "../../src/workspaceChanges";

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " import { t } from \"nsh/i18n\";",
  "-const keep = true;",
  "+const keep = false;",
  " export const a = 1;",
].join("\n");

function Probe() {
  return (
    <View style={{ width: 560, height: 400, backgroundColor: "#0a0a0a" }}>
      <PatchView result={{ status: "ready", data: { text: PATCH, truncated: false } } satisfies WorkspaceRead<{ text: string; truncated: boolean }>} />
    </View>
  );
}

mount(Probe);
