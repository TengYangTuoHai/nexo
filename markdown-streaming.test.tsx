/** Run through scripts/test.sh with --target macos --display 2 for native screenshots. */
import { expect, open, test } from "nsh/test";

async function launch() {
  const app = await open("./spike/markdown-streaming.tsx", {
    platform: "macos", width: 1000, height: 820, colorScheme: "dark",
  });
  await app.waitFor("text:Keep this open");
  return app;
}

const DISCLOSURE = "text:Disclosure state survives incoming tokens.";
const CODE = 'text:const stable = "completed code block";';

test("streaming and settling preserve the Markdown blocks of the same message", async () => {
  const app = await launch();
  await app.press("text:Keep this open");
  expect(app.shows(DISCLOSURE)).toBe(true);

  for (let token = 1; token <= 20; token++) {
    await app.press("id:append");
    expect(app.shows(DISCLOSURE)).toBe(true);
    expect(app.shows(CODE)).toBe(true);
    expect(app.shows("text:Table")).toBe(true);
  }
  expect(app.shows(`text:Incoming tokens: ${Array.from({ length: 21 }, (_, index) => index).join(" ")}`)).toBe(true);
  await app.screenshot("shots/markdown-streaming-dark.png");
  await app.hover(CODE);
  await app.press("label:Copy code");
  expect(app.clipboard()).toContain('const stable = "completed code block";');

  await app.press("id:settle");
  expect(app.shows(DISCLOSURE)).toBe(true);
  expect(app.count("label:Copy message")).toBe(1);
  await app.setColorScheme("light");
  expect(app.shows(CODE)).toBe(true);
  expect(app.shows("text:Table")).toBe(true);
  if (!app.shows(DISCLOSURE)) await app.press("text:Keep this open");
  expect(app.shows(DISCLOSURE)).toBe(true);
  await app.screenshot("shots/markdown-streaming-light.png");
});

test("settling reads unfinished syntax literally without losing completed block state", async () => {
  const app = await launch();
  await app.press("text:Keep this open");
  await app.press("id:unfinished");
  expect(app.shows(DISCLOSURE)).toBe(true);
  expect(app.shows("text:Unfinished emphasis")).toBe(true);
  expect(app.spanStyle("text:Unfinished emphasis").fontWeight).toBe(700);

  await app.press("id:settle");
  expect(app.shows(DISCLOSURE)).toBe(true);
  expect(app.shows("text:**Unfinished emphasis")).toBe(true);
  expect(app.spanStyle("text:**Unfinished emphasis").fontWeight).toBe(400);
});

test("a recycled cell starts a fresh message and empty replies keep their fallback", async () => {
  const app = await launch();
  await app.press("text:Keep this open");
  expect(app.shows(DISCLOSURE)).toBe(true);
  await app.press("id:replace");
  expect(app.shows(DISCLOSURE)).toBe(false);
  expect(app.shows("text:New message")).toBe(true);
  await app.press("id:empty");
  expect(app.shows("text:(empty response)")).toBe(true);
  expect(app.shows("text:Keep this open")).toBe(false);
});
