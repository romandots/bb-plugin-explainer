import { describe, expect, it } from "vitest";
import { codeReference, type Spot } from "./quote";

const spot = (file: string | null, number?: number, side: "old" | "new" = "new"): Spot => ({
  file,
  line: number === undefined ? null : { number, side },
});

describe("codeReference", () => {
  it("gives an ordered range for a selection on one side of one file", () => {
    expect(codeReference(spot("a.ts", 12), spot("a.ts", 8))).toBe("a.ts:8-12");
    expect(codeReference(spot("a.ts", 8), spot("a.ts", 8))).toBe("a.ts:8");
  });

  it("marks removed lines, whose numbers belong to the old file", () => {
    expect(codeReference(spot("a.ts", 40, "old"), spot("a.ts", 42, "old"))).toBe("a.ts:40-42 (до правки)");
  });

  it("gives only the path when the ends are numbered on different sides", () => {
    expect(codeReference(spot("a.ts", 12), spot("a.ts", 40, "old"))).toBe("a.ts");
  });

  it("gives nothing for a note, another file, or a selection outside a diff", () => {
    expect(codeReference(spot("a.ts"), spot("a.ts"))).toBeNull();
    expect(codeReference(spot("a.ts", 1), spot("b.ts", 2))).toBeNull();
    expect(codeReference(spot(null), spot("a.ts", 2))).toBeNull();
  });
});
