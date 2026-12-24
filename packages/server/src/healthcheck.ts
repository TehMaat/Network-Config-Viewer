// The health check of the container: the app answers, with the protocol and the name it has.

import { request as http } from 'node:http';
import { request as https } from 'node:https';

const name = process.env.NCV_SERVER_NAME?.trim();
const tls = Boolean(name && process.env.NCV_TLS_CERT?.trim());
const call = (tls ? https : http)(
  {
    host: '127.0.0.1',
    port: Number(process.env.PORT ?? 8080),
    path: '/api/health',
    timeout: 2500,
    headers: name ? { host: name, 'x-forwarded-proto': 'https' } : {},
    // This computer calls itself: the certificate is for who comes from outside.
    ...(tls ? { rejectUnauthorized: false } : {}),
  },
  (response) => process.exit(response.statusCode === 200 ? 0 : 1),
);
call.on('timeout', () => process.exit(1));
call.on('error', () => process.exit(1));
call.end();
