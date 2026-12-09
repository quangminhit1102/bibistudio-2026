import { Router, json } from "express";
import { z } from "zod/v4";
import type { AuthService } from "../auth/service";
import { authenticate, requirePermission } from "../authorization/middleware";
import { assertPermission } from "../authorization/permissions";
import { requireBrowserOrigin, type SecurityConfig } from "../http/security";
import { validate } from "../http/validation";
import type { HomepageService } from "./service";

const revision = z.number().int().positive();
const id = (value: unknown) => validate(z.uuid(), value);
const query = z
  .object({
    blockId: z.uuid(),
    search: z.string().max(200).optional(),
    status: z.enum(["all", "active", "inactive", "scheduled", "expired", "archived"]).optional(),
    page: z.coerce.number().int().min(1).max(100000).optional(),
    pageSize: z.coerce.number().int().min(1).max(200).optional(),
    sort: z.enum(["title", "status", "publishAt", "expireAt", "position", "createdAt"]).optional(),
    dir: z.enum(["asc", "desc"]).optional(),
  })
  .strict();
const update = z
  .object({ revision })
  .catchall(z.unknown())
  .refine((v) => Object.keys(v).length > 1);
export function homepageRoutes({
  service,
  auth,
  config,
}: {
  service: HomepageService;
  auth: AuthService;
  config: SecurityConfig;
}) {
  const r = Router(),
    read = [authenticate(auth), requirePermission("hero.view")];
  const write = (action: string) => [
    authenticate(auth),
    requirePermission("hero.view"),
    requirePermission(`hero.${action}`),
    requireBrowserOrigin(config),
    json({ limit: "128kb" }),
  ];
  r.get("/homepage/blocks/:id", ...read, async (req, res) =>
    res.json(await service.getBlock(id(req.params.id), req.auth!)),
  );
  r.get("/homepage/blocks/:id/default-import", ...read, async (req, res) =>
    res.json(await service.getDefaultImport(id(req.params.id), req.auth!)),
  );
  r.post("/homepage/blocks/:id/default-import", ...write("create"), async (req, res) => {
    validate(z.object({}).strict(), req.body ?? {});
    res.status(201).json(await service.importDefaults(id(req.params.id), req.auth!));
  });
  r.put("/homepage/blocks/:id", ...write("view"), async (req, res) => {
    const { revision, ...input } = validate(
      z.object({ revision: z.number().int().nonnegative() }).catchall(z.unknown()),
      req.body,
    );
    res.json(await service.updateBlock(id(req.params.id), input, revision, req.auth!));
  });
  r.get("/hero-slides", ...read, async (req, res) => {
    const { sort, dir, ...input } = validate(query, req.query);
    res.json(
      await service.listSlides(
        { ...input, ...(sort ? { sort: { field: sort, direction: dir ?? "asc" } } : {}) },
        req.auth!,
      ),
    );
  });
  r.post("/hero-slides", ...write("create"), async (req, res) =>
    res.status(201).json(await service.createSlide(req.body, req.auth!)),
  );
  r.post(
    "/hero-slides/bulk",
    authenticate(auth),
    requirePermission("hero.view"),
    requireBrowserOrigin(config),
    json({ limit: "128kb" }),
    async (req, res) => {
      const { action } = validate(
        z.object({ action: z.enum(["enable", "disable", "delete"]) }).passthrough(),
        req.body,
      );
      assertPermission(req.auth!.principal, action === "delete" ? "hero.delete" : "hero.publish");
      res.json(await service.bulkSlides(req.body, req.auth!));
    },
  );
  r.put("/hero-slides/reorder", ...write("update"), async (req, res) =>
    res.json(await service.reorderSlides(req.body, req.auth!)),
  );
  r.post("/hero-slides/:id/duplicate", ...write("create"), async (req, res) =>
    res
      .status(201)
      .json(
        await service.duplicateSlide(
          id(req.params.id),
          validate(z.object({ revision }).strict(), req.body).revision,
          req.auth!,
        ),
      ),
  );
  r.post("/hero-slides/:id/archive", ...write("update"), async (req, res) =>
    res.json(
      await service.archiveSlide(
        id(req.params.id),
        validate(z.object({ revision }).strict(), req.body).revision,
        req.auth!,
      ),
    ),
  );
  r.post("/hero-slides/:id/restore", ...write("update"), async (req, res) =>
    res.json(
      await service.restoreSlide(
        id(req.params.id),
        validate(z.object({ revision }).strict(), req.body).revision,
        req.auth!,
      ),
    ),
  );
  r.get("/hero-slides/:id", ...read, async (req, res) =>
    res.json(await service.getSlide(id(req.params.id), req.auth!)),
  );
  r.put("/hero-slides/:id", ...write("view"), async (req, res) => {
    const { revision, ...input } = validate(update, req.body);
    res.json(await service.updateSlide(id(req.params.id), input, revision, req.auth!));
  });
  r.delete("/hero-slides/:id", ...write("delete"), async (req, res) =>
    res.json(
      await service.deleteSlide(
        id(req.params.id),
        validate(z.object({ revision }).strict(), req.body).revision,
        req.auth!,
      ),
    ),
  );
  return r;
}
