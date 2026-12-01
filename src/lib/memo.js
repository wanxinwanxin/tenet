// Per-invocation memoisation. A warm Forge container can serve several installations, so
// site data (base URLs, the decision list, whether Confluence exists) is never cached
// beyond the current invocation.
import { getAppContext } from '@forge/api';

const caches = new Map();

function invocationId() {
  try {
    return getAppContext()?.invocationId || 'none';
  } catch {
    return 'none';
  }
}

export async function memo(name, fn) {
  const key = `${invocationId()}:${name}`;
  if (caches.has(key)) return caches.get(key);
  const p = Promise.resolve().then(fn);
  caches.set(key, p);
  if (caches.size > 200) caches.delete(caches.keys().next().value);
  try {
    return await p;
  } catch (e) {
    caches.delete(key);
    throw e;
  }
}

export function forget(name) {
  caches.delete(`${invocationId()}:${name}`);
}

/** Milliseconds left in this invocation (Forge), or a generous default outside Forge. */
export function timeLeft() {
  try {
    const ms = getAppContext()?.invocationRemainingTimeInMillis?.();
    return typeof ms === 'number' ? ms : 60000;
  } catch {
    return 60000;
  }
}

/** True while there is comfortably enough time for another unit of work. */
export function hasTime(reserveMs = 7000) {
  return timeLeft() > reserveMs;
}
