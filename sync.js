// 가족 공유 (Firebase 무료 Spark 요금제, 서버 코드 없음)
// - 기록은 항상 기기에 먼저 저장하고, 바뀐 기록만 Firestore에 올림
// - 받을 때도 마지막으로 받은 시각 이후에 바뀐 기록만 받음 (읽기 횟수 절약)
// - 한도 초과·오프라인이면 동기화만 멈추고 앱은 그대로 동작
const V = '10.12.2';
const base = `https://www.gstatic.com/firebasejs/${V}/`;
const [{ initializeApp }, A, F] = await Promise.all([
  import(base + 'firebase-app.js'),
  import(base + 'firebase-auth.js'),
  import(base + 'firebase-firestore.js'),
]);

const cfg = window.FIREBASE_CONFIG;
const app = initializeApp(cfg);
const auth = A.getAuth(app);
const db = F.initializeFirestore(app, { ignoreUndefinedProperties: true });
if (cfg.emulator) {
  A.connectAuthEmulator(auth, 'http://' + cfg.emulator.auth, { disableWarnings: true });
  const [h, p] = cfg.emulator.firestore.split(':');
  F.connectFirestoreEmulator(db, h, +p);
}

const LS = 'babylog-sync-v1';
const META_KEYS = ['baby', 'items', 'gaps'];
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I 제외
const App = window.BabyApp;

// fid: 가족 코드, cursor: 마지막으로 받은 서버 시각(ms), synced: 서버와 같은 상태로 확인된 기록 {id: 정렬JSON}
let st = { fid: null, cursor: 0, synced: {}, meta: null, conflicts: {} };
try { Object.assign(st, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (_) {}
const persist = () => { try { localStorage.setItem(LS, JSON.stringify(st)); } catch (_) {} };

st.conflicts ||= {};
let state = 'off', error = '', busy = false, unsubs = [], listenerEpoch = 0, manualSync = null;

// ---------- 사용량 세기 (대략값) ----------
// Firebase 콘솔은 전체 합계만 보여 줘서, 이 휴대폰이 쓴 Firestore 읽기·쓰기를 스스로 세어 알림 서버에 몇 시간에 한 번 보냄.
// 보내는 것: 가족코드, 휴대폰 무작위 번호, 날짜, 읽기·쓰기 횟수뿐. 기록 내용·아기 정보는 보내지 않음.
// 하루 = UTC 날짜(한국 아침 9시 시작). 셈은 요금 규칙을 따라 대략 맞춤: 받은 문서 1개 = 읽기 1, 빈 결과도 읽기 1,
// 규칙의 가족 확인(exists) = 읽기 1, 올린 문서 1개 = 쓰기 1.
const UL = 'babylog-usage-v1';
const today = () => new Date().toISOString().slice(0, 10);
let use = { dev: null, day: today(), reads: 0, writes: 0, prev: null, sentAt: 0 };
try { Object.assign(use, JSON.parse(localStorage.getItem(UL) || '{}')); } catch (_) {}
if (!use.dev) { const a = new Uint32Array(2); crypto.getRandomValues(a); use.dev = Array.from(a, n => n.toString(36).padStart(7, '0').slice(-7)).join(''); }
let useTimer = null;
// 베타 테스터 번호(설정에서 코드를 넣은 휴대폰만). 테스터는 가족 공유를 안 써도 하루 기록 개수를 보냄
const testerNo = () => {
  if (typeof navigator !== 'undefined' && /BabylogIOS/.test(navigator.userAgent || '')) return 0; // 아이폰 앱은 테스터 번호를 쓰지 않음
  try { const n = +localStorage.getItem('babylog-v1-tester'); return n >= 1 && n <= 99 ? n : 0; }
  catch (_) { return 0; }
};
// 그 날(UTC) 이 휴대폰에서 남긴 기록 개수 (기록 내용은 보내지 않고 개수만)
function evCount(day) {
  const dev = localStorage.getItem('babylog-v1-device'), from = Date.parse(day + 'T00:00:00Z'), to = from + 864e5;
  return ((App.state && App.state.events) || []).filter(e => e.by === dev && e.start >= from && e.start < to).length;
}
function rollDay() {
  const d = today(); if (use.day === d) return;
  use.prev = use.reads || use.writes || testerNo() ? { day: use.day, reads: use.reads, writes: use.writes } : null;
  use.day = d; use.reads = 0; use.writes = 0; use.sentAt = 0;
}
function tally(reads, writes = 0) {
  rollDay();
  use.reads += reads; use.writes += writes;
  try { localStorage.setItem(UL, JSON.stringify(use)); } catch (_) {}
  clearTimeout(useTimer); useTimer = setTimeout(reportUsage, 5000);
}
async function reportUsage() {
  if (App.writesBlocked) return;
  const fid = st.fid, tc = testerNo(); if (!fid && !tc) return;
  rollDay();
  const sends = [];
  if (use.prev) sends.push(use.prev);
  if ((use.reads || use.writes || tc) && Date.now() - use.sentAt > 3 * 3600e3) sends.push({ day: use.day, reads: use.reads, writes: use.writes });
  if (!sends.length) return;
  const m = await import('./push-server/web-notify.js').catch(() => null); if (!m || !m.sendUsage) return;
  for (const u of sends) {
    const extra = tc ? { tc, ev: evCount(u.day) } : {};
    if (!await m.sendUsage({ ...(fid ? { fid } : {}), dev: use.dev, ...u, ...extra }).catch(() => false)) return;
    if (u === use.prev) use.prev = null; else use.sentAt = Date.now();
    try { localStorage.setItem(UL, JSON.stringify(use)); } catch (_) {}
  }
}
const pendingUploads = new Map();
const inflight = {}; // 올리는 중인 기록 {id: 정렬JSON}
const setState = (s, e = '') => { state = s; error = e; App.refresh(); };
const unsentCount = () => st.fid && !App.writesBlocked ? eventWrites(App.state, null, true).length : 0;
function markSynced() {
  if (unsentCount() || Object.keys(st.conflicts || {}).length) return false;
  st.lastSync = Date.now();
  persist();
  return true;
}

const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x))
  ? Object.keys(x).sort().reduce((o, key) => (o[key] = x[key], o), {}) : x);
const strip = d => { const o = { ...d }; delete o.u; delete o.del; delete o.by; return o; };
const metaOf = S => canon(Object.fromEntries(META_KEYS.map(k => [k, S[k]])));

function errText(e) {
  const c = (e && e.code) || '';
  if (c === 'sync-timeout') return '서버 응답이 늦어요. 연결을 확인하고 다시 시도해 주세요';
  if (c.includes('resource-exhausted')) return '오늘 무료 사용량을 다 써서 동기화가 잠시 멈췄어요. 기록은 이 휴대폰에 저장돼요';
  if (c.includes('permission-denied')) return '이 가족에 접근할 수 없어요. 초대코드를 확인해 주세요';
  if (c.includes('unavailable') || c.includes('network')) return '인터넷 연결이 없어 동기화를 기다리는 중이에요';
  return '동기화 오류: ' + (c || (e && e.message) || '알 수 없음');
}

async function uid() {
  if (auth.currentUser) return auth.currentUser.uid;
  await auth.authStateReady();
  if (auth.currentUser) return auth.currentUser.uid;
  return (await A.signInAnonymously(auth)).user.uid;
}

function code() {
  const a = new Uint32Array(10); crypto.getRandomValues(a);
  return Array.from(a, n => ALPHA[n % ALPHA.length]).join('');
}

// ---------- 올리기 ----------
let pushTimer = null, pushState = null; // 기다리는 올리기와 그때의 기록 (예시 데이터로 바뀐 뒤에도 그 기록을 올림)
function local(S) {
  if (testerNo() && !S.sample) { clearTimeout(useTimer); useTimer = setTimeout(reportUsage, 5000); }
  if (!st.fid || S.sample || App.writesBlocked) return;
  if (manualSync) { manualSync.changed = true; return; }
  clearTimeout(pushTimer); pushState = S;
  pushTimer = setTimeout(() => { pushTimer = null; push(S); }, 400);
}
// 기다리는 올리기를 바로 보냄. 기록 직후 화면을 끄거나 앱을 내리면 휴대폰이 웹 화면을 멈춰서
// 0.4초 기다리던 올리기가 다음에 앱을 열 때까지(밤새) 안 나가고, 그 사이 배우자 휴대폰은 모른 채 따로 '잠듦'을 누를 수 있었음 (10/31)
function flush() {
  if (!pushTimer) return;
  clearTimeout(pushTimer); pushTimer = null;
  if (pushState && !pushState.sample) push(pushState);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  addEventListener('pagehide', flush);
}
function eventWrites(S, me, includeInflight = false) {
  const writes = [], seen = new Set();
  for (const ev of S.events) {
    seen.add(ev.id);
    if (st.conflicts?.[ev.id]) continue;
    const c = canon(ev);
    if (st.synced[ev.id] !== c && (includeInflight || inflight[ev.id] !== c)) writes.push([ev.id, c, { ...ev, u: F.serverTimestamp(), del: false, by: me }]);
  }
  for (const id of Object.keys(st.synced)) {
    if (!seen.has(id) && !st.conflicts?.[id] && st.synced[id] !== 'DEL' && (includeInflight || inflight[id] !== 'DEL')) {
      writes.push([id, 'DEL', { id, u: F.serverTimestamp(), del: true, by: me }]);
    }
  }
  return writes;
}

async function push(S) {
  const fid = st.fid; if (!fid || manualSync || S.sample || App.writesBlocked) return;
  let me;
  try { me = await uid(); }
  catch (e) { if (st.fid === fid) setState('err', errText(e)); return e; }
  if (st.fid !== fid || manualSync || App.writesBlocked) return;
  const writes = eventWrites(S, me);
  const m = metaOf(S), metaChanged = st.meta !== m && inflight.__meta !== m;
  if (!writes.length && !metaChanged) return;
  const commits = [];
  for (let i = 0; i < writes.length || (i === 0 && metaChanged); i += 400) {
    const chunk = writes.slice(i, i + 400), b = F.writeBatch(db);
    chunk.forEach(([id, c, data]) => { inflight[id] = c; b.set(F.doc(db, 'families', fid, 'events', id), data); });
    const withMeta = i === 0 && metaChanged;
    if (withMeta) { inflight.__meta = m; b.update(F.doc(db, 'families', fid), { meta: JSON.parse(m), mu: F.serverTimestamp(), mby: me }); }
    tally(1); // 규칙의 가족 확인 (한 번에 올리는 묶음당 1번)
    commits.push(b.commit().then(() => {
      tally(0, chunk.length + (withMeta ? 1 : 0));
      if (st.fid !== fid) return;
      chunk.forEach(([id, c]) => { st.synced[id] = c; if (inflight[id] === c) delete inflight[id]; });
      if (withMeta) { st.meta = m; if (inflight.__meta === m) delete inflight.__meta; }
      persist();
    }, e => {
      chunk.forEach(([id, c]) => { if (inflight[id] === c) delete inflight[id]; });
      if (withMeta && inflight.__meta === m) delete inflight.__meta;
      if (st.fid === fid) setState('err', errText(e));
      return e;
    }));
  }
  // 여러 배치의 일부만 저장된 상태를 알리지 않음. 한 논리적 저장당 최대 한 번.
  const uploaded = Promise.all(commits).then(results => {
    pendingUploads.delete(uploaded);
    const failed = results.find(Boolean);
    if (failed) return failed;
    if (st.fid === fid) {
      if (!manualSync) { markSynced(); setState('on'); }
      import('./push-server/web-notify.js').then(m => {
        if (st.fid === fid) m.notifyFamily(fid, App.state);
      }).catch(() => {});
    }
  });
  pendingUploads.set(uploaded, fid);
  return uploaded;
}

// ---------- 받기 ----------
function recoverWidget(fid, remote = false) {
  import('./push-server/web-notify.js').then(m => {
    if (st.fid !== fid) return;
    if (remote) m.observeFamily(fid, App.state);
    m.retryPending();
  }).catch(() => {});
}
function stopListening() {
  listenerEpoch++;
  unsubs.forEach(unsubscribe => unsubscribe());
  unsubs = [];
}

function eventQuery(fid) {
  // 마지막 서버 시각보다 5분 겹쳐 읽는다. 동일한 기록 ID는 한 번만 적용한다.
  const since = F.Timestamp.fromMillis(Math.max(0, st.cursor - 5 * 60000));
  return F.query(F.collection(db, 'families', fid, 'events'), F.where('u', '>', since), F.orderBy('u'));
}

function recordKey(data) {
  return !data || data.del ? 'DEL' : canon(strip(data));
}

function applyEventDocs(docs, compare = false) {
  if (!docs.length) return false;
  let keep = false;
  App.applyRemote(S => {
    const records = new Map(S.events.map(ev => [ev.id, ev]));
    for (const doc of docs) {
      const data = doc.data(), id = doc.id;
      if (!data) continue;
      if (data.u) st.cursor = Math.max(st.cursor, data.u.toMillis());
      const previous = st.synced[id], remote = recordKey(data), here = records.get(id);
      const localValue = here ? canon(here) : 'DEL';
      const ev = data.del ? null : strip(data);
      const same = here && ev && here.start === ev.start && here.end != null && ev.end != null;
      st.synced[id] = remote;
      if (st.conflicts?.[id]) {
        if (localValue === remote) delete st.conflicts[id];
        continue;
      }
      if (same && ev.tap === ev.end && here.end < ev.end) { keep = true; continue; }
      if (compare) {
        const localChanged = previous === undefined ? !!here : localValue !== previous;
        if (localChanged && localValue !== remote) {
          if (previous !== remote) (st.conflicts ||= {})[id] = true;
          continue;
        }
      }
      if (!ev) { records.delete(id); continue; }
      // 일상 자동 동기화는 먼저 눌린 '깼어요'·'끝' 시각과 미전송 수정값을 보존한다.
      if (!compare) {
        const localTapLater = same && here.tap === here.end && ev.end < here.end;
        const mine = auth.currentUser && data.by === auth.currentUser.uid;
        if (!localTapLater && here && localValue !== remote && localValue !== previous && (mine || previous !== undefined)) {
          keep = true;
          continue;
        }
      }
      records.set(id, ev);
    }
    S.events = [...records.values()];
  }, 'sync');
  persist();
  return keep;
}

function listen() {
  stopListening();
  const fid = st.fid;
  if (!fid || App.writesBlocked) return;
  const epoch = listenerEpoch;
  const active = () => st.fid === fid && listenerEpoch === epoch && !manualSync;
  const failed = e => { if (active()) setState('err', errText(e)); };
  let firstEvents = true, firstMeta = true;
  unsubs.push(F.onSnapshot(eventQuery(fid), snap => {
    if (!active()) return;
    const fromServer = !snap.metadata.fromCache;
    const initialServerRead = firstEvents;
    const changes = snap.docChanges().filter(ch => !ch.doc.metadata.hasPendingWrites);
    if (fromServer) {
      if (firstEvents || changes.length) tally(firstEvents ? Math.max(1, changes.length) + 1 : changes.length);
      firstEvents = false;
    }
    const docs = changes.filter(ch => ch.type !== 'removed').map(ch => ch.doc);
    if (applyEventDocs(docs)) local(App.state);
    if (fromServer) {
      const ready = initialServerRead || docs.length || !st.lastSync;
      if (ready) markSynced();
      if (state !== 'on' || ready) setState('on');
      recoverWidget(fid, !!docs.length);
    }
  }, failed));
  unsubs.push(F.onSnapshot(F.doc(db, 'families', fid), snap => {
    if (!active()) return;
    const d = snap.data();
    if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) { tally(firstMeta ? 2 : 1); firstMeta = false; }
    if (!d || !d.meta || snap.metadata.hasPendingWrites) return;
    const m = canon(d.meta); if (m === st.meta) return;
    st.meta = m; persist();
    App.applyRemote(S => { for (const k of META_KEYS) if (d.meta[k] !== undefined) S[k] = d.meta[k]; }, 'sync');
    if (!snap.metadata.fromCache) recoverWidget(fid, true);
  }, failed));
}

async function checkMembership(fid, active) {
  const family = F.doc(db, 'families', fid);
  let me = await uid();
  if (!active()) return me;
  try {
    await F.getDocFromServer(family);
    tally(2);
  } catch (e) {
    if (!active() || !e.code?.includes('permission-denied')) throw e;
    const current = auth.currentUser;
    if (current) {
      try { await A.getIdToken(current, true); }
      catch (authError) {
        if (!['auth/user-token-expired', 'auth/user-not-found', 'auth/invalid-user-token'].includes(authError.code)) throw authError;
        if (auth.currentUser?.uid === current.uid && active()) await A.signOut(auth);
      }
      if (!active()) return me;
      me = await uid();
    }
    if (!active()) return me;
    try {
      await F.setDoc(F.doc(db, 'families', fid, 'members', me), { joinedAt: F.serverTimestamp() });
      tally(1, 1);
    } catch (joinError) {
      if (!active() || !joinError.code?.includes('permission-denied')) throw joinError;
      await F.getDocFromServer(family);
      tally(2);
    }
  }
  return me;
}

async function sendCheckedEvents(fid, me, active) {
  const writes = eventWrites(App.state, me);
  let didWrite = false;
  for (let i = 0; i < writes.length && active(); i += 80) {
    const changes = writes.slice(i, i + 80).map(([id, value, data]) => ({
      id, value, data, expected: st.synced[id] ?? 'DEL', ref: F.doc(db, 'families', fid, 'events', id),
    }));
    const result = await F.runTransaction(db, async tx => {
      const docs = await Promise.all(changes.map(change => tx.get(change.ref)));
      if (!active()) return null;
      return changes.map((change, n) => {
        const server = recordKey(docs[n].data());
        const write = server === change.expected && server !== change.value;
        const conflict = server !== change.expected && server !== change.value;
        if (write) tx.set(change.ref, change.data);
        return { id: change.id, value: conflict ? server : change.value, conflict, write };
      });
    });
    if (!result || st.fid !== fid) return;
    for (const item of result) {
      st.synced[item.id] = item.value;
      if (item.conflict) (st.conflicts ||= {})[item.id] = true;
    }
    const wrote = result.filter(item => item.write).length;
    tally(changes.length + 1, wrote);
    didWrite ||= wrote > 0;
    persist();
  }
  if (didWrite && st.fid === fid) import('./push-server/web-notify.js').then(m => {
    if (st.fid === fid) m.notifyFamily(fid, App.state);
  }).catch(() => {});
}

async function syncNow() {
  const fid = st.fid;
  if (App.writesBlocked) return App.canRecoverFamily ? recoverFamily() : false;
  if (!fid || App.state.sample || busy || manualSync) return false;
  const attempt = { changed: !!pushTimer };
  manualSync = attempt;
  clearTimeout(pushTimer); pushTimer = null;
  stopListening();
  const active = () => manualSync === attempt && st.fid === fid;
  App.refresh();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject({ code: 'sync-timeout' }), 12000);
  });
  const synchronize = async () => {
    const pending = [...pendingUploads].filter(([, family]) => family === fid).map(([upload]) => upload);
    await Promise.allSettled(pending);
    if (!active()) return;
    const me = await checkMembership(fid, active);
    if (!active()) return;
    const snapshot = await F.getDocsFromServer(eventQuery(fid));
    if (!active()) return;
    const docs = snapshot.docs.filter(doc => !doc.metadata.hasPendingWrites);
    tally(Math.max(1, docs.length) + 1);
    applyEventDocs(docs, true);
    if (docs.length) recoverWidget(fid, true);
    const upload = sendCheckedEvents(fid, me, active);
    pendingUploads.set(upload, fid);
    try { await upload; } finally { pendingUploads.delete(upload); }
  };
  let synced = false;
  try {
    await Promise.race([synchronize(), deadline]);
    if (!active()) return false;
    state = 'on';
    error = '';
    markSynced();
    synced = true;
    return true;
  } catch (e) {
    if (active()) { state = 'err'; error = errText(e); }
    return false;
  } finally {
    clearTimeout(timer);
    manualSync = null;
    listen();
    if (synced && attempt.changed) local(App.state);
    App.refresh();
  }
}

function conflicts() {
  return Object.keys(st.conflicts || {}).map(id => {
    const serverKey = st.synced[id];
    return { id, serverKey, local: App.state.events.find(ev => ev.id === id) || null,
      server: serverKey && serverKey !== 'DEL' ? JSON.parse(serverKey) : null };
  });
}

async function resolveConflict(id, serverKey, source) {
  if (manualSync || !st.conflicts?.[id] || st.synced[id] !== serverKey) return false;
  const fid = st.fid;
  if (source === 'server') {
    App.applyRemote(S => {
      S.events = S.events.filter(ev => ev.id !== id);
      if (serverKey !== 'DEL') S.events.push(JSON.parse(serverKey));
    }, 'sync');
    delete st.conflicts[id];
    persist();
    return true;
  }
  delete st.conflicts[id];
  const synced = await syncNow();
  if (!synced && st.fid === fid) (st.conflicts ||= {})[id] = true;
  persist();
  return synced && !st.conflicts?.[id];
}

async function begin(fid) {
  st = { fid, cursor: 0, synced: {}, meta: null, conflicts: {} }; persist();
  listen();
  push(App.state); // 이 휴대폰에 있던 기록도 가족에 올림
}

async function recoverFamily(fid = st.fid) {
  if (!fid || busy || !App.writesBlocked) return false;
  busy = true; error = ''; App.refresh();
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject({ code: 'sync-timeout' }), 12000); });
    const read = async () => {
      await auth.authStateReady();
      if (!auth.currentUser) throw { code: 'permission-denied' };
      return Promise.all([
        F.getDocFromServer(F.doc(db, 'families', fid)),
        F.getDocsFromServer(F.collection(db, 'families', fid, 'events')),
      ]);
    };
    const [family, events] = await Promise.race([read(), deadline]);
    const meta = family.data()?.meta;
    if (!meta?.baby || typeof meta.baby !== 'object' || Array.isArray(meta.baby)) throw new Error('가족의 아기 정보를 읽지 못했어요');
    const docs = events.docs.filter(doc => !doc.metadata.hasPendingWrites);
    tally(Math.max(1, docs.length) + 3);
    const current = App.state;
    const sameFamily = st.fid === fid;
    const records = new Map((sameFamily && !current.sample ? current.events : []).map(event => [event.id, event]));
    const next = { fid, cursor: 0, synced: Object.create(null), meta: canon(meta), conflicts: Object.create(null) };
    for (const doc of docs) {
      const data = doc.data();
      if (!data) continue;
      const id = doc.id, remote = recordKey(data), local = records.get(id);
      next.cursor = Math.max(next.cursor, data.u?.toMillis() || 0);
      next.synced[id] = remote;
      if (local && canon(local) !== remote) {
        next.conflicts[id] = true;
      } else if (data.del) records.delete(id);
      else records.set(id, strip(data));
    }
    if (sameFamily) for (const id of records.keys()) {
      if (st.synced[id] !== undefined && !Object.hasOwn(next.synced,id)) {
        next.synced[id] = 'DEL'; next.conflicts[id] = true;
      }
    }
    const restored = { ...current, onboarded: true, sample: false, events: [...records.values()] };
    for (const key of META_KEYS) if (meta[key] !== undefined) restored[key] = meta[key];
    const previous = st;
    localStorage.setItem(LS, JSON.stringify(next));
    st = next;
    if (!App.restoreFamily(restored)) {
      st = previous; persist();
      throw new Error('복구한 기록을 이 휴대폰에 저장하지 못했어요');
    }
    markSynced();
    state = 'on';
    listen();
    App.toast('가족 기록을 복원했어요');
    return true;
  } catch (e) {
    state = 'err'; error = errText(e);
    return false;
  } finally {
    clearTimeout(timer); busy = false; App.refresh();
  }
}

window.BabySync = {
  status: () => ({ fid: st.fid, state, error, busy, refreshing: !!manualSync,
    lastSync: st.lastSync || null, pending: unsentCount(), conflicts: Object.keys(st.conflicts || {}).length }),
  syncNow,
  recover: () => App.canRecoverFamily ? recoverFamily() : false,
  conflicts,
  resolveConflict,
  usage: () => ({ day: use.day, reads: use.reads, writes: use.writes, prev: use.prev, sentAt: use.sentAt }),
  local,
  flush,
  async create() {
    if (App.writesBlocked) return;
    busy = true; error = ''; App.refresh();
    try {
      const me = await uid(), fid = code(), S = App.state;
      await F.setDoc(F.doc(db, 'families', fid), { createdBy: me, createdAt: F.serverTimestamp(), meta: JSON.parse(metaOf(S)), mu: F.serverTimestamp(), mby: me });
      await F.setDoc(F.doc(db, 'families', fid, 'members', me), { joinedAt: F.serverTimestamp() });
      tally(1, 2);
      await begin(fid); st.meta = metaOf(S); persist();
      App.toast('가족을 만들었어요. 초대코드를 배우자에게 보내세요');
    } catch (e) { error = errText(e); state = 'err'; }
    busy = false; App.refresh();
  },
  async join(raw, recoverOnly = false) {
    if (busy || (!!App.writesBlocked !== recoverOnly)) return false;
    const fid = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (fid.length !== 10) { error = '초대코드는 10자리예요'; App.refresh(); return; }
    busy = true; error = ''; App.refresh();
    try {
      const me = await uid();
      await F.setDoc(F.doc(db, 'families', fid, 'members', me), { joinedAt: F.serverTimestamp() });
      if (recoverOnly) { busy = false; return recoverFamily(fid); }
      // 가족의 아기 정보를 먼저 받아 이 휴대폰 값으로 덮어쓰지 않게 함
      const fam = await F.getDoc(F.doc(db, 'families', fid));
      tally(3, 1);
      st = { fid, cursor: 0, synced: {}, meta: null, conflicts: {} };
      if (fam.exists() && fam.data().meta) {
        const meta = fam.data().meta; st.meta = canon(meta);
        App.applyRemote(S => { for (const k of META_KEYS) if (meta[k] !== undefined) S[k] = meta[k]; }, 'sync');
      }
      persist(); listen(); push(App.state);
      App.toast('가족에 참여했어요. 기록을 맞추는 중이에요');
      busy = false; App.refresh(); return true;
    } catch (e) {
      error = (e && e.code || '').includes('permission-denied') ? '그런 초대코드가 없어요. 다시 확인해 주세요' : errText(e);
    }
    busy = false; App.refresh();
    return false;
  },
  async leave() {
    if (manualSync || App.writesBlocked) return;
    const fid = st.fid;
    stopListening();
    st = { fid: null, cursor: 0, synced: {}, meta: null, conflicts: {} }; persist(); state = 'off';
    try { const me = await uid(); await F.deleteDoc(F.doc(db, 'families', fid, 'members', me)); } catch (_) {}
  },
};

if (st.fid && App.canRecoverFamily) void recoverFamily();
else if (st.fid && !App.writesBlocked) { state = 'off'; listen(); push(App.state); }
setTimeout(reportUsage, 8000);
App.refresh();
