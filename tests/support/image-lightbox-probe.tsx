/** The transcript image lightbox alone over a known picture: its frame, its
 * picture and its press targets, at whatever size the test opens it. Opened
 * from `tests/image-lightbox-ui.test.tsx`.
 *
 * The 128×128 app mark, passed with its own size: a transcript box that has
 * already drawn the picture hands that size to the lightbox (from its load, or
 * the daemon's header), and the headless runner never fires a load, so the size
 * is given here the way the app would already know it by the time it opens. A
 * square picture makes a fit that keeps its ratio easy to check at any frame,
 * and an asset a real host paints in the screenshot. */
import { mount, View } from "nsh";
import { openImagePreview, TranscriptImageLightbox } from "../../src/transcriptImages";
import nexoIcon from "../../assets/nexo-icon.png";
import { palette, restoreThemeAppearance } from "../../src/theme";

void restoreThemeAppearance();

openImagePreview(nexoIcon.url, nexoIcon.size);

mount(() => (
  <View style={{ flex: 1, backgroundColor: palette.background }}>
    <TranscriptImageLightbox />
  </View>
));
