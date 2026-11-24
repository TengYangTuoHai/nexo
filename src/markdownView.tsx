/** How the message flow reads Markdown.
 *
 * T3 Code renders a turn with `ChatMarkdown`: remark parses the text, its
 * `.chat-markdown` rules in `index.css` say how each part looks, and a streamed
 * reply is cut at blank lines so only the block still being written is made
 * again. nsh's `TextView` is the same design already built: it parses CommonMark
 * and GitHub's Markdown in Rust, keeps its blocks by position so a stream rebuilds
 * only the block it is writing, typesets the parts as a column of views and
 * texts, and gives a code block its own copy button. What lives here is the other
 * half — T3 Code's typography for those parts, and the one prompt rule nsh's
 * parser has no switch for.
 *
 * The rules it does not carry over are the ones waiting on data T3 Code has and
 * nexo does not: file links and context chips (`MarkdownFileLink`, a cwd and a
 * workspace to resolve them against), citations, skill inline markdown, mermaid
 * diagrams, and a task list that writes its new state back to the message.
 */

import { t } from "nsh/i18n";
import { createAnimatedValue, Easing, effect, openUrl, View } from "nsh";
import { TextView } from "nsh/base";
import type { TextViewClasses, TextViewStyles } from "nsh/base";
import { palette, withAlpha } from "./theme";
import { openImagePreview } from "./transcriptImages";

/** T3 Code's `.chat-markdown` body: `text-sm leading-relaxed`, the foreground at
 * 90% (`text-foreground/[calc(90%+…)]`), which is the colour the transcript's own
 * rows already sit in. */
const BODY_FONT_SIZE = 14;
const BODY_LINE_HEIGHT = 22.75;

/** `p, ul, ol, blockquote, pre, .chat-markdown-table-container { margin: 0.65rem 0 }`,
 * which collapses to one gap between blocks: the column's gap, and none above the
 * first block or below the last. */
const BLOCK_GAP = 10.4;
/** `h1…h6 { margin: 1.25rem 0 0.5rem; font-weight: 600; line-height: 1.3 }`, the
 * top margin less the column's gap, and the bottom one covered by it already. */
const HEADING_MARGIN_TOP = 9.6;
const HEADING_LINE = 1.3;
/** `ul, ol { padding-inline-start: 1.25rem }` and `li + li { margin-top: 0.25rem }`. */
const LIST_INDENT = 20;
const LIST_ITEM_GAP = 4;
/** `blockquote { border-inline-start: 2px solid currentColor 35%; padding-inline-start: 0.8rem; color: inherit }`. */
const QUOTE_PADDING = 12.8;
/** The code block's frame: `rounded-lg border border-transparent`, on T3 Code's
 * own `bg-input/32` — the palette's code surface instead of a white tint, so the
 * frame is a surface in both appearances. */
const CODE_RADIUS = 8;

/** `.chat-markdown pre { padding: 0.8rem 0.9rem }`, which the framed block keeps. */
const CODE_PADDING_X = 14.4;
const CODE_PADDING_Y = 12.8;
/** `font-size: var(--font-size-code)`, 13px by default, on the frame's
 * `leading-snug`. */
const CODE_FONT_SIZE = 13;
const CODE_LINE_HEIGHT = 17.9;
/** `:not(pre) > code { background: contrast-foreground 10%; color: contrast-foreground;
 * font-size: 0.85em; border-radius: 0.25rem }`. */
const INLINE_CODE_RADIUS = 4;
const INLINE_CODE_SIZE = 11.9;
/** `th, td { padding: 0.45rem 0.75rem }` and the row lines at 60% of `--border`. */
const TABLE_PADDING_X = 12;
const TABLE_PADDING_Y = 7.2;
const TABLE_HEADER_PADDING_Y = 8.8;

/** `.chat-markdown table { font-size: 0.875rem }`, one step under the prose. */
const TABLE_FONT_SIZE = 14;
const TABLE_LINE_HEIGHT = 21;

/** T3 Code's `.chat-markdown`, part by part. The text view's own typography is
 * its default reading measure (15pt on 25.5pt lines); every part of it is set
 * here instead, so the transcript reads as one body of prose at the size its
 * rows already use.
 *
 * The parts read the palette where they are drawn — the prose at 90% of the
 * foreground, headings in it, h6 and the rules muted, links the info foreground,
 * the code frame a surface (`bg-input/32` in T3 Code) — because a text view keeps
 * the styles it is given: a light/dark switch has to build them again. */
function markdownStyles(): TextViewStyles {
  const body = withAlpha(palette.foreground, 0.9);
  return {
    root: {
      fontSize: BODY_FONT_SIZE,
      lineHeight: BODY_LINE_HEIGHT,
      color: body,
      gap: BLOCK_GAP,
    },
    heading: {
      fontWeight: 600,
      letterSpacing: 0,
      marginTop: HEADING_MARGIN_TOP,
      color: palette.foreground,
    },
    heading1: { fontSize: 20, lineHeight: 20 * HEADING_LINE },
    heading2: { fontSize: 18, lineHeight: 18 * HEADING_LINE },
    heading3: { fontSize: 16, lineHeight: 16 * HEADING_LINE },
    heading4: { fontSize: 14, lineHeight: 14 * HEADING_LINE },
    heading5: { fontSize: 14, lineHeight: 14 * HEADING_LINE },
    heading6: { fontSize: 14, lineHeight: 14 * HEADING_LINE, color: palette.mutedForeground },
    blockquote: {
      borderLeftWidth: 2,
      borderLeftColor: withAlpha(palette.foreground, 0.32),
      paddingLeft: QUOTE_PADDING,
      color: body,
    },
    list: { gap: LIST_ITEM_GAP },
    listItem: { paddingLeft: LIST_INDENT },
    listMarker: { color: body },
    taskMarker: { borderColor: withAlpha(palette.foreground, 0.32) },
    taskMarkerChecked: { backgroundColor: palette.primary, borderColor: palette.primary },
    codeBlock: {
      borderRadius: CODE_RADIUS,
      borderWidth: 1,
      borderColor: "transparent",
      backgroundColor: palette.codeBackground,
      fontSize: CODE_FONT_SIZE,
      lineHeight: CODE_LINE_HEIGHT,
    },
    codeBlockCode: {
      paddingLeft: CODE_PADDING_X,
      paddingRight: CODE_PADDING_X,
      paddingTop: CODE_PADDING_Y,
      paddingBottom: CODE_PADDING_Y,
      fontSize: CODE_FONT_SIZE,
      lineHeight: CODE_LINE_HEIGHT,
    },
    code: {
      fontSize: INLINE_CODE_SIZE,
      lineHeight: INLINE_CODE_SIZE * HEADING_LINE,
      backgroundColor: withAlpha(palette.foreground, 0.1),
      color: palette.foreground,
      borderRadius: INLINE_CODE_RADIUS,
    },
    strong: { fontWeight: 700 },
    link: {
      color: palette.infoForeground,
      textDecorationLine: "none",
    },
    rule: {
      borderTopWidth: 1,
      borderTopColor: palette.mutedForeground,
      marginTop: 0,
      marginBottom: 0,
    },
    table: { fontSize: TABLE_FONT_SIZE, lineHeight: TABLE_LINE_HEIGHT },
    tableHead: { backgroundColor: "transparent" },
    tableCell: {
      paddingLeft: TABLE_PADDING_X,
      paddingRight: TABLE_PADDING_X,
      paddingTop: TABLE_PADDING_Y,
      paddingBottom: TABLE_PADDING_Y,
      borderRightWidth: 0,
      borderBottomWidth: 1,
      borderColor: withAlpha(palette.border, 0.6),
      fontSize: TABLE_FONT_SIZE,
      lineHeight: TABLE_LINE_HEIGHT,
    },
    tableHeaderCell: {
      paddingTop: TABLE_HEADER_PADDING_Y,
      paddingBottom: TABLE_HEADER_PADDING_Y,
      fontWeight: 600,
      color: palette.foreground,
    },
    footnotes: { color: palette.mutedForeground, fontSize: 12 },
    image: {
      borderRadius: 8,
      borderWidth: 1,
      borderColor: palette.border,
      cursor: "zoom-in",
    },
  };
}

/** The dotted underline T3 Code gives a link under the pointer
 * (`background-image: radial-gradient(…)` repeated along its bottom). */
const MARKDOWN_CLASSES: TextViewClasses = {
  link: "hover:underline",
};

/** A fenced block, as `markdownStreamBlocks` reads one: up to three leading
 * spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Whether `line` closes the fence `open` opened. */
function closesFence(line: string, open: string): boolean {
  const closer = FENCE.exec(line)?.[1];
  return (
    closer !== undefined &&
    closer[0] === open[0] &&
    closer.length >= open.length &&
    line.trim() === closer
  );
}

/** A prompt as T3 Code reads it, with `lineBreaks`: every newline is a line
 * break. nsh's parser follows CommonMark, where a lone newline joins the line to
 * the next, so a prompt's newlines are made hard with the two trailing spaces
 * CommonMark reads as a hard break — except inside a fenced block, where they
 * belong to the code and would be copied with it. Two spaces are the marker of
 * choice because a line that ends a block anyway drops them: unlike a trailing
 * backslash, they never reach the screen. */
export function promptMarkdown(text: string): string {
  if (!text.includes("\n")) return text;
  let fence: string | null = null;
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (opener !== undefined) {
      fence = opener;
      continue;
    }
    if (line.trim() === "" || line.endsWith("  ")) continue;
    lines[index] = `${line}  `;
  }
  return lines.join("\n");
}

/** A list marker opening a line: `- x`, `* x`, `+ x`, `1. x`, `1) x`. */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d+[.)]) /;
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\((?:<[^>\n]*>|[^\s)]*)\)/g;

export function shouldCollapsePrompt(text: string): boolean {
  const visible = text.replace(MARKDOWN_LINK, "$1");
  return visible.trim() !== "" && (visible.length > 600 || visible.split("\n").length > 8);
}

/** Whether a prompt holds a Markdown list.
 *
 * A text view measures its own width, and measures a list by its markers alone:
 * the items' text is left out of that measure. A bubble hugging it therefore
 * draws its items past its own edge, so a turn with a list takes the lane's
 * full 80% instead — a width the text view is measured at and draws at alike.
 * Prose, headings, quotations, code and tables measure honestly and keep the
 * hug T3 Code's bubbles have. */
export function promptHasList(text: string): boolean {
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (opener !== undefined) {
      fence = opener;
      continue;
    }
    if (LIST_ITEM.test(line)) return true;
  }
  return false;
}

/** A link a reply wrote goes outside the app. nsh refuses a URL that is not
 * absolute or whose scheme it never opens (`file:`, `javascript:`, `data:`), and
 * a relative path in a reply is not a URL at all, so only what can open is
 * asked to; T3 Code's file links need a workspace to resolve them against. */
const OPENABLE = /^(?:https?|mailto|tel):/i;

function openMarkdownLink(url: string): void {
  if (!OPENABLE.test(url)) return;
  void openUrl(url).catch(() => {
    /* No app handles it, or the window is offline: the link stays a link. */
  });
}

/** An ATX heading at the top of the text: the text view gives every heading room
 * above it, and T3 Code's `.chat-markdown > :first-child { margin-top: 0 }` takes
 * that room back when the heading is the turn's first block. */
const LEADING_HEADING = /^ {0,3}#{1,6} /;

/** nsh's streaming caret, with the app's own pulse: a quiet block at the end of
 * the last Markdown block while the reply is still arriving. */
function StreamingCaret() {
  const opacity = createAnimatedValue(1);
  effect(() => {
    void opacity.keyframes([1, 1, 0.2, 0.2, 1], {
      duration: 900,
      easing: Easing.linear,
      iterations: "infinite",
      frameRate: 30,
    });
    return () => void opacity.stop();
  });
  return (
    <View
      testID="assistant-streaming-caret"
      accessibilityElementsHidden
      style={{
        width: 7,
        height: 17,
        marginLeft: 2,
        marginRight: 2,
        borderRadius: 1.5,
        backgroundColor: withAlpha(palette.foreground, 0.72),
        opacity,
      }}
    />
  );
}

/** One turn's Markdown, as T3 Code's `ChatMarkdown` shows it: prose on the
 * canvas, no bubble of its own. `streaming` tells the parser the text is still
 * arriving, so syntax its end leaves open (`**bold`, an open fence, a table
 * header) reads as if it were closed; T3 Code's `splitMarkdownBlocks` and the
 * text view's block keys do the same job from the other side. */
export function MarkdownBody(props: {
  text: string;
  testID?: string;
  streaming?: boolean;
  /** Single newlines are line breaks, as T3 Code's user rows have them. */
  breaks?: boolean;
  /** HTML in the text reads as markup; T3 Code's user rows turn it off. */
  html?: boolean;
}) {
  /* Everything is read from `props` where it is drawn: a reply that streams into
   * the same text view grows through these bindings, not through a new element. */
  const leading = () => LEADING_HEADING.test(props.text);
  return (
    <TextView
      testID={props.testID}
      markdown={props.breaks ? promptMarkdown(props.text) : props.text}
      options={{ streaming: props.streaming ?? false, html: props.html ?? true }}
      styles={markdownStyles()}
      classes={MARKDOWN_CLASSES}
      selectable
      links="report"
      streamingCaret={props.streaming ? <StreamingCaret /> : undefined}
      onLinkPress={(event) => openMarkdownLink(event.url)}
      onImagePress={(event) => openImagePreview(event.image.src)}
      codeBlockActions={[{ id: "copy", label: t("markdown.copyCode") }]}
      style={{
        width: "100%",
        minWidth: 0,
        marginTop: leading() ? -HEADING_MARGIN_TOP : 0,
      }}
    />
  );
}
