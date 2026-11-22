/** User-message images, following dsh's MessageImage: a lone image keeps its
 * aspect ratio up to a 240pt long edge, several images become 64pt tiles, and
 * a press opens the image over the window. */

import { Clipboard, Image, signal, Text, View, windowSize } from "nsh";
import { t } from "nsh/i18n";
import { Dialog } from "nsh/base";
import { Menu } from "nsh/desktop";
import xIcon from "../assets/icons/x.svg";
import { palette } from "./theme";

type ImageDimensions = { readonly width: number; readonly height: number };

const TILE_SIZE = 64;
const SINGLE_LONG_EDGE = 240;
const IMAGE_GAP = 8;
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

function MessageImage(props: { src: string; index: number; compact: boolean }) {
  const failed = () => imageFailed(props.src);
  const retry = () => imageRetry(props.src);
  const fit = () => props.compact ? null : singleFit(imageDimensions(props.src));
  const width = () => props.compact ? TILE_SIZE : fit()!.width;
  const height = () => props.compact ? TILE_SIZE : fit()!.height;
  const open = () => {
    if (failed()) retryImage(props.src);
    else previewImage.set(props.src);
  };
  const contextMenu = (pagePosition: { x: number; y: number }) => {
    if (failed()) return;
    void Menu.popup([
      { label: t("transcript.image.open"), onSelect: () => previewImage.set(props.src) },
      { label: t("transcript.image.copy"), onSelect: () => { void Clipboard.writeImage(props.src).catch(() => {}); } },
    ], pagePosition);
  };
  return (
    <View
      testID={`turn-image-${props.index}`}
      accessibilityLabel={failed() ? t("transcript.image.failed") : t("transcript.image.open")}
      tooltip={failed() ? t("transcript.image.retry") : t("transcript.image.open")}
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
        <Each of={[props.src]} key={() => `${props.src}:${retry()}`}>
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
        <If when={!imageLoaded(props.src)}>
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

export function UserImageGallery(props: { images: readonly string[] }) {
  const compact = () => props.images.length > 1;
  return (
    <View
      testID="turn-images"
      style={{
        maxWidth: "100%",
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: IMAGE_GAP,
      }}
    >
      <Each of={props.images} key="index">
        {(src, index) => <MessageImage src={src()} index={index()} compact={compact()} />}
      </Each>
    </View>
  );
}

export function TranscriptImageLightbox() {
  return (
    <If when={previewImage()}>{(src) => (
      <Dialog
        testID="image-lightbox"
        animation="fade"
        accessibilityLabel={t("transcript.image.preview")}
        backdropTestID="image-lightbox-backdrop"
        backdropStyle={{ backgroundColor: palette.scrim }}
        onOpenChange={(event) => { if (!event.open) previewImage.set(null); }}
        style={{
          position: "absolute",
          top: 32,
          alignSelf: "center",
          width: Math.min(windowSize().width - 64, 1400),
          height: Math.min(windowSize().height - 64, 1000),
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Image src={src()} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
        <View
          testID="image-lightbox-close"
          accessibilityLabel={t("common.close")}
          onPress={() => previewImage.set(null)}
          hoverStyle={{ backgroundColor: palette.accent }}
          style={{
            position: "absolute",
            top: 10,
            right: 10,
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 8,
            backgroundColor: palette.scrim,
          }}
        >
          <Image src={xIcon} style={{ width: 16, height: 16, tintColor: palette.foreground }} />
        </View>
      </Dialog>
    )}</If>
  );
}
