import { expect, test } from "nsh/test";
import { parsePairLink } from "../src/pairLink";

test("pair links accept LAN addresses and relay links, and refuse other shapes", () => {
  expect(parsePairLink("nexo://pair?host=192.168.1.20&port=60682&code=483920")).toEqual({
    kind: "lan",
    host: "192.168.1.20",
    port: 60682,
    code: "483920",
  });
  expect(
    parsePairLink(
      "nexo://pair?relay=https%3A%2F%2Frelay.example.com%3A40443&code=relaytestcode0123456789",
    ),
  ).toEqual({
    kind: "relay",
    url: "https://relay.example.com:40443",
    code: "relaytestcode0123456789",
  });
  expect(parsePairLink("nexo://pair?relay=ftp%3A%2F%2Frelay.example.com&code=relaytestcode0123456789")).toBeNull();
  expect(parsePairLink("nexo://pair?relay=https%3A%2F%2Frelay.example.com&code=short")).toBeNull();
  expect(parsePairLink("nexo://pair?host=192.168.1.20&port=60682&code=12345")).toBeNull();
  expect(parsePairLink("https://example.com/pair")).toBeNull();
});
