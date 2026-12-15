import app from "./app";
import { logger } from "./lib/logger";
import { runStartupSeed } from "./seed";
import { runTenantMigrations } from "./lib/tenant-migrations";
import { startBackupScheduler } from "./lib/backup";
import { startReminderScheduler } from "./lib/reminder-scheduler";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, async (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  try {
    await runTenantMigrations();
  } catch (migErr) {
    logger.error({ err: migErr }, "Tenant migrations failed — server continues");
  }

  try {
    await runStartupSeed();
  } catch (seedErr) {
    logger.error({ err: seedErr }, "Startup seed failed — server continues");
  }

  try {
    await startBackupScheduler();
  } catch (schedErr) {
    logger.error({ err: schedErr }, "Backup scheduler failed to start — server continues");
  }

  try {
    startReminderScheduler();
  } catch (reminderErr) {
    logger.error({ err: reminderErr }, "Reminder scheduler failed to start — server continues");
  }
});
