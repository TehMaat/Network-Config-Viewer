// Starts the server. In Docker: HOST=0.0.0.0 inside the container, while compose.yaml opens
// the port only on 127.0.0.1 of the computer. Outside Docker it listens on 127.0.0.1.
// With NCV_SERVER_NAME it is the server of a team (#104): see settings.ts and compose.server.yaml.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import {
  archivePassword,
  credentialsKey,
  serverSettings,
  SettingsError,
  type ServerSettings,
} from './settings.js';
import { Users } from './users.js';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8080);
const dataDir = resolve(process.env.NCV_DATA_DIR ?? 'data');
const webDir = resolve(
  process.env.NCV_WEB_DIR ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
);

let server: ServerSettings | null;
let key: Buffer | null;
let password: string | null;
try {
  server = serverSettings(process.env);
  key = credentialsKey(process.env);
  password = archivePassword(process.env);
} catch (error) {
  if (!(error instanceof SettingsError)) throw error;
  console.error(`Network Config Viewer: ${error.message}`);
  process.exit(1);
}

const app = await buildApp({
  dataDir,
  ...(server ? { server } : {}),
  ...(key ? { credentialsKey: key } : {}),
  ...(password !== null ? { archivePassword: password } : {}),
  webDir,
  logger: { level: process.env.NCV_LOG_LEVEL ?? 'warn' },
});

// Docker stops the container with SIGTERM: the requests in progress end first.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ host, port });
if (server) {
  console.log(`Network Config Viewer: https://${server.name} (archivio: ${dataDir})`);
  if ((await new Users(dataDir).list()).length === 0) {
    console.log('No users yet. The first administrator: node server/users-cli.js add <name> admin');
  }
} else {
  console.log(`Network Config Viewer: http://localhost:${port} (archivio: ${dataDir})`);
}
