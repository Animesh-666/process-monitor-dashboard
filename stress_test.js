/**
 * Stage 4: Controlled Demo Resource Hog (stress_test.js)
 * Process Monitoring and Management Dashboard — Group 4 (3D+IT)
 *
 * Can run standalone (`npm run hog`) or as a forked child process via
 * `POST /api/demo/spawn-hog` (demonstrating OS parent-child `fork` / PPID).
 */

'use strict';

// Set process title (visible in ps/top on Linux/macOS; Windows reports node.exe)
process.title = 'lab_hog';

const MEM_BYTES = 250 * 1024 * 1024; // ~250 MB
const BUSY_MS = 65; // Active CPU burst per 100ms slice (~65% of one logical core)
const IDLE_MS = 35; // Cooperative yield so event loop handles IPC & OS signals

// Allocate and zero/fill physical pages immediately so OS maps RSS memory
const memoryHogBuffer = Buffer.alloc(MEM_BYTES, 1);

let running = true;
let cycleTimer = null;

console.log(
  `[lab_hog] Started | PID: ${process.pid} | PPID: ${process.ppid} | Allocated: ${(memoryHogBuffer.length / (1024 * 1024)).toFixed(0)} MB`
);

function shutdown(reason) {
  if (!running) return;
  running = false;
  if (cycleTimer) {
    clearTimeout(cycleTimer);
    cycleTimer = null;
  }
  console.log(`[lab_hog] Exiting cleanly (${reason}) | PID: ${process.pid}`);
  process.exit(0);
}

// Handle POSIX termination signals & Ctrl+C
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Handle cross-platform Node IPC graceful shutdown from parent server.js
process.on('message', (msg) => {
  if (msg === 'shutdown') {
    shutdown('IPC shutdown');
  }
});

// Keep a tiny reference read so V8 does not optimize away the allocated Buffer
let checksum = 0;

function runDutyCycle() {
  if (!running) return;

  const start = Date.now();
  while (Date.now() - start < BUSY_MS) {
    checksum = (checksum + memoryHogBuffer[(start * 131) % MEM_BYTES]) & 0xff;
  }

  // Yield to Node event loop so IPC messages and termination signals process promptly
  cycleTimer = setTimeout(runDutyCycle, IDLE_MS);
}

runDutyCycle();
