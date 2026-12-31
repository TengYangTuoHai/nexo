/** In-app preview panel for files opened from clickable Markdown links.
 *
 * Renders across desktop (right workspace panel) and mobile (native NavStack
 * page with `hideHeader`):
 * - Code / plain text: read-only syntax-highlighted `Editor` with line numbers,
 *   target-line decoration and automatic centering on `#L` / `:line` targets.
 * - Markdown (`.md`, `.markdown`, `.mdx`): rendered `MarkdownBody` by default
 *   (or source mode when a line target is requested), with a Preview / Source toggle.
 * - Images: inline preview with click-to-enlarge lightbox.
 * - Binary files & directories: metadata card with actions.
 *
 * Desktop sessions on the local environment additionally offer "Open in default
 * app" and "Reveal in Finder / Explorer / File Manager" through `localFileActions`.
 */

import { Clipboard, Image, Scroll, Text, View, cleanup, computed, effect, linkedSignal, signal } from "nsh";
import { Editor } from "nsh/base";
import type { EditorDecoration, EditorRef } from "nsh/base";
import { t } from "nsh/i18n";
import {
  activeFilePreviewTarget,
  clampLineRange,
  createFilePreviewState,
  fileBasename,
  fileDirectory,
  formatFileBytes,
  formatLineRange,
  isMarkdownFilePath,
} from "./filePreview";
import { canOpenLocally, openLocalFile, revealFileLabel, revealLocalFile } from "./localFileActions";
import { MarkdownBody } from "./markdownView";
import { android, mobile } from "./platform";
import { m3, palette, withAlpha } from "./theme";
import { showToast } from "./toasts";
import { openImagePreview } from "./transcriptImages";
import { Button, Icon, IconButton, MONO_FONT, WorkingSpinner, tip } from "./ui";
import checkIcon from "../assets/icons/check.svg";
import codeIcon from "../assets/icons/dsh-code.svg";
import copyIcon from "../assets/icons/copy.svg";
import externalLinkIcon from "../assets/icons/external-link.svg";
import eyeIcon from "../assets/icons/eye.svg";
import fileTextIcon from "../assets/icons/file-text.svg";
import folderIcon from "../assets/icons/folder.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import closeIcon from "../assets/icons/x.svg";

const CODE_LINE_HEIGHT = 20;
const COPY_FLASH_MS = 1500;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;

export function FilePreviewPanel(props: {
  close?: () => void;
  headerHeight?: number;
  hideHeader?: boolean;
}) {
  const target = () => activeFilePreviewTarget();
  const { state, refresh } = createFilePreviewState(target);
  /* Choose Preview vs Source automatically whenever a new link click lands:
   * a Markdown link with a line target (`#L10`) opens straight into Source so
   * the referenced line is visible; one without a line opens rendered. */
  const markdownMode = linkedSignal<"preview" | "source">(() => {
    const current = target();
    void current?.seq;
    return current !== null && current.line !== null ? "source" : "preview";
  });
  const copied = signal(false);
  const revealTick = signal(0);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let editorRef: EditorRef | null = null;

  cleanup(() => {
    if (copyTimer !== undefined) clearTimeout(copyTimer);
  });

  const readyFile = () => {
    const current = state();
    return current.status === "ready" ? current.file : null;
  };

  const resolvedPath = () => readyFile()?.path ?? target()?.rawPath ?? "";
  const displayPath = () => readyFile()?.displayPath ?? resolvedPath();
  const title = () => {
    const path = resolvedPath();
    return path === "" ? t("filePreview.title") : fileBasename(path);
  };
  const isMarkdown = () => {
    const file = readyFile();
    return file !== null && file.kind === "text" && isMarkdownFilePath(file.path);
  };
  const lineBadge = () => {
    const current = target();
    return current === null ? "" : formatLineRange(current);
  };
  const localActionsAvailable = () => {
    const current = target();
    const file = readyFile();
    return current !== null && file !== null && canOpenLocally(current.environmentId);
  };

  const lineRange = computed(() => {
    const file = readyFile();
    const current = target();
    if (file === null || file.kind !== "text" || file.text === null || current === null) return null;
    return clampLineRange(file.text, current);
  });

  const decorations = computed<EditorDecoration[]>(() => {
    const file = readyFile();
    const range = lineRange();
    if (file === null || file.kind !== "text" || file.text === null || range === null) return [];
    const lines = file.text.split("\n");
    const endColumn = (lines[range.endLine] ?? "").length;
    return [
      {
        range: {
          start: { line: range.startLine, column: 0 },
          end: { line: range.endLine, column: endColumn },
        },
        lineStyle: { backgroundColor: withAlpha(palette.primary, 0.14) },
        gutter: {
          placement: "lines",
          style: { backgroundColor: palette.primary },
        },
      },
    ];
  });

  /* Center the referenced line once the file loads, when a new click arrives,
   * or when the user taps the line pill / switches from Markdown preview to source. */
  effect(() => {
    revealTick();
    const current = target();
    const file = readyFile();
    const range = lineRange();
    const inSource = !isMarkdown() || markdownMode() === "source";
    if (current === null || file === null || range === null || !inSource) return;
    // Also depend on `current.seq` so re-clicking the same link re-centers the line.
    void current.seq;
    const node = editorRef;
    if (node === null) return;
    node.revealPosition({ line: range.startLine, column: range.column }, true);
  });

  const copyPath = () => {
    const path = resolvedPath();
    if (path === "") return;
    void Clipboard.writeText(path).catch(() => {});
    copied.set(true);
    if (copyTimer !== undefined) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.set(false);
      copyTimer = undefined;
    }, COPY_FLASH_MS);
  };

  const openExternal = () => {
    const path = readyFile()?.path;
    if (!path) return;
    void openLocalFile(path).catch((error: unknown) => {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : t("filePreview.openFailed"),
      });
    });
  };

  const revealExternal = () => {
    const path = readyFile()?.path;
    if (!path) return;
    void revealLocalFile(path).catch((error: unknown) => {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : t("filePreview.revealFailed"),
      });
    });
  };

  const jumpToTargetLine = () => {
    if (isMarkdown() && markdownMode() !== "source") {
      markdownMode.set("source");
    }
    revealTick.update((tick) => tick + 1);
  };

  const toggleMarkdownMode = () => {
    const next = markdownMode() === "preview" ? "source" : "preview";
    markdownMode.set(next);
    if (next === "source") revealTick.update((tick) => tick + 1);
  };

  const surfaceBg = () => (android ? m3.surface : palette.card);
  const borderColor = () => (android ? m3.outlineVariant : palette.border);
  const foreground = () => (android ? m3.onSurface : palette.foreground);
  const muted = () => (android ? m3.onSurfaceVariant : palette.mutedForeground);

  const actionButtons = () => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <If when={isMarkdown()}>
        <IconButton
          testID="file-preview-toggle-markdown"
          src={markdownMode() === "preview" ? codeIcon : eyeIcon}
          label={markdownMode() === "preview" ? t("filePreview.showSource") : t("filePreview.showRendered")}
          large={mobile}
          onPress={toggleMarkdownMode}
        />
      </If>
      <If when={resolvedPath() !== ""}>
        <IconButton
          testID="file-preview-copy-path"
          src={copied() ? checkIcon : copyIcon}
          tint={copied() ? palette.success : undefined}
          label={copied() ? t("filePreview.copiedPath") : t("filePreview.copyPath")}
          large={mobile}
          onPress={copyPath}
        />
      </If>
      <If when={localActionsAvailable()}>
        <IconButton
          testID="file-preview-reveal"
          src={folderIcon}
          label={revealFileLabel()}
          onPress={revealExternal}
        />
        <IconButton
          testID="file-preview-open-external"
          src={externalLinkIcon}
          label={t("filePreview.openExternal")}
          onPress={openExternal}
        />
      </If>
      <IconButton
        testID="file-preview-refresh"
        src={refreshIcon}
        label={t("filePreview.refresh")}
        large={mobile}
        onPress={refresh}
      />
      <If when={props.close !== undefined}>
        <IconButton
          testID="file-preview-close"
          src={closeIcon}
          label={t("common.close")}
          onPress={() => props.close?.()}
        />
      </If>
    </View>
  );

  return (
    <View
      testID="file-preview-panel"
      style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: surfaceBg() }}
    >
      <If when={!props.hideHeader}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: props.headerHeight ?? 48,
            paddingLeft: 14,
            paddingRight: 10,
            borderBottomWidth: 1,
            borderBottomColor: borderColor(),
          }}
        >
          <Icon
            src={readyFile()?.kind === "directory" ? folderIcon : fileTextIcon}
            size={15}
            tint={palette.iconMuted}
          />
          <Text
            testID="file-preview-title"
            tooltip={tip(resolvedPath())}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 14,
              fontWeight: "600",
              color: foreground(),
              numberOfLines: 1,
              textOverflow: "ellipsis-middle",
            }}
          >
            {title()}
          </Text>
          {actionButtons()}
        </View>
      </If>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 14,
          paddingVertical: props.hideHeader ? 6 : 8,
          borderBottomWidth: 1,
          borderBottomColor: borderColor(),
        }}
      >
        <Text
          testID="file-preview-path"
          tooltip={tip(resolvedPath())}
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: MONO_FONT,
            fontSize: 12,
            color: muted(),
            numberOfLines: 1,
            textOverflow: "ellipsis-middle",
          }}
        >
          {displayPath()}
        </Text>
        <If when={lineBadge() !== ""}>
          <View
            testID="file-preview-line-badge"
            role="button"
            focusable
            accessibilityLabel={t("filePreview.jumpToLine", { range: lineBadge() })}
            tooltip={tip(t("filePreview.jumpToLine", { range: lineBadge() }))}
            onPress={jumpToTargetLine}
            hoverStyle={{ backgroundColor: palette.accent }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: borderColor(),
              backgroundColor: palette.muted,
              cursor: "pointer",
            }}
          >
            <Text
              style={{
                fontFamily: MONO_FONT,
                fontSize: 11,
                fontWeight: "500",
                color: palette.primary,
                fontVariant: ["tabular-nums"],
              }}
            >
              {lineBadge()}
            </Text>
          </View>
        </If>
        <If when={readyFile() !== null && readyFile()!.kind !== "directory"}>
          <Text
            testID="file-preview-size"
            style={{
              fontSize: 11,
              color: muted(),
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {formatFileBytes(readyFile()!.bytes)}
          </Text>
        </If>
        <If when={props.hideHeader === true}>
          {actionButtons()}
        </If>
      </View>

      <If when={state().status === "loading"}>
        <View
          testID="file-preview-loading"
          style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 }}
        >
          <WorkingSpinner size={18} tint={muted()} />
          <Text style={{ fontSize: 13, color: muted() }}>{t("filePreview.loading")}</Text>
        </View>
      </If>

      <If when={state().status === "error"}>
        <View
          testID="file-preview-error"
          style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 }}
        >
          <Text style={{ fontSize: 13, color: palette.errorForeground, textAlign: "center" }}>
            {state().status === "error" ? (state() as { status: "error"; message: string }).message : ""}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Button
              testID="file-preview-retry"
              size="sm"
              variant="secondary"
              label={t("common.retry")}
              onPress={refresh}
            />
            <If when={resolvedPath() !== ""}>
              <Button
                size="sm"
                variant="ghost"
                label={copied() ? t("filePreview.copiedPath") : t("filePreview.copyPath")}
                onPress={copyPath}
              />
            </If>
          </View>
        </View>
      </If>

      <If when={readyFile() !== null}>
        <If when={readyFile()?.truncated === true}>
          <View
            testID="file-preview-truncated"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderBottomColor: borderColor(),
              backgroundColor: palette.muted,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12, color: muted() }}>
              {t("filePreview.truncated", {
                shown: formatFileBytes(MAX_TEXT_PREVIEW_BYTES),
                total: formatFileBytes(readyFile()?.bytes ?? 0),
              })}
            </Text>
            <If when={localActionsAvailable()}>
              <Button
                size="sm"
                variant="outline"
                label={t("filePreview.openExternal")}
                onPress={openExternal}
              />
            </If>
          </View>
        </If>

        <If when={readyFile()?.kind === "text" && isMarkdown() && markdownMode() === "preview"}>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <View testID="file-preview-markdown" style={{ padding: 16 }}>
              <MarkdownBody
                text={readyFile()?.text ?? ""}
                baseDir={fileDirectory(readyFile()?.path ?? "")}
              />
            </View>
          </Scroll>
        </If>

        <If when={readyFile()?.kind === "text" && (!isMarkdown() || markdownMode() === "source")}>
          <Editor
            ref={(node) => {
              editorRef = node;
              const range = lineRange();
              if (range !== null) {
                node.revealPosition({ line: range.startLine, column: range.column }, true);
              }
            }}
            testID="file-preview-editor"
            value={readyFile()?.text ?? ""}
            language={fileBasename(readyFile()?.path ?? "")}
            readOnly
            lineNumbers
            softWrap
            folding
            activeLine={false}
            fontFamily={MONO_FONT}
            fontSize={12}
            lineHeight={CODE_LINE_HEIGHT}
            decorations={decorations()}
            accessibilityLabel={title()}
            styles={{
              gutter: { backgroundColor: palette.codeBackground },
              lineNumber: { color: palette.mutedForeground },
              activeLineNumber: { color: palette.mutedForeground },
              content: { backgroundColor: palette.codeBackground },
              line: { color: palette.foreground },
            }}
            style={{ flex: 1, minHeight: 0, backgroundColor: palette.codeBackground }}
          />
        </If>

        <If when={readyFile()?.kind === "image"}>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <View
              testID="file-preview-image"
              style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 12 }}
            >
              <View
                role="button"
                focusable
                accessibilityLabel={t("filePreview.openImage")}
                onPress={() => {
                  const file = readyFile();
                  if (file === null || file.data === null) return;
                  const src = `data:${file.mimeType};base64,${file.data}`;
                  const size =
                    file.width !== null && file.height !== null
                      ? { width: file.width, height: file.height }
                      : undefined;
                  openImagePreview(src, size);
                }}
                style={{
                  maxWidth: "100%",
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: borderColor(),
                  backgroundColor: palette.accent,
                  overflow: "hidden",
                  cursor: "zoom-in",
                }}
              >
                <Image
                  src={`data:${readyFile()?.mimeType ?? "image/png"};base64,${readyFile()?.data ?? ""}`}
                  style={{
                    width: readyFile()?.width ?? 360,
                    maxWidth: "100%",
                    aspectRatio:
                      readyFile()?.width && readyFile()?.height
                        ? readyFile()!.width! / readyFile()!.height!
                        : 1,
                    objectFit: "contain",
                  }}
                />
              </View>
              <If when={readyFile()?.width !== null && readyFile()?.height !== null}>
                <Text style={{ fontSize: 12, color: muted(), fontVariant: ["tabular-nums"] }}>
                  {readyFile()?.width} × {readyFile()?.height} · {formatFileBytes(readyFile()?.bytes ?? 0)}
                </Text>
              </If>
            </View>
          </Scroll>
        </If>

        <If when={readyFile()?.kind === "binary" || readyFile()?.kind === "directory"}>
          <View
            testID="file-preview-non-text"
            style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}
          >
            <Icon
              src={readyFile()?.kind === "directory" ? folderIcon : fileTextIcon}
              size={32}
              tint={palette.iconMuted}
            />
            <Text style={{ fontSize: 15, fontWeight: "600", color: foreground() }}>
              {readyFile()?.kind === "directory"
                ? t("filePreview.directoryTitle")
                : t("filePreview.binaryTitle")}
            </Text>
            <Text style={{ fontSize: 13, color: muted(), textAlign: "center" }}>
              {readyFile()?.kind === "directory"
                ? t("filePreview.directoryHint")
                : t("filePreview.binaryHint")}
            </Text>
            <Text
              style={{
                fontFamily: MONO_FONT,
                fontSize: 12,
                color: muted(),
                textAlign: "center",
              }}
            >
              {readyFile()?.path ?? ""}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, paddingTop: 6 }}>
              <If when={localActionsAvailable()}>
                <Button
                  testID="file-preview-open-external-cta"
                  variant="primary"
                  size="sm"
                  icon={externalLinkIcon}
                  label={t("filePreview.openExternal")}
                  onPress={openExternal}
                />
                <Button
                  testID="file-preview-reveal-cta"
                  variant="outline"
                  size="sm"
                  icon={folderIcon}
                  label={revealFileLabel()}
                  onPress={revealExternal}
                />
              </If>
              <Button
                variant="secondary"
                size="sm"
                icon={copied() ? checkIcon : copyIcon}
                label={copied() ? t("filePreview.copiedPath") : t("filePreview.copyPath")}
                onPress={copyPath}
              />
            </View>
          </View>
        </If>
      </If>
    </View>
  );
}
