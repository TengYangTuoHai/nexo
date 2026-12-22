/** The window's cache of pictures a tool reported.
 *
 * A reference is the SHA-256 of the bytes, so the name *is* the invalidation rule:
 * the same name can never stand for different pixels, and nothing has to be
 * dropped when a thread is deleted. What the cache has to get right is the byte
 * budget — a transcript of screenshots must not grow the window without end — and
 * telling "not here yet" apart from "here".
 */
import { expect, test } from "nsh/test";
import {
  callImageKey,
  callImageSource,
  rememberCallImage,
  retryCallImage,
} from "../src/callImages";

const environment = "local";

test("a picture is read back by the thread and reference it belongs to", () => {
  const key = callImageKey(environment, "t-1", "a".repeat(64) + ".bin");
  expect(callImageSource(key)).toBeNull();
  rememberCallImage(key, "data:image/png;base64,AAEC", 3);
  expect(callImageSource(key)).toBe("data:image/png;base64,AAEC");

  /* Two threads may name the same bytes without sharing a row's state. */
  const other = callImageKey(environment, "t-2", "a".repeat(64) + ".bin");
  expect(callImageSource(other)).toBeNull();
  /* And the same thread on another machine is another cache. */
  const remote = callImageKey("wsl", "t-1", "a".repeat(64) + ".bin");
  expect(callImageSource(remote)).toBeNull();
});

test("the cache drops the oldest pictures once it is past its byte budget", () => {
  const megabytes = 1024 * 1024;
  const keys: string[] = [];
  for (let index = 0; index < 40; index += 1) {
    const key = callImageKey(environment, "budget", `${index}`.padStart(64, "0") + ".bin");
    keys.push(key);
    rememberCallImage(key, `data:image/png;base64,${index}`, megabytes);
  }
  /* 32 MiB of budget: the first eight megabytes' worth are gone, the newest are
   * here, and a picture that is dropped is simply fetched again when drawn. */
  expect(keys.filter((key) => callImageSource(key) === null).length).toBeGreaterThanOrEqual(8);
  expect(callImageSource(keys[keys.length - 1]!)).not.toBeNull();
});

test("retrying a picture keeps the ones already here", () => {
  const kept = callImageKey(environment, "retry", "b".repeat(64) + ".bin");
  const refused = callImageKey(environment, "retry", "c".repeat(64) + ".bin");
  rememberCallImage(kept, "data:image/png;base64,AAEC", 3);
  retryCallImage(refused);
  expect(callImageSource(kept)).toBe("data:image/png;base64,AAEC");
  expect(callImageSource(refused)).toBeNull();
});
