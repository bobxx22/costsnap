import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The phone and the server compile separately; these files must not drift apart.
const here = import.meta.dirname;
const mobile = path.resolve(here, "../../../mobile/src");

describe("shared types", () => {
  it("contract.ts is the same file on both sides", () => {
    expect(fs.readFileSync(path.join(here, "contract.ts"), "utf8")).toBe(
      fs.readFileSync(path.join(mobile, "design/contract.ts"), "utf8"),
    );
  });

  it("api.ts matches the app's copy apart from the import path and the header note", () => {
    const normalize = (s: string) =>
      s
        .replace('from "../design/contract"', 'from "./contract"')
        .split("\n")
        .filter((line) => !line.includes("copy") && !line.includes("Copy of"))
        .join("\n");
    expect(normalize(fs.readFileSync(path.join(mobile, "api/types.ts"), "utf8"))).toBe(
      normalize(fs.readFileSync(path.join(here, "api.ts"), "utf8")),
    );
  });
});
