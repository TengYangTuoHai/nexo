/** Screenshots and measures the markdown probe. Run with
 * `nsh test tests/markdown-probe.test.tsx --target macos --display 2`. */
import { open, test } from "nsh/test";

test("markdown probe", async () => {
  const app = await open("./support/markdown-probe.tsx", { platform: "macos", width: 760, height: 1100 });
  await app.waitFor("id:probe");
  await app.wait(600);
  await app.screenshot("shots/md-probe.png");
  await app.hover("text:link >> nth=0");
  await app.wait(400);
  await app.screenshot("shots/md-probe-hover.png");
  await app.press("text:link >> nth=0");
  await app.wait(300);
  console.log("opened", JSON.stringify(app.openedUrls()));
  console.log(JSON.stringify(app.spanStyle("text:Heading one >> nth=0")));
  console.log(JSON.stringify(app.spanStyle("text:inline code >> nth=0")));
  console.log(JSON.stringify(app.spanStyle("text:link >> nth=0")));
  console.log(JSON.stringify(app.spanStyle("text:first item >> nth=0")));
  console.log(JSON.stringify(app.spanStyle("text:fn main >> nth=0")));
});
