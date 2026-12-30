import test from "node:test";
import assert from "node:assert/strict";
import { createAutosave } from "../src/ui/autosave.js";

function environment(initial = null) {
  let value = initial, writes = 0, tail = Promise.resolve();
  const storage = {
    getItem: () => value,
    setItem: (_, raw) => { value = raw; writes++; },
  };
  const locks = {
    request(name, callback) {
      assert.equal(name, "save:autosave");
      const result = tail.then(callback);
      tail = result.catch(() => {});
      return result;
    },
  };
  return { storage, locks, value: () => value, writes: () => writes };
}
function tab(env, overrides = {}) {
  let notices = 0;
  const guard = createAutosave({ storage: env.storage, key: "save", locks: env.locks, onConflict: () => notices++, ...overrides });
  return Object.assign(guard, { notices: () => notices });
}

test("load-only does not write; a stale tab cannot overwrite another tab's turn", async () => {
  const env = environment("initial"), a = tab(env), b = tab(env);
  assert.equal(a.readInitial(), "initial");
  assert.equal(b.readInitial(), "initial");
  assert.equal(env.writes(), 0);
  assert.equal(await a.write("a-progress"), true);
  assert.equal(await b.write("b-stale"), false);
  assert.equal(env.value(), "a-progress");
  assert.equal(b.conflicted, true);
  assert.equal(b.notices(), 1);
  assert.equal(await b.write("b-again"), false);
  assert.equal(b.notices(), 1);
  assert.equal(await a.write("a-new-turn"), true);
});
test("two writes queued on the same Web Lock choose exactly one branch", async () => {
  const env = environment("initial"), a = tab(env), b = tab(env);
  a.readInitial(); b.readInitial();
  const [first, second] = await Promise.all([a.write("a"), b.write("b")]);
  assert.deepEqual([first, second], [true, false]);
  assert.equal(env.value(), "a");
  assert.equal(env.writes(), 1);
});
test("a stale branch is never silently revived, even if storage later matches its original value", async () => {
  const env = environment("initial"), a = tab(env);
  a.readInitial();
  env.storage.setItem("save", "imported");
  assert.equal(a.check(), false);
  env.storage.setItem("save", "initial");
  assert.equal(await a.write("old-branch"), false);
  assert.equal(env.value(), "initial");
});
test("same raw value is a no-op, and reload establishes a fresh baseline", async () => {
  const env = environment("initial"), a = tab(env), b = tab(env);
  a.readInitial(); b.readInitial();
  assert.equal(await a.write("initial"), true);
  assert.equal(env.writes(), 0);
  assert.equal(b.check(), true);
  await a.write("changed");
  assert.equal(b.check(), false);
  const reloaded = tab(env);
  assert.equal(reloaded.readInitial(), "changed");
  assert.equal(await reloaded.write("new"), true);
});
test("first initialization and no-Web-Locks fallback protect sequential stale writes", async () => {
  const env = environment(), a = tab(env, { locks: null }), b = tab(env, { locks: null });
  assert.equal(a.readInitial(), null);
  assert.equal(a.hasBaseline, false);
  b.readInitial();
  assert.equal(await a.write("first-world"), true);
  assert.equal(a.hasBaseline, true);
  assert.equal(await b.write("other-new-world"), false);
  assert.equal(env.value(), "first-world");
});
test("a denied initial read cannot later overwrite an unknown save", async () => {
  let denied = true, writes = 0;
  const guard = createAutosave({ key: "save", storage: {
    getItem() { if (denied) throw new Error("blocked"); return "existing"; },
    setItem() { writes++; },
  } });
  assert.throws(() => guard.readInitial(), /blocked/);
  denied = false;
  await assert.rejects(() => guard.write("unexpected"), /baseline unavailable/);
  assert.equal(writes, 0);
});
test("failed write maintains original baseline and does not invent a conflict", async () => {
  const env = environment("initial");
  let failing = true;
  const a = tab(env, { storage: {
    getItem: env.storage.getItem,
    setItem(...args) { if (failing) throw new Error("quota"); env.storage.setItem(...args); },
  } });
  a.readInitial();
  await assert.rejects(() => a.write("next"), /quota/);
  assert.equal(a.conflicted, false);
  assert.equal(env.value(), "initial");
  failing = false;
  assert.equal(await a.write("next"), true);
});
