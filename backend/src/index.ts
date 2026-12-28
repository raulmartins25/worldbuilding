import { buildApp } from "./app";
import { env } from "./env";
import { expireOrphanHandoffs } from "./lib/handoff";

const app = buildApp();

app
  .listen({ port: env.PORT, host: env.HOST })
  .then((address) => { app.log.info(`Loregrid API em ${address}`); void expireOrphanHandoffs(); })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
