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
 * nexo does not: context chips, citations, skill inline markdown, mermaid
 * diagrams, and a task list that writes its new state back to the message.
 * Clickable file links (`file://`, relative and absolute paths, optional `#L` /
 * `:line` targets) open in the app's file preview panel via the daemon, with
 * desktop-local OS open/reveal actions alongside.
 */

import { t } from "nsh/i18n";
import { effect, Image, openUrl, signal, Text, View } from "nsh";
import type { PixelSize } from "nsh";
import { TextView } from "nsh/base";
import type {
  TextViewClasses,
  TextViewContextMenuSelectEvent,
  TextViewImage,
  TextViewMenuItem,
  TextViewStyles,
} from "nsh/base";
import { activeEnvironmentId, commandsForThread, connection } from "./appModel";
import { openMarkdownFilePreview } from "./filePreview";
import { canOpenLocally, openLocalFile, revealFileLabel, revealLocalFile } from "./localFileActions";
import {
  ensureMarkdownImage,
  localImageTarget,
  markdownImageEntry,
  markdownImageFailure,
  readFailure,
} from "./markdownImages";
import { parseMarkdownLink } from "./markdownLinks";
import { activeThreadId } from "./threads";
import { showToast } from "./toasts";
import { palette, withAlpha } from "./theme";
import { openImagePreview } from "./transcriptImages";
import { tip } from "./ui";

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

/** The frame a picture sits in: `rounded-lg border`, with the palette's border
 * colour. Painted here rather than by the text view, because the app draws its
 * images itself (a local one is not a URL the text view could load). */
const IMAGE_RADIUS = 8;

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

/** Routes a pressed Markdown link: web / mailto / tel URLs open externally via
 * `openUrl`; clickable file links (`file://`, relative and absolute paths with
 * optional `#L` / `:line` targets) open in the in-app file preview panel. */
function openMarkdownLink(url: string, baseDir?: string | null): void {
  const parsed = parseMarkdownLink(url, baseDir);
  if (parsed.kind === "external") {
    void openUrl(parsed.url).catch(() => {
      /* No app handles it, or the window is offline: the link stays a link. */
    });
    return;
  }
  if (parsed.kind === "file") {
    openMarkdownFilePreview(parsed);
  }
}

/** Resolves a right-clicked file link through the active thread's daemon and
 * runs the local desktop action (open in default app or reveal in file manager). */
function runLocalFileMenuAction(
  action: "openExternal" | "revealFile",
  url: string,
  baseDir?: string | null,
): void {
  const parsed = parseMarkdownLink(url, baseDir);
  if (parsed.kind !== "file") return;
  const threadId = activeThreadId();
  if (threadId === null) {
    showToast({ kind: "warning", message: t("filePreview.noThread") });
    return;
  }
  const commands = commandsForThread(threadId);
  if (commands === null) {
    showToast({ kind: "error", message: t("environment.isDisconnected") });
    return;
  }
  void commands
    .readFile(threadId, parsed.path)
    .then((file) => (action === "openExternal" ? openLocalFile(file.path) : revealLocalFile(file.path)))
    .catch((error: unknown) => {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });
}

function handleMarkdownContextMenu(
  event: TextViewContextMenuSelectEvent,
  baseDir?: string | null,
): void {
  if ((event.id === "openExternal" || event.id === "revealFile") && event.url) {
    runLocalFileMenuAction(event.id, event.url, baseDir);
  }
}

function markdownContextMenu(): TextViewMenuItem[] {
  const items: TextViewMenuItem[] = [{ id: "openLink" }];
  if (canOpenLocally(activeEnvironmentId())) {
    items.push(
      { id: "openExternal", label: t("filePreview.openExternal"), linkSchemes: ["file", "path"] },
      { id: "revealFile", label: revealFileLabel(), linkSchemes: ["file", "path"] },
    );
  }
  items.push({ id: "copyLink" });
  return items;
}

/** An ATX heading at the top of the text: the text view gives every heading room
 * above it, and T3 Code's `.chat-markdown > :first-child { margin-top: 0 }` takes
 * that room back when the heading is the turn's first block. */
const LEADING_HEADING = /^ {0,3}#{1,6} /;

/** The size already measured for `src`, or `null` while it is still being read. */
function measuredSize(
  measured: { src: string; size: PixelSize } | null,
  src: string | null,
): PixelSize | null {
  return measured !== null && measured.src === src ? measured.size : null;
}

/** One picture of a reply, drawn where the text view puts it.
 *
 * The text view's own rendering loads a destination as a URL, and a reply from an
 * agent writes a screenshot's path on this machine, which is not one the view may
 * load (see `markdownImages`): the daemon answers those bytes, and this draws them
 * from a `data:` URI. A destination that is a URL, an `asset:/` file or a `data:`
 * URI is the view's to load, and this only gives it the size the text view would
 * have given it — its natural size, at most as wide as the text.
 *
 * A picture whose bytes are not here yet takes no room, as the text view's own
 * does while it reads an image's header; one that cannot be read leaves its alt
 * text, which is also the text view's fallback. A size written into the Markdown
 * itself (`<img width>`, not `![alt](src)`) is not carried: a reply's pictures are
 * screenshots, and their own size is the size they read at. */
function MarkdownImage(props: { image: TextViewImage }) {
  const image = () => props.image;
  const target = () => localImageTarget(image().src);
  const entry = () => {
    const at = target();
    return at === null ? null : markdownImageEntry(at.key);
  };
  const source = () => {
    const at = target();
    return at === null ? image().src : entry()?.source ?? null;
  };
  /* A path is read through the daemon; reading the connection too is what retries
   * a picture of a thread that was opened while its daemon was still connecting. */
  effect(() => {
    const at = target();
    if (at === null || connection() === "disconnected") return;
    ensureMarkdownImage(at);
  });
  /* A source the view loads itself is measured here once, from its header: the
   * text view sizes a picture before it draws it, so the reply does not resize
   * under the reader when the picture lands. A local one arrives with its size. */
  const measured = signal<{ src: string; size: PixelSize } | null>(null);
  const unreadable = signal<{ src: string; message: string } | null>(null);
  const size = (): PixelSize | null => {
    const current = entry();
    if (current !== null && current.width !== null && current.height !== null) {
      return { width: current.width, height: current.height };
    }
    return measuredSize(measured(), source());
  };
  effect(() => {
    const src = source();
    if (src === null || size() !== null) return;
    let live = true;
    void Image.getSize(src).then(
      (size) => { if (live) measured.set({ src, size }); },
      (error: unknown) => { if (live) unreadable.set({ src, message: readFailure(error) }); },
    );
    return () => { live = false; };
  });
  const failure = () => {
    const at = target();
    const unread = unreadable();
    // A picture whose bytes arrived but do not decode is unreadable too.
    if (unread !== null && unread.src === source()) return unread.message;
    if (at !== null) return entry() !== null ? null : markdownImageFailure(at.key);
    return null;
  };
  const width = () => size()?.width ?? 0;
  const ratio = () => {
    const current = size();
    return current !== null && current.height > 0 ? current.width / current.height : 1;
  };
  const alt = () => (image().alt ?? "").trim();
  return (
    <If when={failure() !== null} else={
      <If when={size() !== null} else={<View style={{ width: 0, height: 0 }} />}>
        <View
          testID="markdown-image"
          style={{
            width: width(),
            maxWidth: "100%",
            aspectRatio: ratio(),
            borderRadius: IMAGE_RADIUS,
            borderWidth: 1,
            borderColor: palette.border,
            backgroundColor: palette.accent,
            overflow: "hidden",
            cursor: "zoom-in",
          }}
        >
          <Image
            src={source() ?? ""}
            onError={() => {
              const src = source();
              if (src !== null) unreadable.set({ src, message: t("transcript.image.failed") });
            }}
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        </View>
      </If>
    }>
      <If when={alt() !== ""} else={<View style={{ width: 0, height: 0 }} />}>
        <Text
          tooltip={failure() === null ? undefined : tip(`${t("transcript.image.failed")} · ${failure()}`)}
          style={{ color: palette.mutedForeground }}
        >
          {alt()}
        </Text>
      </If>
    </If>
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
  /** Optional directory for resolving relative file links (used when previewing
   * a Markdown file so sibling links resolve beside that file). */
  baseDir?: string | null;
}) {
  /* Everything is read from `props` where it is drawn: a reply that streams into
   * the same text view grows through these bindings, not through a new element. */
  const leading = () => LEADING_HEADING.test(props.text);
  /* A path in a reply is not a URL the view can load; the module that keeps those
   * pictures answers a press with the bytes it read (see `markdownImages`). */
  const pressImage = (event: { image: TextViewImage }): void => {
    const at = localImageTarget(event.image.src);
    if (at === null) {
      openImagePreview(event.image.src);
      return;
    }
    const entry = markdownImageEntry(at.key);
    if (entry !== null) {
      /* The daemon read its header, so its size is known: hand it to the lightbox
       * so the frame is right before the enlarged copy decodes. */
      const size = entry.width !== null && entry.height !== null
        ? { width: entry.width, height: entry.height }
        : undefined;
      openImagePreview(entry.source, size);
      return;
    }
    // A press on a picture that is not here asks again: the first read may have
    // run before the agent wrote the file.
    ensureMarkdownImage(at);
  };
  return (
    <TextView
      testID={props.testID}
      markdown={props.text}
      options={{
        streaming: props.streaming ?? false,
        html: props.html ?? true,
        preserveLineBreaks: props.breaks === true,
      }}
      styles={markdownStyles()}
      classes={MARKDOWN_CLASSES}
      selectable
      links="report"
      contextMenu={markdownContextMenu()}
      renderImage={(image) => <MarkdownImage image={image} />}
      onLinkPress={(event) => openMarkdownLink(event.url, props.baseDir)}
      onContextMenuSelect={(event) => handleMarkdownContextMenu(event, props.baseDir)}
      onImagePress={pressImage}
      codeBlockActions={[{ id: "copy", label: t("markdown.copyCode") }]}
      style={{
        width: "100%",
        minWidth: 0,
        marginTop: leading() ? -HEADING_MARGIN_TOP : 0,
      }}
    />
  );
}
