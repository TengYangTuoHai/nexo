/** Base64 for a file the app keeps in memory without turning all of it into one
 * argument list. */

const BASE64_CHUNK = 0x7ffe;

export function base64FromBytes(bytes: Uint8Array): string {
  let encoded = "";
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK)));
  }
  return encoded;
}
