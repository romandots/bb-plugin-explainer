import { describe, expect, it } from "vitest";
import { anchorOf, numberPatch, parsePatch } from "./diff";

const PATCH = [
  "diff --git a/src/a.php b/src/a.php",
  "index 111..222 100644",
  "--- a/src/a.php",
  "+++ b/src/a.php",
  "@@ -10,4 +10,5 @@ class A",
  " keep",
  "-old",
  "+new one",
  "+new two",
  " tail",
  "\\ No newline at end of file",
  "@@ -40 +41,2 @@",
  " far",
  "+added",
].join("\n");

describe("parsePatch", () => {
  it("numbers content lines across hunks and tracks both sides", () => {
    expect(parsePatch(PATCH)).toEqual([
      { n: 1, kind: "context", oldLine: 10, newLine: 10, text: "keep" },
      { n: 2, kind: "del", oldLine: 11, newLine: null, text: "old" },
      { n: 3, kind: "add", oldLine: null, newLine: 11, text: "new one" },
      { n: 4, kind: "add", oldLine: null, newLine: 12, text: "new two" },
      { n: 5, kind: "context", oldLine: 12, newLine: 13, text: "tail" },
      { n: 6, kind: "context", oldLine: 40, newLine: 41, text: "far" },
      { n: 7, kind: "add", oldLine: null, newLine: 42, text: "added" },
    ]);
  });

  it("ignores everything before the first hunk", () => {
    expect(parsePatch("--- a/x\n+++ b/x\n")).toEqual([]);
  });
});

describe("numberPatch", () => {
  it("prefixes each content line with the number parsePatch gives it", () => {
    expect(numberPatch(PATCH)).toBe(
      [
        "@@ -10,4 +10,5 @@ class A",
        "1 | keep",
        "2 |-old",
        "3 |+new one",
        "4 |+new two",
        "5 | tail",
        "@@ -40 +41,2 @@",
        "6 | far",
        "7 |+added",
      ].join("\n"),
    );
  });
});

describe("anchorOf", () => {
  it("puts deletions on the old side and everything else on the new side", () => {
    const [context, deletion, addition] = parsePatch(PATCH);
    expect(anchorOf(context)).toEqual({ side: "new", line: 10 });
    expect(anchorOf(deletion)).toEqual({ side: "old", line: 11 });
    expect(anchorOf(addition)).toEqual({ side: "new", line: 11 });
  });
});

describe("numbering parity", () => {
  it.each([
    ["crlf", "@@ -1,2 +1,2 @@\r\n keep\r\n-old\r\n+new\r\n"],
    ["marker-like content", "@@ -1,3 +1,3 @@\n ctx\n--- removed sql comment\n+++ added marker\n ctx\n"],
    ["zero-count header", "@@ -0,0 +1,2 @@\n+first\n+second\n"],
    ["rename only", "rename from a\nrename to b\n"],
  ])("numberPatch numbers exactly the lines parsePatch returns: %s", (_name, patch) => {
    const numbered = numberPatch(patch)
      .split("\n")
      .filter((line) => /^\s*\d+ \|/.test(line));
    expect(numbered).toHaveLength(parsePatch(patch).length);
    expect(numbered.map((line) => Number(line.split("|")[0]))).toEqual(parsePatch(patch).map((line) => line.n));
  });
});
