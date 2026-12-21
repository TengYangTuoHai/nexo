import { expect, open, test } from "nsh/test";

/** Sending puts the phone's keyboard away, whether Return or the send button
 * dispatched the prompt; the desktop composer keeps its focus. */
test("a phone composer dismisses its keyboard after sending", async () => {
  const app = await open("./support/composer-keyboard-probe.tsx", {
    platform: "android",
    network: "live",
  });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  await app.waitFor("text:blurred");

  await app.type("id:composer-input", "Hide the keyboard after Return");
  await app.waitFor("text:focused");
  await app.submit("id:composer-input");
  await app.waitFor("text:blurred", { timeout: 15000 });

  await app.waitUntil(() => app.value("id:composer-input") === "", { timeout: 30000 });
  await app.type("id:composer-input", "Hide the keyboard after the button");
  await app.waitFor("text:focused");
  await app.press("id:composer-send");
  await app.waitFor("text:blurred", { timeout: 15000 });
}, 90_000);

test("a desktop composer keeps its focus after sending", async () => {
  const app = await open("./support/composer-keyboard-probe.tsx", {
    platform: "macos",
    network: "live",
  });
  await app.waitFor("id:composer-input", { timeout: 30000 });
  await app.type("id:composer-input", "Keep the keyboard focus");
  await app.waitFor("text:focused");
  await app.submit("id:composer-input");
  await app.waitUntil(() => app.value("id:composer-input") === "", { timeout: 30000 });
  expect(app.shows("text:focused")).toBe(true);
  expect(app.shows("text:blurred")).toBe(false);
}, 60_000);
