/** User-message images, following dsh's MessageImage: a lone image keeps its
 * aspect ratio up to a 240pt long edge, several images become 64pt tiles, and
 * a press opens the image over the window. */

import { Clipboard, Image, safeAreaInsets, signal, Text, View, windowSize } from "nsh";
import type { Edges, Size } from "nsh";
import { t } from "nsh/i18n";
import { Dialog } from "nsh/base";
import { mobile } from "./platform";
import { Icon, tip } from "./ui";
import { Menu } from "nsh/desktop";
import xIcon from "../assets/icons/x.svg";
import { palette } from "./theme";

type ImageDimensions = { readonly width: number; readonly height: number };

const TILE_SIZE = 64;
const SINGLE_LONG_EDGE = 240;
const IMAGE_RADIUS = 16;

const imageRevision = signal(0);
const imageSizes = new Map<string, ImageDimensions>();
const imageErrors = new Set<string>();
const imageRetries = new Map<string, number>();
const previewImage = signal<string | null>(null);

function noteImageSize(src: string, dimensions: ImageDimensions): void {
  const current = imageSizes.get(src);
  if (current?.width === dimensions.width && current.height === dimensions.height) return;
  imageSizes.set(src, dimensions);
  imageRevision.update((revision) => revision + 1);
}

function noteImageError(src: string): void {
  if (imageErrors.has(src)) return;
  imageErrors.add(src);
  imageRevision.update((revision) => revision + 1);
}

function retryImage(src: string): void {
  imageErrors.delete(src);
  imageRetries.set(src, (imageRetries.get(src) ?? 0) + 1);
  imageRevision.update((revision) => revision + 1);
}

function imageDimensions(src: string): ImageDimensions | undefined {
  imageRevision();
  return imageSizes.get(src);
}

function imageFailed(src: string): boolean {
  imageRevision();
  return imageErrors.has(src);
}

function imageRetry(src: string): number {
  imageRevision();
  return imageRetries.get(src) ?? 0;
}

function imageLoaded(src: string): boolean {
  imageRevision();
  return imageSizes.has(src);
}

/** dsh's `singleFit`: the 240pt box keeps the image's ratio within 0.25–4,
 * never upscales it, and anchors the crop where the content usually starts. */
function singleFit(dimensions: ImageDimensions | undefined): {
  width: number;
  height: number;
  objectPosition: string;
} {
  if (dimensions === undefined) {
    return { width: SINGLE_LONG_EDGE, height: SINGLE_LONG_EDGE, objectPosition: "center" };
  }
  const natural = dimensions.width / dimensions.height;
  const ratio = Math.min(4, Math.max(0.25, natural));
  const box = ratio >= 1
    ? { width: SINGLE_LONG_EDGE, height: SINGLE_LONG_EDGE / ratio }
    : { width: SINGLE_LONG_EDGE * ratio, height: SINGLE_LONG_EDGE };
  const scale = Math.min(1, dimensions.width / box.width, dimensions.height / box.height);
  return {
    width: Math.max(1, Math.round(box.width * scale)),
    height: Math.max(1, Math.round(box.height * scale)),
    objectPosition: natural < 0.25 ? "center top" : natural > 4 ? "left center" : "center",
  };
}

/** Opens the image over the window: the lightbox the user-message images use,
 * shared with the markdown images of the transcript. `size` is what the box
 * that opens it already knows the picture's natural size to be — from its own
 * load, or from the daemon's image header. The lightbox fits its frame to that
 * ratio at once instead of waiting for its copy of the bytes to decode; a cold
 * open falls back to the whole frame until a load corrects it. */
export function openImagePreview(src: string, size?: ImageDimensions): void {
  if (size !== undefined) noteImageSize(src, size);
  previewImage.set(src);
}

/** One picture in the transcript.
 *
 * `src` is `null` while the bytes are still being fetched — a tool result names its
 * image now, and the row asks for the bytes when it is drawn. `expected` is the
 * size the daemon read from the image header, so the box is already the right shape
 * when the picture lands instead of resizing under the reader. `failed` is a fetch
 * that failed, which the box offers to retry the same way it offers for a broken
 * image. */
export function MessageImage(props: {
  src: string | null;
  index: number;
  compact: boolean;
  prefix?: string;
  expected?: { width: number; height: number };
  failed?: boolean;
  onRetry?: () => void;
}) {
  const source = () => props.src ?? "";
  const failed = () => props.failed === true || (props.src !== null && imageFailed(props.src));
  const retry = () => {
    if (props.onRetry !== undefined) props.onRetry();
    else if (props.src !== null) retryImage(props.src);
  };
  /* The attempt count is read, never advanced, while drawing: it is only the key
   * that makes a retried image mount afresh. Advancing it belongs to a press. */
  const attempts = () => props.src === null ? 0 : imageRetry(props.src);
  const fit = () => props.compact ? null
    : singleFit(imageDimensions(source()) ?? props.expected);
  const width = () => props.compact ? TILE_SIZE : fit()!.width;
  const height = () => props.compact ? TILE_SIZE : fit()!.height;
  const open = () => {
    if (failed()) retry();
    else if (props.src !== null) openImagePreview(props.src, imageDimensions(source()) ?? props.expected);
  };
  const contextMenu = (pagePosition: { x: number; y: number }) => {
    if (failed() || props.src === null) return;
    const src = props.src;
    void Menu.popup([
      { label: t("transcript.image.open"), onSelect: () => openImagePreview(src) },
      { label: t("transcript.image.copy"), onSelect: () => { void Clipboard.writeImage(src).catch(() => {}); } },
    ], pagePosition);
  };
  return (
    <View
      testID={`${props.prefix ?? "turn"}-image-${props.index}`}
      accessibilityLabel={failed() ? t("transcript.image.failed") : t("transcript.image.open")}
      tooltip={tip(failed() ? t("transcript.image.retry") : t("transcript.image.open"))}
      onPress={open}
      onContextMenu={(event) => contextMenu(event.pagePosition)}
      style={{
        width: width(),
        height: height(),
        minWidth: props.compact ? TILE_SIZE : 44,
        minHeight: props.compact ? TILE_SIZE : 44,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderWidth: 0.5,
        borderColor: palette.border,
        borderRadius: IMAGE_RADIUS,
        backgroundColor: palette.accent,
        cursor: failed() ? "pointer" : "zoom-in",
        position: "relative",
      }}
    >
      <If when={failed()}>
        <Text style={{ color: palette.mutedForeground, fontSize: 12, lineHeight: 16, textAlign: "center" }}>
          {t("transcript.image.retry")}
        </Text>
      </If>
      <If when={!failed()}>
        <If when={props.src !== null}>
          <Each of={[source()]} key={() => `${source()}:${attempts()}`}>
            {(src) => (
              <Image
                src={src()}
                onLoad={(event) => noteImageSize(src(), event.size)}
                onError={() => noteImageError(src())}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  objectPosition: fit()?.objectPosition ?? "center",
                }}
              />
            )}
          </Each>
        </If>
        <If when={!imageLoaded(source())}>
          <Text style={{
            position: "absolute",
            color: palette.mutedForeground,
            fontSize: 12,
            lineHeight: 16,
            textAlign: "center",
          }}>
            {t("transcript.image.loading")}
          </Text>
        </If>
      </If>
    </View>
  );
}

/** The space the lightbox keeps between the window's edge and the picture: a
 * phone's safe area plus a small breath, a desktop's 32pt frame. */
function lightboxMargins(insets: Edges): Edges {
  return mobile
    ? {
        top: Math.max(16, insets.top + 8),
        right: 12,
        bottom: Math.max(16, insets.bottom + 8),
        left: 12,
      }
    : { top: 32, right: 32, bottom: 32, left: 32 };
}

/** The picture's frame: its own ratio held, as large as `available` allows. An
 * enlarged picture is the point of the lightbox, so a small one grows to the
 * frame instead of sitting at its natural size in the middle of it. */
function lightboxFit(src: string, available: Size): Size {
  const dimensions = imageDimensions(src);
  if (dimensions === undefined) return available;
  const scale = Math.min(available.width / dimensions.width, available.height / dimensions.height);
  return {
    width: Math.max(1, Math.round(dimensions.width * scale)),
    height: Math.max(1, Math.round(dimensions.height * scale)),
  };
}

export function TranscriptImageLightbox() {
  const insets = safeAreaInsets();
  /* The layer the picture sits in, measured rather than assumed: on Android a
   * dialog's content starts below the status bar, and a height read from the
   * window would then reach past its bottom. */
  const layer = signal<Size | null>(null);
  const close = () => previewImage.set(null);
  return (
    <If when={previewImage()}>{(src) => {
      const margins = lightboxMargins(insets());
      const window = windowSize();
      const box = layer() ?? { width: window.width, height: window.height };
      const available = {
        width: Math.max(1, box.width - margins.left - margins.right),
        height: Math.max(1, box.height - margins.top - margins.bottom),
      };
      const fit = lightboxFit(src(), available);
      return (
        <Dialog
          testID="image-lightbox"
          animation="fade"
          /* A full-screen picture, not UIKit's automatic form sheet: an iPad
           * would otherwise place the lightbox in a centred card. */
          presentation="fullScreen"
          android={{ statusBarTranslucent: true }}
          accessibilityLabel={t("transcript.image.preview")}
          backdropTestID="image-lightbox-backdrop"
          backdropStyle={{ backgroundColor: palette.scrim }}
          onOpenChange={(event) => { if (!event.open) close(); }}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
        >
          <View
            testID="image-lightbox-surface"
            /* Everything the picture does not cover is a way out: the scrim
             * around it, the letterbox beside it, and the safe areas. */
            onPress={close}
            onLayout={(event) => {
              const { width, height } = event.bounds.size;
              const current = layer();
              if (current?.width === width && current.height === height) return;
              layer.set({ width, height });
            }}
            style={{
              flex: 1,
              minHeight: 0,
              alignItems: "center",
              justifyContent: "center",
              paddingTop: margins.top,
              paddingRight: margins.right,
              paddingBottom: margins.bottom,
              paddingLeft: margins.left,
            }}
          >
            <View
              testID="image-lightbox-image"
              /* A press on the picture itself stays in the lightbox; presses
               * outside it are the surface's, and close. */
              onPress={() => {}}
              style={{ width: fit.width, height: fit.height }}
            >
              <Image
                src={src()}
                onLoad={(event) => noteImageSize(src(), event.size)}
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
              />
            </View>
            <View
              testID="image-lightbox-close"
              accessibilityLabel={t("common.close")}
              onPress={close}
              hoverStyle={{ backgroundColor: palette.accent }}
              style={{
                position: "absolute",
                top: margins.top + 10,
                right: margins.right + 10,
                width: mobile ? 40 : 32,
                height: mobile ? 40 : 32,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: mobile ? 20 : 8,
                backgroundColor: palette.scrim,
              }}
            >
              <Icon src={xIcon} size={16} tint={palette.foreground} />
            </View>
          </View>
        </Dialog>
      );
    }}</If>
  );
}
