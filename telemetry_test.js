/**
 * Stage 1: Standalone OS Telemetry Verification Script
 * Verifies that Node.js can query live CPU, memory, and process-table (PCB) data
 * from the host operating system via `systeminformation` before starting the web server.
 */

'use strict';

const os = require('os');
const si = require('systeminformation');

const BYTES_PER_GB = 1024 * 1024 * 1024;
const BYTES_PER_MB = 1024 * 1024;

function formatGB(bytes) {
  return (bytes / BYTES_PER_GB).toFixed(2);
}

function computeMemMB(proc, totalMemBytes) {
  // Resident Set Size (RSS) is the physical RAM pages currently held by the process.
  // `systeminformation` reports `memRss` in KiB on Windows/Linux when available.
  if (typeof proc.memRss === 'number' && proc.memRss > 0) {
    return proc.memRss / 1024;
  }
  const pct = typeof proc.mem === 'number' ? proc.mem : 0;
  return (pct / 100) * (totalMemBytes / BYTES_PER_MB);
}

async function runTelemetryCheck() {
  console.log('=== Stage 1: OS Telemetry Verification ===');
  console.log(`Platform : ${process.platform} (${os.release()})`);
  console.log(`Hostname : ${os.hostname()}`);
  console.log(`Test PID : ${process.pid}\n`);

  const startMs = Date.now();

  // Query OS kernel/WMI counters concurrently: CPU load, physical memory, and process list.
  const [load, mem, procData] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.processes(),
  ]);

  const elapsedMs = Date.now() - startMs;

  // 1. CPU Load (si.currentLoad())
  const cpuPercent = typeof load.currentLoad === 'number' ? load.currentLoad : 0;
  const userPercent = typeof load.currentLoadUser === 'number' ? load.currentLoadUser : 0;
  const sysPercent = typeof load.currentLoadSystem === 'number' ? load.currentLoadSystem : 0;
  const idlePercent = typeof load.currentLoadIdle === 'number' ? load.currentLoadIdle : 0;
  const coreCount = Array.isArray(load.cpus) ? load.cpus.length : os.cpus().length;

  console.log('--- 1. CPU Load (si.currentLoad) ---');
  console.log(`Logical Cores : ${coreCount}`);
  console.log(
    `Total Load    : ${cpuPercent.toFixed(2)}% (User: ${userPercent.toFixed(2)}%, Kernel/Sys: ${sysPercent.toFixed(2)}%, Idle: ${idlePercent.toFixed(2)}%)`
  );

  // 2. Physical Memory (si.mem())
  // `mem.active` reflects active application/OS memory excluding reclaimable cache,
  // whereas `mem.used` includes cached/buffered pages depending on OS conventions.
  const totalBytes = mem.total || os.totalmem();
  const usedBytes = typeof mem.active === 'number' && mem.active > 0 ? mem.active : mem.used;
  const memPercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;

  console.log('\n--- 2. Memory Usage (si.mem) ---');
  console.log(`Total RAM     : ${formatGB(totalBytes)} GB`);
  console.log(`Active / Used : ${formatGB(usedBytes)} GB (${memPercent.toFixed(2)}%)`);
  console.log(`Available     : ${formatGB(mem.available || mem.free || 0)} GB`);

  // 3. Process Table / PCB Snapshot (si.processes())
  // Exclude PID 0 ("System Idle Process" on Windows), which represents unused CPU cycles
  // rather than an actual user/application process and would trigger false CPU alerts.
  const rawList = Array.isArray(procData.list) ? procData.list : [];
  const filtered = rawList.filter((p) => {
    const pid = Number(p.pid);
    const name = String(p.name || '').toLowerCase();
    return pid > 0 && name !== 'system idle process';
  });

  const top5 = filtered
    .slice()
    .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
    .slice(0, 5)
    .map((p) => ({
      PID: p.pid,
      PPID: p.parentPid ?? p.ppid ?? 0,
      Name: p.name || 'unknown',
      State: p.state || 'unknown',
      'CPU %': Number((p.cpu || 0).toFixed(2)),
      'Mem MB': Number(computeMemMB(p, totalBytes).toFixed(1)),
      'Mem %': Number((p.mem || 0).toFixed(2)),
    }));

  console.log('\n--- 3. Top 5 Running Processes by CPU % (si.processes) ---');
  console.log(`Total OS Processes : ${procData.all ?? rawList.length} (Filtered active: ${filtered.length})`);
  console.table(top5);

  console.log(`Telemetry check succeeded in ${elapsedMs} ms.`);
}

runTelemetryCheck().catch((err) => {
  console.error('Stage 1 telemetry check failed:', err && err.message ? err.message : err);
  process.exit(1);
});
