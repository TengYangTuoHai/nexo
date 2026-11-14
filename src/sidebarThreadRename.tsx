/** The sidebar's inline title editor. Enter/blur commit once; IME confirmation stays input. */
import { cleanup, effect, keymap } from "nsh";
import type { InputRef } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { palette } from "./theme";

export function SidebarThreadRename(props: {
  value: () => string;
  onChange: (title: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  let input: InputRef | null = null;
  let composing = false;
  let finished = false;
  cleanup(() => { finished = true; });
  effect(() => keymap.bind("escape", () => {
    if (composing || finished) return;
    finished = true;
    props.onCancel();
  }, { when: "always" }));
  const commit = () => {
    if (finished || composing) return;
    finished = true;
    props.onCommit();
  };
  return (
    <Input
      testID="sidebar-thread-rename"
      accessibilityLabel={t("dialogs.rename.label")}
      ref={(node) => { input = node; node.setSelection(0, props.value().length); }}
      value={props.value()}
      onChange={(event) => props.onChange(event.value)}
      onFocus={() => input?.setSelection(0, props.value().length)}
      onCompositionChange={(event) => { composing = event.composing; }}
      onSubmit={commit}
      onBlur={commit}
      submitBehavior="submit"
      autoFocus
      style={{ height: 22, color: palette.foreground, fontSize: 14, backgroundColor: palette.card, borderWidth: 1, borderColor: palette.primary, borderRadius: 4, paddingHorizontal: 4, paddingVertical: 2 }}
    />
  );
}
