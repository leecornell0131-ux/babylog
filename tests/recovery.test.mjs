import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../recovery.js', import.meta.url), 'utf8');
function setup(storage, native) {
  const window = { webkit: native && { messageHandlers: { babyRecovery: { postMessage: native } } } };
  vm.runInNewContext(source, { window, setTimeout, clearTimeout, Date, localStorage: storage });
  return window.BabyRecovery;
}
const state = { onboarded: true, sample: false, baby: { name: '아기' }, events: [{ id: 'old', type: 'sleep', start: 1, end: null }] };

test('storage access errors and malformed records are distinguishable from a fresh install', () => {
  assert.equal(setup({ getItem: () => null }).readState('records').kind, 'missing');
  assert.equal(setup({ getItem() { throw Error('locked'); } }).readState('records').kind, 'unreadable');
  assert.equal(setup({ getItem: () => '{"onboarded":true,"events":{}}' }).readState('records').kind, 'unreadable');
  assert.equal(setup({ getItem: () => JSON.stringify(state) }).readState('records').kind, 'valid');
});

test('the local backup contains the full record and ignores demo or incomplete state', async () => {
  const requests = [];
  const recovery = setup({}, async message => { requests.push(message); return { ok: true }; });
  await recovery.save({ ...state, sample: true });
  await recovery.save({ ...state, onboarded: false });
  await recovery.save(state);
  await recovery.save(state);
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].data).state, state);
});

test('native read returns a validated candidate or reports an unreadable backup', async () => {
  const read = data => setup({}, async () => ({ ok: true, data })).find();
  assert.equal((await read(null)).kind, 'missing');
  assert.equal((await read('{')).kind, 'unreadable');
  const result = await read(JSON.stringify({ version: 1, savedAt: 100, state }));
  assert.equal(result.kind, 'found');
  assert.deepEqual(JSON.parse(JSON.stringify(result.snapshot.state)), state);
});

test('Android request/reply saves each changed snapshot and explicitly resets both copies on clear', async () => {
  const messages = [];
  const android = { postMessage(raw) {
    const message = JSON.parse(raw);
    messages.push(message);
    this.onmessage({ data: JSON.stringify({ id: message.id, ok: true }) });
  } };
  const window = { BabyRecoveryAndroid: android };
  vm.runInNewContext(source, { window, setTimeout, clearTimeout, Date });
  const recovery = window.BabyRecovery;
  const cleared = { ...state, events: [] };
  await Promise.all([recovery.save(state), recovery.save(cleared, true)]);
  assert.deepEqual(messages.map(m => m.op), ['save', 'reset']);
  assert.equal(JSON.parse(messages[0].data).state.events.length, 1);
  assert.equal(JSON.parse(messages[1].data).state.events.length, 0);
});
