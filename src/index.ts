import { loadConfig } from "./config.js";
import { openDatabase } from "./db/index.js";
import { loadKnowledge } from "./knowledge.js";
import { createApp } from "./http.js";

const config = loadConfig();
const db = openDatabase(config.databaseUrl);
const knowledge = loadKnowledge(config.knowledgePath);
const app = await createApp(config, { db, knowledge, maxRows: config.maxRows, queryTimeoutMs: config.queryTimeoutMs });

const server = app.listen(config.port, config.host, () => {
  console.log(`mcp-sql-server-kit on ${config.publicUrl.origin}/mcp (auth: ${config.auth.mode}, db: ${db.dialect})`);
});

const shutdown = () => {
  server.close();
  db.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
