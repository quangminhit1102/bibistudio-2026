import { describe, it, expect } from "vitest";
import { can, resources, defaultPermissions } from "../../src/features/admin/accounts/permissions";
import { schemas } from "../../src/features/admin/services/validation";
import type { DemoSession } from "../../src/features/admin/services/contracts";
describe("homepage permissions", () => {
  it("registers only explicit homepage authority without widening content grants", () => {
    expect(resources).toContain("hero");
    const session = {
      kind: "http",
      principal: { fullAccess: false, permissions: ["hero.view", "hero.update"] },
    } as DemoSession;
    expect(can(session, "hero" as never, "view")).toBe(true);
    expect(can(session, "hero" as never, "update")).toBe(true);
    expect(can(session, "hero" as never, "create")).toBe(false);
    expect(can(session, "content", "view")).toBe(false);
    for (const role of ["manager", "editor", "viewer"])
      expect(defaultPermissions(role)).not.toHaveProperty("hero");
    expect(defaultPermissions("administrator")).toHaveProperty("hero");
  });
  it("validates homepage roles and rejects unknown actions/resources", () => {
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { hero: ["view", "update"] } }).success,
    ).toBe(true);
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { hero: ["unknown"] } }).success,
    ).toBe(false);
    expect(
      schemas.roles.safeParse({ name: "Hero", permissions: { unknown: ["view"] } }).success,
    ).toBe(false);
  });
});
