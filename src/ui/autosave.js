import { worldStamp } from "./tab-draft.js";

/*
 * Every normal writer uses the same origin-scoped Web Lock. Comparing the
 * exact raw value we loaded prevents stale tabs (including older turns after
 * reset/import) from rebasing themselves onto newer progress silently.
 */
export function createAutosave({ storage, key, locks, onConflict = () => {} }) {
  const lockName = key + ":autosave";
  let baseline,
    stamp = null,
    loaded = false,
    conflicted = false;
  function readInitial() {
    if (loaded) throw new Error("Autosave baseline is already loaded");
    baseline = storage.getItem(key);
    stamp = worldStamp(baseline);
    loaded = true;
    return baseline;
  }
  function check() {
    if (conflicted) return false;
    if (!loaded) throw new Error("Autosave baseline unavailable");
    if (storage.getItem(key) !== baseline) {
      conflicted = true;
      onConflict();
      return false;
    }
    return true;
  }
  async function write(raw) {
    const checkedWrite = () => {
      if (!check()) return false;
      if (raw !== baseline) {
        storage.setItem(key, raw);
        baseline = raw;
        stamp = worldStamp(raw);
      }
      return true;
    };
    // Modern Chromium, Firefox and Safari use the atomic lock path. For
    // browsers/origins without Web Locks, this is a best-effort stale check,
    // not an atomic compare-and-swap across independent processes.
    return locks?.request ? locks.request(lockName, checkedWrite) : checkedWrite();
  }
  return { readInitial, check, write, get conflicted() { return conflicted; }, get hasBaseline() { return loaded && baseline !== null; }, get revision() { return stamp; } };
}
