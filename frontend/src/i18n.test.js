import { describe, expect, it } from "vitest";
import { departmentBadgeLabel, translations, DEPARTMENTS } from "./i18n";

describe("departmentBadgeLabel", () => {
  const t = translations.tr;

  it("shows only the current department when the course is shared by several", () => {
    const course = {
      department: "Software Engineering / Computer Engineering / Artificial Intelligence Engineering",
    };
    expect(departmentBadgeLabel(course, "Computer Engineering", t)).toBe(t.deptComputer);
  });

  it("falls back to the full joined list when the current department doesn't offer the course", () => {
    const course = { department: "Artificial Intelligence Engineering" };
    const label = departmentBadgeLabel(course, "Software Engineering", t);
    expect(label).toBe(t.deptAI);
  });

  it("translates every entry when falling back on a multi-department course", () => {
    const course = { department: "Software Engineering / Computer Engineering" };
    const label = departmentBadgeLabel(course, "Artificial Intelligence Engineering", t);
    expect(label).toBe(`${t.deptSoftware} / ${t.deptComputer}`);
  });

  it("returns the raw department string when it isn't a known department", () => {
    const course = { department: "Some Unlisted Department" };
    expect(departmentBadgeLabel(course, null, t)).toBe("Some Unlisted Department");
  });
});

describe("DEPARTMENTS", () => {
  it("has a translation key for every department in both languages", () => {
    for (const dept of DEPARTMENTS) {
      expect(translations.tr[dept.key]).toBeTruthy();
      expect(translations.en[dept.key]).toBeTruthy();
    }
  });
});
