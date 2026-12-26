// The container's main process: runs `orgspec daemon` and forwards the published ports to it.
// OrgSpec listens on 127.0.0.1 only, which Docker's published ports can't reach, so this listens on the
// container's own address and passes connections through. compose.yaml publishes them to the host's 127.0.0.1.
import { spawn, spawnSync } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';

const DASHBOARD = Number(process.env.ORGSPEC_PORT || 47320);
const OAUTH_REDIRECT = 47319;

if (process.env.ORGSPEC_DEMO) {
  const r = spawnSync(process.execPath, [new URL('./demo.mjs', import.meta.url).pathname], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const addresses = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a && !a.internal && a.family === 'IPv4')
  .map((a) => a.address);

for (const host of addresses) {
  for (const port of [DASHBOARD, OAUTH_REDIRECT]) {
    createServer((outside) => {
      const inside = connect(port, '127.0.0.1');
      outside.on('error', () => inside.destroy());
      inside.on('error', () => outside.destroy());
      outside.pipe(inside).pipe(outside);
    }).listen(port, host);
  }
}

const daemon = spawn('orgspec', ['daemon', '--port', String(DASHBOARD)], { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => daemon.kill(signal));
daemon.on('exit', (code) => process.exit(code ?? 1));
