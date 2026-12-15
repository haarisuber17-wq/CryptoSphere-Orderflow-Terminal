import app from "./app";
import { logger } from "./lib/logger";
import { biasEngineService } from "./services/bias/service";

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

biasEngineService.start();

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});

const shutdown = () => {
  biasEngineService.stop();
  server.close((error) => {
    if (error) {
      logger.error({ error }, "Error closing API server");
      process.exitCode = 1;
    }
  });
  server.closeAllConnections();
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
