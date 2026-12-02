import { describe, expect, it } from "vitest";
import { contentToSave, effectiveText, setSingleText, textProblems } from "../src/lib/post-text.js";

describe("editor text rules", () => {
  it("main text is optional when every selected platform has its own text", () => {
    expect(textProblems({ content: "", per: { x: "hi" } }, ["x"])).toEqual([]);
    expect(
      textProblems({ content: " ", per: { x: "a", linkedin: "b" } }, ["x", "linkedin"]),
    ).toEqual([]);
  });
  it("names exactly the platforms with no text", () => {
    expect(textProblems({ content: "", per: { x: "hi" } }, ["linkedin", "x", "instagram"])).toEqual(
      ["Add text for LinkedIn and Instagram (or fill in the text for all platforms)."],
    );
    expect(textProblems({ content: "", per: {} }, ["instagram"])).toEqual([
      "Add text for Instagram (or fill in the text for all platforms).",
    ]);
    expect(textProblems({ content: "", per: {} }, [])).toEqual(["Write the post text."]);
  });
  it("an emptied platform version falls back to the text for all platforms", () => {
    const m = { content: "shared", per: { x: "  " } };
    expect(effectiveText(m, "x")).toBe("shared");
    expect(textProblems(m, ["x"])).toEqual([]);
  });
  it("saves the first platform's own text as the main text when that is blank", () => {
    expect(contentToSave({ content: "", per: { x: "only x" } }, ["x"])).toBe("only x");
    expect(contentToSave({ content: "main", per: { x: "only x" } }, ["x"])).toBe("main");
  });
  it("single box: typing sets the text and drops that platform's separate version", () => {
    expect(
      setSingleText({ content: " ", per: { x: "old", linkedin: "keep" } }, "x", "new"),
    ).toEqual({
      content: "new",
      per: { linkedin: "keep" },
    });
  });
});
