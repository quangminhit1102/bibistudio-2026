import { describe, it, expect } from "vitest";
import { can, resources, defaultPermissions } from "../../src/features/admin/accounts/permissions";
import { schemas } from "../../src/features/admin/services/validation";
import type { DemoSession } from "../../src/features/admin/services/contracts";
describe("homepage permissions", () => {
  it("registers only explicit homepage authority without widening content grants", () => {
    expect(resources).toContain("homepage");
    const session = {
      kind: "http",
      principal: { fullAccess: false, permissions: ["homepage.view", "homepage.update"] },
    } as DemoSession;
    expect(can(session, "homepage" as never, "view")).toBe(true);
    expect(can(session, "homepage" as never, "update")).toBe(true);
    expect(can(session, "homepage" as never, "create")).toBe(false);
    expect(can(session, "content", "view")).toBe(false);
    for (const role of ["manager", "editor", "viewer"])
      expect(defaultPermissions(role)).not.toHaveProperty("homepage");
    expect(defaultPermissions("administrator")).toHaveProperty("homepage");
  });
  it("validates homepage roles and rejects unknown actions/resources", () => {
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { homepage: ["view", "update"] } })
        .success,
    ).toBe(true);
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { homepage: ["publish"] } }).success,
    ).toBe(false);
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { unknown: ["view"] } }).success,
    ).toBe(false);
  });
});
