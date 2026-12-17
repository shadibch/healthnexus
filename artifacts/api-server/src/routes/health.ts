import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { sql } from "drizzle-orm";
import { logger } from "../lib/logger";
import { getDb } from "../lib/tenant";

const router: IRouter = Router();

// Render (and uptime monitors) call this endpoint repeatedly. A successful
// database check is reused for HEALTHZ_DB_CACHE_SECONDS (default 60) so the
// probe does not spend a query on every call; failures are never cached.
const DB_CHECK_TTL_MS =
  Math.max(0, Number.parseInt(process.env.HEALTHZ_DB_CACHE_SECONDS ?? "60", 10) || 0) * 1000;
let lastDbOkAt = 0;

router.get("/healthz", async (_req, res) => {
  try {
    if (Date.now() - lastDbOkAt >= DB_CHECK_TTL_MS) {
      // Fail health checks until the database is reachable AND the schema
      // (users table) exists, so platforms like Render never route traffic
      // to a half-migrated instance.
      await getDb().execute(sql`select 1 from "users" limit 1`);
      lastDbOkAt = Date.now();
    }
    res.json(HealthCheckResponse.parse({ status: "ok" }));
  } catch (err) {
    lastDbOkAt = 0;
    reqLog.error({ err }, "healthz failed");
    res.status(503).json({ status: "error" });
  }
});

const reqLog = logger.child({ module: "health" });

export default router;
