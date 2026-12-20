import { openSync, readFileSync, writeFileSync, closeSync, unlinkSync } from 'node:fs';

export function acquireInstance(root) {
  const path = `${root}/process/process.lock`;
  try {
    const descriptor = openSync(path, 'wx', 0o600);
    writeFileSync(descriptor, String(process.pid));
    closeSync(descriptor);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid instance lock; inspect before startup');
    try { process.kill(pid, 0); }
    catch (probeError) {
      if (probeError.code !== 'ESRCH') throw probeError;
      unlinkSync(path);
      return acquireInstance(root);
    }
    throw new Error(`AI Work OS already running with PID ${pid}`);
  }
  return () => {
    if (readFileSync(path, 'utf8') === String(process.pid)) unlinkSync(path);
  };
}
