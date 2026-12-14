#!/usr/bin/env node
/**
 * E2E server harness for SubsTracker v4.
 *
 * - Rebuilds the SPA (`npm run build`, skip with E2E_SKIP_BUILD=1) into ./dist.
 * - Wipes the isolated local D1 persist dir (`.wrangler/e2e-<port>`) and applies all migrations.
 * - Starts `wrangler dev` on 127.0.0.1:8788 (override with E2E_PORT) serving ./dist + the API.
 *
 * Playwright's `webServer` starts this script and waits for `/api/health`.
 * The dev servers on 5173/8787 are never touched.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.E2E_PORT || 8788);
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;
// Isolate the D1 dir per port so a custom E2E_PORT never shares state with the default run.
const PERSIST_DIR = path.join(ROOT, '.wrangler', `e2e-${PORT}`);
const SKIP_BUILD = process.env.E2E_SKIP_BUILD === '1';
const IS_WIN = process.platform === 'win32';

const npmBin = IS_WIN ? 'npm.cmd' : 'npm';
const localWrangler = path.join(ROOT, 'node_modules', '.bin', IS_WIN ? 'wrangler.cmd' : 'wrangler');
const wranglerCmd = existsSync(localWrangler) ? localWrangler : IS_WIN ? 'npx.cmd' : 'npx';
const wranglerArgs = existsSync(localWrangler) ? [] : ['wrangler'];

function log(message) {
  console.log(`[e2e-server] ${message}`);
}

function fail(message) {
  console.error(`[e2e-server] ERROR: ${message}`);
  process.exit(1);
}

function runSync(command, args, label) {
  log(`$ ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (result.error) fail(`${label} failed to start: ${result.error.message}`);
  if (result.status !== 0) fail(`${label} exited with code ${result.status ?? 'unknown'}`);
}

/** Refuse to start if another process already owns the port (prevents two runs wiping each other's DB). */
function assertPortFree() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        fail(
          `port ${PORT} is already in use — another E2E/dev server is running. Stop it or set E2E_PORT to a free port.`,
        );
      }
      reject(err);
    });
    probe.once('listening', () => {
      probe.close(() => resolve());
    });
    probe.listen(PORT, HOST);
  });
}

await assertPortFree();

// 1. Build the SPA so wrangler serves the current UI from ./dist.
if (!SKIP_BUILD) {
  runSync(npmBin, ['run', 'build'], 'build');
} else {
  log('E2E_SKIP_BUILD=1 — reusing existing ./dist');
}
if (!existsSync(path.join(ROOT, 'dist', 'index.html'))) {
  fail('dist/index.html is missing; run `npm run build` first');
}

// 2. Fresh isolated D1 database. Refuse to wipe a dir that another live worker may be using:
//    the port probe above + port-derived dir make concurrent runs collide loudly instead of corrupting.
log(`resetting local D1 persist dir ${path.relative(ROOT, PERSIST_DIR)}`);
rmSync(PERSIST_DIR, { recursive: true, force: true });
mkdirSync(PERSIST_DIR, { recursive: true });

runSync(
  wranglerCmd,
  [...wranglerArgs, 'd1', 'migrations', 'apply', 'substracker-db', '--local', '--persist-to', PERSIST_DIR],
  'd1 migrations apply',
);

// 3. Start wrangler dev (serves ./dist via the ASSETS binding + /api + cron handler).
log(`starting wrangler dev on ${BASE_URL} (persist-to ${path.relative(ROOT, PERSIST_DIR)})`);
const child = spawn(
  wranglerCmd,
  [
    ...wranglerArgs,
    'dev',
    '--local',
    '--ip',
    HOST,
    '--port',
    String(PORT),
    '--persist-to',
    PERSIST_DIR,
    '--show-interactive-dev-session=false',
    '--log-level',
    process.env.E2E_LOG_LEVEL || 'warn',
  ],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  },
);

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGHUP', () => stop('SIGHUP'));

child.on('error', (err) => fail(`wrangler dev failed to start: ${err.message}`));
child.on('exit', (code, signal) => {
  if (!stopping) {
    fail(`wrangler dev exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
  }
  process.exit(code ?? 0);
});

// 4. Wait until the worker answers /api/health, then keep running (Playwright waits on the same URL).
async function waitForHealth() {
  const deadline = Date.now() + 120_000;
  let lastError = 'no response';
  while (Date.now() < deadline && !stopping) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) {
        log(`ready: ${BASE_URL} (health ${res.status})`);
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!stopping) fail(`server did not become healthy at ${BASE_URL}/api/health (${lastError})`);
}

void waitForHealth();
