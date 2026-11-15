import { describe, expect, test } from "nsh/test";
import { addPastedImages, imageSource, MAX_DRAFT_IMAGE_BYTES, MAX_DRAFT_IMAGES, promptImages, releaseImages } from "./src/promptImages";

function image(name: string, type: string, size = 1): File {
  return new File([new Uint8Array(size)], name, { type });
}

describe("pasted images", () => {
  test("accepts supported images while leaving other pasted files alone", () => {
    let id = 0;
    const png = image("a.png", "image/png");
    const intake = addPastedImages([], [image("notes.txt", "text/plain"), png, image("b.jpg", "image/jpeg")], () => String(++id));
    expect(intake.error).toBeNull();
    expect(intake.images.map((entry) => entry.id)).toEqual(["1", "2"]);
    expect(intake.images[0].file).toBe(png);
    releaseImages(intake.images);
  });

  test("retains the existing draft when a paste is unsupported or empty", () => {
    const current = [{ id: "kept", file: image("a.png", "image/png"), preview: "blob:kept" }];
    const intake = addPastedImages(current, [image("a.svg", "image/svg+xml"), image("empty.png", "image/png", 0)], () => "new");
    expect(intake.images).toEqual(current);
    expect(intake.error).toContain("empty");
  });

  test("counts existing images and bytes before accepting a paste", () => {
    const current = [{ id: "kept", file: image("a.png", "image/png", MAX_DRAFT_IMAGE_BYTES), preview: "blob:kept" }];
    const tooLarge = addPastedImages(current, [image("b.png", "image/png")], () => "new");
    expect(tooLarge.images).toEqual(current);
    expect(tooLarge.error).toContain("4 MiB");

    const full = Array.from({ length: MAX_DRAFT_IMAGES }, (_, index) => ({ id: String(index), file: image("a.png", "image/png"), preview: `blob:${index}` }));
    const tooMany = addPastedImages(full, [image("b.png", "image/png")], () => "new");
    expect(tooMany.images).toEqual(full);
    expect(tooMany.error).toContain("8 images");
  });
});

describe("a prompt's images", () => {
  test("reads a file's bytes as the base64 a prompt carries", async () => {
    const [prompt] = await promptImages([{ id: "1", file: image("a.png", "image/png", 3), preview: "blob:1" }]);
    expect(prompt.mimeType).toBe("image/png");
    /* Three zero bytes: four base64 characters, padding aside. */
    expect(atob(prompt.data)).toBe("\0\0\0");
  });

  test("draws a stored image from its bytes and media type", () => {
    expect(imageSource({ data: "AAEC", mimeType: "image/png" })).toBe("data:image/png;base64,AAEC");
  });
});
