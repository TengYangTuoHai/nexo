/** Throwaway probe: the transcript's markdown body on its own, so its parts can
 * be screenshotted and measured without a daemon, a thread, or a model reply. */
import { mount, View } from "nsh";
import { MarkdownBody } from "../../src/markdownView";

const SAMPLE = [
  "# Heading one",
  "",
  "A paragraph with **strong**, *emphasis*, `inline code`, a [link](https://example.com),",
  "and a ~~struck~~ word. It wraps over lines because it is long enough to do so,",
  "and a soft break here.",
  "",
  "## Heading two",
  "",
  "- first item",
  "- second item with `code`",
  "  - nested item",
  "  1. ordered inside",
  "- [ ] an open task",
  "- [x] a done task",
  "",
  "> A quotation, with a second paragraph inside it.",
  "",
  "> [!NOTE]",
  "> An alert.",
  "",
  "```rust",
  "fn main() {",
  "    println!(\"hello\");",
  "}",
  "```",
  "",
  "| Column | Second |",
  "| --- | ---: |",
  "| a | 1 |",
  "| b | 2 |",
  "",
  "---",
  "",
  "A paragraph after the rule, with a footnote[^1].",
  "",
  "[^1]: The note.",
  "",
  "$E = mc^2$",
].join("\n");

function Probe() {
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: "#030303",
        paddingTop: 24,
        paddingBottom: 24,
        paddingLeft: 32,
        paddingRight: 32,
      }}
    >
      <MarkdownBody text={SAMPLE} testID="probe" />
      <View
        testID="bubble"
        style={{
          marginTop: 24,
          maxWidth: "40%",
          padding: 12,
          backgroundColor: "#1e1e1e",
          borderRadius: 16,
        }}
      >
        <MarkdownBody text={SAMPLE} testID="probe-bubble" />
      </View>
    </View>
  );
}

mount(Probe);
