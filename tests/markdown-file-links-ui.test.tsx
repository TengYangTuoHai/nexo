import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

async function maybeShot(app: App, path: string): Promise<void> {
  try {
    await app.screenshot(path);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes("needs a real platform")) return;
    throw error;
  }
}

async function launch(appearance: "light" | "dark") {
  const app = await open("../App.tsx", {
    platform: "macos",
    width: 1280,
    height: 820,
    network: "live",
    storage: { theme_appearance: appearance },
  });
  await app.waitFor("id:composer-input");
  await app.waitUntil(() => !app.texts().includes("Connecting to Nexo…"), { timeout: 30000 });
  await app.wait(400);
  return app;
}

test("clicking markdown file links opens the preview panel in light and dark mode", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const app = await launch(appearance);
    await app.type("id:composer-input", "show me clickable files");
    await app.waitFor("id:composer-send", { timeout: 15000 });
    await app.press("id:composer-send");

    await app.waitFor("text:markdownLinks.ts", { timeout: 60000 });
    await app.wait(400);

    // 1. Source file with #L10-L22 range opens in read-only syntax-highlighted Editor.
    await app.press("text:markdownLinks.ts");
    await app.waitFor("id:file-preview-editor", { timeout: 15000 });
    await app.wait(300);

    expect(app.shows("id:file-preview-panel")).toBe(true);
    expect(app.shows("id:file-preview-line-badge")).toBe(true);
    expect(app.texts().includes("L10–L22")).toBe(true);
    expect(app.shows("id:file-preview-open-external")).toBe(true);
    expect(app.shows("id:file-preview-reveal")).toBe(true);
    expect(app.shows("id:file-preview-copy-path")).toBe(true);
    await maybeShot(app, `shots/markdown-file-preview-code-${appearance}.png`);

    // 2. Markdown file opens rendered by default and toggles cleanly to source.
    await app.press("text:DESIGN.md");
    await app.waitFor("id:file-preview-markdown", { timeout: 15000 });
    await app.wait(300);
    await maybeShot(app, `shots/markdown-file-preview-md-${appearance}.png`);

    await app.press("id:file-preview-toggle-markdown");
    await app.waitFor("id:file-preview-editor", { timeout: 15000 });
    await app.press("id:file-preview-toggle-markdown");
    await app.waitFor("id:file-preview-markdown", { timeout: 15000 });

    if (appearance === "dark") {
      // 3. Linked image previews inline and enlarges in the shared lightbox.
      await app.press("text:shot.png");
      await app.waitFor("id:file-preview-image", { timeout: 15000 });
      await app.wait(300);
      await maybeShot(app, "shots/markdown-file-preview-image-dark.png");

      // 4. Binary file shows metadata card with desktop local actions.
      await app.press("text:blob.bin");
      await app.waitFor("id:file-preview-non-text", { timeout: 15000 });
      await app.wait(300);
      expect(app.shows("id:file-preview-open-external-cta")).toBe(true);
      expect(app.shows("id:file-preview-reveal-cta")).toBe(true);
      await maybeShot(app, "shots/markdown-file-preview-binary-dark.png");

      // 5. Missing file shows an inline error with Retry.
      await app.press("text:missing.txt");
      await app.waitFor("id:file-preview-error", { timeout: 15000 });
      expect(app.shows("id:file-preview-retry")).toBe(true);
    }

    // 6. Escape dismisses the file preview panel without touching the thread.
    await app.keyboard.press("Escape");
    await app.waitFor("id:file-preview-panel", { state: "gone", timeout: 15000 });
  }
}, 240_000);
