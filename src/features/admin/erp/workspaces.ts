import { can, canCode, actions } from "../accounts/permissions";
import { adminModules, enabledModules, modulesOn } from "../modules";
import type { DemoSession, Role } from "../services/contracts";
import { erpActions } from "./module";

export type AdminWorkspaceId = "website" | "business";
export const adminWorkspaces: { id: AdminWorkspaceId; label: string }[] = [
  { id: "website", label: "Website" },
  { id: "business", label: "Kinh doanh" },
];

export function workspaceForModule(id: string): AdminWorkspaceId {
  return adminModules.find((module) => module.id === id)?.workspace ?? "website";
}

export function workspacesForSession(
  session: DemoSession | null,
  role?: Role,
  enabled: ReadonlySet<string> = enabledModules,
) {
  const allowed = new Set(
    modulesOn(enabled)
      .filter((module) => {
        const resources = [
          ...(module.resource ? [module.resource] : []),
          ...(module.additionalResources ?? []),
          ...module.items.map((item) => item.resource),
        ];
        return (
          resources.some((resource) =>
            [...actions, ...erpActions].some((action) =>
              can(session, resource, action, role, enabled),
            ),
          ) ||
          module.items.some(
            (item) =>
              item.permissionCodes?.length &&
              item.permissionCodes.every((code) => canCode(session, code)),
          )
        );
      })
      .map((module) => module.workspace ?? "website"),
  );
  return adminWorkspaces.filter((workspace) => allowed.has(workspace.id));
}
