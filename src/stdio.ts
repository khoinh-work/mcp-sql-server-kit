/**
 * Local mode for Claude Desktop and other clients that launch MCP servers as a subprocess.
 * No network, no OAuth: the process runs with the permissions of the user who started it.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openDatabase } from "./db/index.js";
import { loadKnowledge } from "./knowledge.js";
import { createMcpServer } from "./server.js";

const db = openDatabase(process.env.DATABASE_URL ?? "sqlite:data/demo.sqlite");
const knowledge = loadKnowledge(process.env.KNOWLEDGE_PATH ?? "knowledge/knowledge.yaml");
const server = createMcpServer({
  db,
  knowledge,
  maxRows: Number(process.env.MAX_ROWS ?? 200),
  queryTimeoutMs: Number(process.env.QUERY_TIMEOUT_MS ?? 5000),
});
await server.connect(new StdioServerTransport());
