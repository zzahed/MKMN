import { describe, expect, it } from "vitest";
import { readObj, readSetting, settingDecl, valueProblem } from "../src/shared/settingsSchema";

// The skills a person makes or imports are stored as a LIST of skill objects
// (Skills.tsx saves `{ skills: [...] }`). The declaration once said "object",
// whose check refuses an array: every saved skill read back as the empty default.
describe("the skills setting holds a list of skills", () => {
  const skill = { id: "my-recipe", name: "My recipe", steps: ["one", "two"] };

  it("accepts a stored list of skill objects", () => {
    expect(valueProblem(settingDecl("skills")!, [skill])).toBeNull();
  });

  it("reads back the stored list, not the default", () => {
    expect(readSetting({ skills: [skill] } as never, "skills")).toEqual([skill]);
    expect(readObj({ skills: [skill] } as never, "skills")).toEqual([skill]);
  });

  it("still refuses a value that is not a list of objects", () => {
    const d = settingDecl("skills")!;
    expect(valueProblem(d, { a: skill })).not.toBeNull();
    expect(valueProblem(d, ["text"])).not.toBeNull();
    expect(valueProblem(d, [null])).not.toBeNull();
    expect(valueProblem(d, [[skill]])).not.toBeNull();
  });
});
