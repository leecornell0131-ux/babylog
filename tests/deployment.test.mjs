import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = p => readFile(new URL('../' + p, import.meta.url), 'utf8');
test('PWA versions match and notification module is available offline', async () => {
  const page = await read('index.html'), sw = await read('sw.js');
  assert.equal(page.match(/const VERSION='([^']+)'/)[1], sw.match(/const VERSION = 'babylog-([^']+)'/)[1]);
  assert.match(sw, /'push-server\/web-notify\.js'/);
});
test('deployment tests and D1 migration precede the Worker deployment on main only', async () => {
  const s = await read('.github/workflows/push-server.yml');
  assert.match(s, /if: github\.ref == 'refs\/heads\/main'/);
  assert.ok(s.indexOf('node --test') < s.indexOf('wrangler@4.151.2 deploy'));
  assert.ok(s.indexOf('d1 migrations apply DB --remote') < s.indexOf('wrangler@4.151.2 deploy'));
  assert.match(s, /set -euo pipefail/);
});
// PR #82 검토에서 잡힘: 한 줄 주석 뒤에 붙은 기록 버튼 연결이 같이 주석이 되어 기저귀·수면·더보기 버튼이 안 눌렸음
test('record dock buttons are wired outside any line comment', async () => {
  const lines = (await read('index.html')).split('\n');
  for (const id of ['bFeed', 'bDiaper', 'bSleep', 'bMore']) {
    const line = lines.find(l => l.includes(`$('#${id}').onclick=`));
    assert.ok(line, id);
    const before = line.slice(0, line.indexOf(`$('#${id}').onclick=`));
    assert.ok(!before.includes('//'), `${id} 버튼 연결이 주석 안에 있음`);
  }
});
