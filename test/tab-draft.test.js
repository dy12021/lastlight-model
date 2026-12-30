import test from "node:test";
import assert from "node:assert/strict";
import { createAutosave } from "../src/ui/autosave.js";
import { createTabDraftStore, worldStamp } from "../src/ui/tab-draft.js";

function memory() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, raw) => values.set(key, raw),
    removeItem: (key) => values.delete(key),
  };
}
function draftStore(storage, guard) {
  return createTabDraftStore({ storage, key: "draft", revision: () => guard.revision });
}
test("drafts survive reload at same world version with both caret states", async () => {
  const shared = memory(), tab = memory();
  const a = createAutosave({ storage: shared, key: "world" });
  a.readInitial();
  const value = { input: { text: "template", start: 2, end: 2 }, previousDraft: { text: "unsent", caret: 3 }, toolDrafts: { read: { path: "synthetic" } } };
  assert.equal(await a.write("original world"), true);
  assert.equal(draftStore(tab,a).write(value), true);
  assert.equal(shared.getItem("world"), "original world");
  const reloaded = createAutosave({ storage: shared, key: "world" });
  reloaded.readInitial();
  assert.deepEqual(draftStore(tab,reloaded).read(), value);
  assert.equal(draftStore(memory(),reloaded).read(), null);
});
test("stale drafts remain independent and cannot rebase onto a newer world", async () => {
  const shared = memory(), tab = memory();
  shared.setItem("world", "initial");
  const a = createAutosave({ storage: shared, key: "world" });
  const b = createAutosave({ storage: shared, key: "world" });
  a.readInitial(); b.readInitial();
  const draft = draftStore(tab,a);
  assert.equal(draft.write({ input: { text: "old" } }), true);
  await b.write("new world");
  assert.equal(a.check(), false);
  assert.equal(draft.write({ input: { text: "typed after conflict" } }), true);
  assert.equal(shared.getItem("world"), "new world");
  const fresh = createAutosave({ storage: shared, key: "world" });
  fresh.readInitial();
  assert.equal(draftStore(tab,fresh).read(), null);
  assert.equal(tab.getItem("draft"), null);
});
test("only changed revisions invalidate drafts; missing storage degrades without world writes", async () => {
  assert.equal(worldStamp("same"), worldStamp("same"));
  assert.notEqual(worldStamp("ab"), worldStamp("ba"));
  assert.equal(worldStamp(null), null);
  const storage = memory(), guard = createAutosave({ storage, key: "world" });
  guard.readInitial();
  const tabs = memory(), draft = draftStore(tabs,guard);
  assert.equal(draft.write({ input: { text: "no loaded version" } }), false);
  assert.equal(tabs.getItem("draft"), null);
  await guard.write("first");
  const rejected = createTabDraftStore({ storage: { setItem() { throw Error("quota") }, getItem() { throw Error("denied") } }, key: "draft", revision: () => guard.revision });
  assert.equal(rejected.write({ input: { text: "local" } }), false);
  assert.equal(rejected.read(), null);
  assert.equal(storage.getItem("world"), "first");
});
