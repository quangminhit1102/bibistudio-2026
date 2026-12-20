import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/erp/customers/$id")({ component: Outlet });
