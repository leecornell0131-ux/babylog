// AI 내보내기 글: 소변을 덜 적는 집을 '소변 부족'으로 몰지 않는지 (index.html의 export-pure 구간만 꺼내 확인)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const m = html.match(/\/\/ <export-pure>([\s\S]*?)\/\/ <\/export-pure>/);
const ctx = {}; vm.createContext(ctx);
if (m) vm.runInContext(m[1] + '\nthis.peeJudge=peeJudge; this.EXP_RULES=EXP_RULES; this.LOOSE=LOOSE;', ctx);
const day = (label, pee) => ({ label, pee });

test('평소 4회 넘게 적던 집에서 뚝 떨어진 날은 위험신호로 남김', () => {
  const r = ctx.peeJudge([day('12/7', 6), day('12/8', 2)], [6, 7, 6, 2], false);
  assert.deepEqual([...r.flags.map(x => x.label)], ['12/8']); assert.equal(r.habit, false);
});

test('평소에도 소변을 조금만 적는 집은 위험신호가 아니라 기록 습관으로 봄', () => {
  const r = ctx.peeJudge([day('12/7', 2), day('12/8', 1)], [2, 1, 3, 2, 0], false);
  assert.equal(r.flags.length, 0); assert.equal(r.habit, true); assert.equal(r.low, 2);
});

test('비교할 날이 3일보다 적으면 습관인지 알 수 없으니 위험신호로 남김', () => {
  const r = ctx.peeJudge([day('12/8', 2)], [2, 1], false);
  assert.equal(r.flags.length, 1); assert.equal(r.habit, false);
});

test('부모가 소변은 가끔만 적는다고 알려 주면 소변 횟수 점검을 건너뜀', () => {
  const r = ctx.peeJudge([day('12/8', 0)], [6, 7, 6], true);
  assert.equal(r.flags.length, 0); assert.equal(r.skip, true);
});

test('4회 미만인 날이 없으면 아무것도 올리지 않음', () => {
  const r = ctx.peeJudge([day('12/8', 5)], [6, 5, 5], false);
  assert.equal(r.flags.length, 0); assert.equal(r.habit, false); assert.ok(!r.skip);
});

test('답변 방식에 기록 누락과 실제 없음을 가르는 지시가 있음', () => {
  const rules = [...ctx.EXP_RULES].join('\n');
  assert.match(rules, /덜 적었을 가능성/);
  assert.match(rules, /\[가끔만 적는 항목\]/);
  assert.match(rules, /문제로 짚지 마/);
  assert.match(rules, /이 시기에 흔한 일/);
  assert.match(rules, /이유식/);
  assert.deepEqual(Object.keys(ctx.LOOSE), ['pee', 'poo', 'sleep', 'feed']);
});
