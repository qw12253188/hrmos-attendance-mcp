#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HrmosService } from "./application/hrmos-service.js";
import { loadConfig } from "./config.js";
import { HrmosWebClient } from "./http/hrmos-client.js";
import { createMcpServer } from "./server.js";

async function main(): Promise<void> {
  const config = await loadConfig();
  const gateway = new HrmosWebClient(config);
  const service = new HrmosService(gateway, config.defaults);
  const server = createMcpServer(service);
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
