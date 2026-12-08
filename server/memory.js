// How much memory this PC has free, and whether that is enough to start the next unit.
// Windows and Linux report the memory programs can get (os.freemem). macOS counts only pages nobody
// uses, which leaves out the cache it gives back on demand, so there vm_stat's free, inactive and
// speculative pages are added up. Graphics card memory is not looked at.
import os from 'node:os';
import { execFile } from 'node:child_process';

const GB = 1024 ** 3;
const round1 = (n) => Math.round(n * 10) / 10;

function macFree() {
  return new Promise((resolve) => {
    execFile('vm_stat', [], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(os.freemem());
      const size = Number(/page size of (\d+)/.exec(out)?.[1]) || 4096;
      const pages = (name) => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(out)?.[1]) || 0;
      resolve((pages('free') + pages('inactive') + pages('speculative')) * size);
    });
  });
}

/** { freeGB, totalGB, usedPercent } right now. */
export async function memoryNow() {
  const total = os.totalmem();
  const free = process.platform === 'darwin' ? await macFree() : os.freemem();
  return { freeGB: round1(free / GB), totalGB: round1(total / GB), usedPercent: Math.round((1 - free / total) * 100) };
}

/**
 * Why the next unit should wait, or null. rules: { enabled, minAvailableGB, maxUsedPercent, checkIntervalSec }.
 * Only providers that run on this PC are held back.
 */
export async function memoryWait(rules, provider, now = memoryNow) {
  if (!rules?.enabled || !provider?.usesLocalMemory) return null;
  const m = await now();
  const recheckMs = (rules.checkIntervalSec || 30) * 1000;
  if (rules.minAvailableGB > 0 && m.freeGB < rules.minAvailableGB) return { kind: 'memory', free: m.freeGB, need: rules.minAvailableGB, recheckMs };
  if (rules.maxUsedPercent > 0 && rules.maxUsedPercent < 100 && m.usedPercent > rules.maxUsedPercent) return { kind: 'memory', used: m.usedPercent, max: rules.maxUsedPercent, recheckMs };
  return null;
}
