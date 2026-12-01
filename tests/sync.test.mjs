import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../sync.js', import.meta.url), 'utf8');
const canonical = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x);
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
async function fixture(shared = true, hasAccess = true, expired = false, blocked = false, recoveryMode = false) {
  const S = { baby: { name: '아기' }, items: {}, gaps: {}, events: [{ id: 'old', type: 'sleep', start: 1, end: null }] };
  const meta = canonical({ baby: S.baby, items: S.items, gaps: S.gaps });
  const saved = shared ? { fid: 'AAAAAAAAAA', cursor: 1000000, synced: { old: canonical(S.events[0]) }, meta } : {};
  const values = new Map([['babylog-sync-v1', JSON.stringify(saved)]]), timers = new Map();
  const snapshots = [], commits = [], notifications = [], observations = [], joins = [], pulls = [], transactions = [];
  const serverEvents = new Map([['old', {...S.events[0]}]]);
  if (blocked) S.events = [];
  const app = { state: S, writesBlocked: blocked, canRecoverFamily: recoveryMode, refresh() {}, applyRemote: f => f(S), toast() {},
    restoreFamily(restored) { Object.assign(S, restored); this.writesBlocked = false; this.canRecoverFamily = false; return true; } };
  const F = { Timestamp: { fromMillis: n => n }, serverTimestamp: () => 'SERVER',
    collection: (...args) => args.slice(1).join('/'), doc: (...args) => args.slice(1).join('/'),
    where: (...args) => args, orderBy: v => v, query: (...args) => args,
    onSnapshot(target, ...args) {
      const [cb, error] = args.slice(-2);
      snapshots.push({ target, cb, error, options: args.length === 3 ? args[0] : {} });
      return () => {};
    },
    async getDocFromServer() {
      if (!hasAccess) throw { code: 'permission-denied' };
      return { data: () => ({ meta: JSON.parse(meta) }) };
    },
    getDocsFromServer() { return new Promise(resolve => pulls.push(resolve)); },
    async runTransaction(db, save) {
      const writes = [];
      const result = await save({
        async get(ref) { const data = serverEvents.get(ref.split('/').at(-1)); return { data: () => data }; },
        set(ref, data) { writes.push({ ref, data }); },
      });
      transactions.push(writes);
      return result;
    },
    async setDoc(target, data) { joins.push({ target, data }); hasAccess = true; },
    writeBatch() { const writes = []; return { set: (ref, data) => writes.push({ ref, data }), update: (ref, data) => writes.push({ ref, data }),
      commit() { return new Promise((resolve, reject) => commits.push({ writes, resolve, reject })); } }; },
  };
  const auth = { currentUser: { uid: 'me' }, async authStateReady() {} };
  const A = {
    async getIdToken() { if (expired) throw { code: 'auth/user-token-expired' }; return 'token'; },
    async signOut(a) { a.currentUser = null; },
    async signInAnonymously(a) { a.currentUser = { uid: 'replacement' }; return { user: a.currentUser }; },
  };
  const context = { window: { BabyApp: app }, localStorage: { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) },
    A, F, db: {}, auth, crypto: globalThis.crypto,
    setTimeout(f, delay) { const id = { delay }; timers.set(id, f); return id; }, clearTimeout: id => timers.delete(id),
    notifyModule: { notifyFamily: (...v) => notifications.push(v), observeFamily: (...v) => observations.push(v), retryPending() {} },
  };
  vm.runInNewContext(source.slice(source.indexOf("const LS = 'babylog-sync-v1'"))
    .replaceAll("import('./push-server/web-notify.js')", 'Promise.resolve(notifyModule)'), context);
  await tick();
  return { S, app, snapshots, commits, notifications, observations, joins, pulls, transactions, serverEvents,
    syncNow: () => context.window.BabySync.syncNow(),
    status: () => context.window.BabySync.status(),
    conflicts: () => context.window.BabySync.conflicts(),
    resolveConflict: (id, serverKey, source) => context.window.BabySync.resolveConflict(id, serverKey, source),
    readRecords(records = []) {
      for (const data of records) serverEvents.set(data.id, data);
      pulls.at(-1)({ docs: records.map(data => ({ id: data.id, metadata: { hasPendingWrites: false }, data: () => data })) });
    },
    expireRefresh() { for (const [id, f] of timers) if (id.delay === 12000) { timers.delete(id); f(); } },
    usage: () => context.window.BabySync.usage(),
    async save() { context.window.BabySync.local(S); for (const [id, f] of [...timers]) { timers.delete(id); f(); } await tick(); } };
}
test('unreadable local records cannot become family tombstones at startup or on save', async () => {
  const f = await fixture(true, true, false, true);
  await f.save();
  assert.equal(f.commits.length, 0);
  assert.equal(f.snapshots.length, 0);
  assert.equal(await f.syncNow(), false);
});

test('a known family restores from server reads without uploads or membership changes', async () => {
  const f = await fixture(true, true, false, true, true);
  assert.equal(f.pulls.length, 1);
  assert.equal(f.snapshots.length, 0);
  f.readRecords([{ id: 'old', type: 'sleep', start: 1, end: null }, { id: 'deleted', del: true }]);
  await tick();
  assert.equal(f.S.onboarded, true);
  assert.deepEqual(Array.from(f.S.events, ev => ev.id), ['old']);
  assert.equal(f.status().state, 'on');
  assert.equal(f.commits.length, 0);
  assert.equal(f.transactions.length, 0);
  assert.equal(f.joins.length, 0);
});

test('a restored phone copy cannot recreate a deleted family record during recovery or the next save', async () => {
  const f = await fixture(true, true, false, true, true);
  f.S.events.push({ id: 'old', type: 'sleep', start: 1, end: null });
  f.readRecords([{ id: 'old', del: true }]);
  await tick();
  assert.equal(f.status().conflicts, 1);
  assert.equal(f.conflicts()[0].server, null);
  assert.equal(f.commits.length, 0);
  f.S.events.push({ id: 'new', type: 'diaper', start: 10 });
  await f.save();
  assert.deepEqual(Array.from(f.commits[0].writes, write => write.data.id), ['new']);
});
test('401 changed records notify once only after both batches succeed', async () => {
  const f = await fixture();
  for (let i = 0; i < 401; i++) f.S.events.push({ id: 'e' + i, type: 'diaper', start: i + 10 });
  await f.save(); assert.equal(f.commits.length, 2);
  f.commits[0].resolve(); await tick(); assert.equal(f.notifications.length, 0);
  f.commits[1].resolve(); await tick(); assert.equal(f.notifications.length, 1);
});
test('partial batch failure does not announce unsaved state', async () => {
  const f = await fixture();
  for (let i = 0; i < 401; i++) f.S.events.push({ id: 'e' + i, type: 'diaper', start: i + 10 });
  await f.save(); f.commits[0].resolve(); f.commits[1].reject({ code: 'unavailable' }); await tick();
  assert.equal(f.notifications.length, 0);
});
test('partner update invalidates widget comparison without uploading or sending', async () => {
  const f = await fixture();
  f.snapshots[0].cb({ metadata: { fromCache: false }, docChanges: () => [{ type: 'added', doc: { id: 'partner',
    metadata: { hasPendingWrites: false }, data: () => ({ id: 'partner', type: 'sleep', start: 20, end: null, by: 'them', u: { toMillis: () => 1000001 } }) } }] });
  await tick(); assert.equal(f.observations.length, 1); assert.equal(f.commits.length, 0); assert.equal(f.notifications.length, 0);
  assert.equal(f.S.events.find(e => e.id === 'partner').end, null);
});
test('old events stay local and deletion still uses the old tombstone contract', async () => {
  const f = await fixture(); f.S.events.push({ id: 'new', type: 'sleep', start: 100, end: null }); await f.save();
  assert.equal(f.S.events[0].id, 'old'); assert.equal(f.commits[0].writes[0].data.end, null);
  f.commits[0].resolve(); await tick(); f.S.events = f.S.events.filter(e => e.id !== 'old'); await f.save();
  assert.equal(f.commits[1].writes[0].data.del, true); assert.equal(f.commits[1].writes[0].data.id, 'old');
});
test('unshared save and UI refresh use no server paths', async () => {
  const f = await fixture(false); f.S.events.push({ id: 'local', start: 3, type: 'diaper' }); await f.save();
  for (let i = 0; i < 20; i++) f.app.refresh();
  assert.equal(f.snapshots.length, 0); assert.equal(f.commits.length, 0); assert.equal(f.notifications.length, 0);
});
test('usage counter: uploads count writes, server snapshots count reads, cache snapshots are free', async () => {
  const f = await fixture();
  f.snapshots[0].cb({ metadata: { fromCache: true }, docChanges: () => [] });
  f.snapshots[0].cb({ metadata: { fromCache: false }, docChanges: () => [] });
  f.S.events.push({ id: 'a', type: 'diaper', start: 5 }, { id: 'b', type: 'diaper', start: 6 }); await f.save();
  f.commits[0].resolve(); await tick();
  const u = f.usage();
  assert.equal(u.writes, 2);
  assert.equal(u.reads, 2 + 1); // 빈 첫 조회 1 + 규칙 확인 1, 올리기 규칙 확인 1
  assert.match(u.day, /^\d{4}-\d{2}-\d{2}$/);
});
test('partner update does not erase a local sleep end that is not uploaded yet', async () => {
  // 갤럭시가 밤에 '깼어요'를 눌렀지만 절전으로 아직 못 올린 사이, 다른 휴대폰이 같은 수면을 고쳐 올린 경우
  const f = await fixture();
  f.S.events[0].end = 500;
  f.snapshots[0].cb({ metadata: { fromCache: false }, docChanges: () => [{ type: 'modified', doc: { id: 'old',
    metadata: { hasPendingWrites: false }, data: () => ({ id: 'old', type: 'sleep', start: 1, end: 900, by: 'them', u: { toMillis: () => 1000002 } }) } }] });
  await f.save();
  assert.equal(f.S.events[0].end, 500);
  assert.equal(f.commits.length, 1); assert.equal(f.commits[0].writes[0].data.end, 500);
});
test('partner update still applies when this phone did not change the record', async () => {
  const f = await fixture();
  f.snapshots[0].cb({ metadata: { fromCache: false }, docChanges: () => [{ type: 'modified', doc: { id: 'old',
    metadata: { hasPendingWrites: false }, data: () => ({ id: 'old', type: 'sleep', start: 1, end: 900, by: 'them', u: { toMillis: () => 1000002 } }) } }] });
  await f.save();
  assert.equal(f.S.events[0].end, 900); assert.equal(f.commits.length, 0);
});
const remote = (f, data) => f.snapshots[0].cb({ metadata: { fromCache: false }, docChanges: () => [{ type: 'modified', doc: { id: 'old',
  metadata: { hasPendingWrites: false }, data: () => ({ id: 'old', type: 'sleep', start: 1, by: 'them', u: { toMillis: () => 1000003 }, ...data }) } }] });
test('a late wake tap from a stale phone does not move an earlier wake', async () => {
  // 아내가 08:21에 깼어요 → 남편 아이폰 위젯이 늦게 바뀌어 08:34에 또 깼어요
  const f = await fixture();
  Object.assign(f.S.events[0], { end: 821, tap: 821 }); await f.save(); f.commits[0].resolve(); await f.save();
  remote(f, { end: 834, tap: 834 }); await f.save();
  assert.equal(f.S.events[0].end, 821);
  assert.equal(f.commits.at(-1).writes[0].data.end, 821);
});
test('the phone that tapped late takes the earlier wake tap', async () => {
  const f = await fixture();
  Object.assign(f.S.events[0], { end: 834, tap: 834 });
  remote(f, { end: 821, tap: 821 }); await f.save();
  assert.equal(f.S.events[0].end, 821); assert.equal(f.commits.length, 0);
});
test('an edited (not tapped) later wake time is still accepted', async () => {
  const f = await fixture();
  Object.assign(f.S.events[0], { end: 821, tap: 821 }); await f.save(); f.commits[0].resolve(); await f.save();
  remote(f, { end: 840 }); await f.save();
  assert.equal(f.S.events[0].end, 840);
});


const partner = { id: 'partner', type: 'diaper', start: 30, by: 'them', u: { toMillis: () => 1000004 } };

test('manual sync reads family records before applying or uploading anything', async () => {
  const f = await fixture();
  f.S.events.push({ id: 'offline-feed', type: 'feed', start: 35, ml: 150 });
  const refresh = f.syncNow(); await tick();
  assert.equal(f.pulls.length, 1);
  assert.equal(f.transactions.length, 0);
  assert.equal(f.commits.length, 0);
  assert.equal(f.status().refreshing, true);
  f.readRecords([partner]);
  assert.equal(await refresh, true);
  assert.equal(f.S.events.length, 3);
  assert.equal(f.transactions[0][0].data.id, 'offline-feed');
  assert.equal(f.status().refreshing, false);
  assert.equal(f.joins.length, 0);
});

test('manual sync restores only this device membership after permission is denied', async () => {
  const f = await fixture(true, false);
  f.S.events.push({ id: 'offline-feed', type: 'feed', start: 35, ml: 150 });
  const refresh = f.syncNow(); await tick();
  assert.equal(f.joins[0].target, 'families/AAAAAAAAAA/members/me');
  f.readRecords();
  assert.equal(await refresh, true);
  assert.equal(f.transactions[0][0].data.id, 'offline-feed');
  assert.equal(f.status().state, 'on');
});

test('an expired Firebase UID is replaced while the existing family and local records survive', async () => {
  const f = await fixture(true, false, true);
  f.S.events.push({ id: 'pending-feed', type: 'feed', start: 35, ml: 150 });
  const refresh = f.syncNow(); await tick();
  assert.equal(f.joins[0].target, 'families/AAAAAAAAAA/members/replacement');
  assert.equal(f.status().pending, 1);
  assert.equal(f.status().lastSync, null);
  f.readRecords();
  assert.equal(await refresh, true);
  assert.equal(f.status().fid, 'AAAAAAAAAA');
  assert.equal(f.status().pending, 0);
  assert.ok(f.status().lastSync > 0);
  assert.equal(f.transactions[0][0].data.by, 'replacement');
  assert.equal(f.S.events.length, 2);
});

test('manual comparison protects simultaneous edits from both sides', async () => {
  const f = await fixture();
  f.S.events[0].end = 829;
  const refresh = f.syncNow(); await tick();
  f.readRecords([{ id: 'old', type: 'sleep', start: 1, end: 840 }]);
  assert.equal(await refresh, true);
  assert.equal(f.S.events[0].end, 829);
  assert.equal(f.transactions.length, 0);
  assert.equal(f.status().lastSync, null);
  const [conflict] = f.conflicts();
  assert.equal(conflict.local.end, 829);
  assert.equal(conflict.server.end, 840);
  await f.save();
  assert.equal(f.commits.length, 0);
  assert.equal(await f.resolveConflict('old', conflict.serverKey, 'server'), true);
  assert.equal(f.S.events[0].end, 840);
  assert.equal(f.conflicts().length, 0);
});

test('manual transaction protects a server change made after the first comparison', async () => {
  const f = await fixture();
  f.S.events[0].end = 829;
  const refresh = f.syncNow(); await tick();
  f.readRecords();
  f.serverEvents.set('old', { id: 'old', type: 'sleep', start: 1, end: 855 });
  assert.equal(await refresh, true);
  assert.equal(f.transactions[0].length, 0);
  assert.equal(f.conflicts()[0].server.end, 855);
  assert.equal(f.S.events[0].end, 829);
});

test('manual sync times out without losing records and can be retried', async () => {
  const f = await fixture();
  const refresh = f.syncNow(); await tick();
  f.expireRefresh();
  assert.equal(await refresh, false);
  assert.equal(f.status().state, 'err');
  const retry = f.syncNow(); await tick();
  f.readRecords();
  assert.equal(await retry, true);
  assert.equal(f.S.events.length, 1);
});
