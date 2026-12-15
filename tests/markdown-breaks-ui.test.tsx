/** A prompt keeps its newlines. The parser decides this (`preserveLineBreaks` in
 * `src/markdownView.tsx`), so the proof is the height of the paragraph it draws:
 * three prose lines that fit one line at this width. */
import { expect, open, test } from "nsh/test";

/** `BODY_LINE_HEIGHT` of the prose the text view is given, and the room a height
 * read back from the layout may keep from it. */
const LINE = 22.75;
const TOLERANCE = 1;

test("a prompt's newlines are line breaks, and a reply's are not", async () => {
  const app = await open("./support/markdown-breaks-fixture.tsx", { platform: "macos", width: 480, height: 400 });
  await app.waitFor("id:probe-flow-text");
  await app.wait(400);

  const flowed = app.layout("id:probe-flow-text");
  const broken = app.layout("id:probe-breaks-text");
  expect(flowed).not.toBeNull();
  expect(broken).not.toBeNull();

  /* A reply flows: CommonMark joins the lone newline, and the paragraph is one
   * line tall. */
  expect(Math.abs((flowed?.height ?? 0) - LINE)).toBeLessThan(TOLERANCE);
  /* A prompt keeps them: three lines, with the hard break the two trailing
   * spaces used to give it. */
  expect(Math.abs((broken?.height ?? 0) - LINE * 3)).toBeLessThan(TOLERANCE);

  await app.screenshot("shots/markdown-breaks.png");
  app.dispose();
});
