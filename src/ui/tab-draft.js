/*
 * Drafts are local UI state, never a commit of the shared game world.
 * Bind them to the exact loaded world revision fingerprint. This stamp is
 * not a security token; it avoids accidental rebasing onto another save.
 */
export function worldStamp(raw) {
  if (typeof raw !== "string") return null;
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return raw.length + ":" + (a >>> 0).toString(16) + ":" + (b >>> 0).toString(16);
}

export function createTabDraftStore({ storage, key, revision }) {
  function write(draft) {
    try {
      const stamp = revision();
      if (stamp === null) return false;
      storage.setItem(key, JSON.stringify({ format: 1, stamp, draft }));
      return true;
    } catch {
      return false;
    }
  }
  function read() {
    try {
      const raw = storage.getItem(key);
      if (raw === null) return null;
      const record = JSON.parse(raw);
      if (record?.format === 1 && record.stamp !== null &&
          record.stamp === revision() && typeof record.draft?.input?.text === "string")
        return record.draft;
      // A fresh world must never inherit the previous world's unsent draft.
      storage.removeItem(key);
    } catch {}
    return null;
  }
  function clear() {
    try { storage.removeItem(key); } catch {}
  }
  return { write, read, clear };
}
