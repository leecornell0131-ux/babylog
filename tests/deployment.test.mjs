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
// 애플 심사 5.6(심사 중 숨긴 기능) 재발 방지 (12/11): 아이폰 앱은 설치 경로·심사 환경을 보고 동작을 바꾸지 않고,
// 아이폰 앱 안에서는 코드나 링크로 광고를 끌 수 없음
test('iOS app has no install-source switch and no ad-off path', async () => {
  const { readdir } = await import('node:fs/promises');
  for (const dir of ['ios-app/Babylog', 'ios-app/Shared', 'ios-app/BabylogWidget', 'ios-app/BabylogWatch', 'ios-app/BabylogWatchWidget']) {
    for (const f of (await readdir(new URL('../' + dir, import.meta.url))).filter(f => f.endsWith('.swift'))) {
      const s = await read(dir + '/' + f);
      assert.doesNotMatch(s, /sandboxReceipt|appStoreReceiptURL|embedded\.mobileprovision/, f);
    }
  }
  const page = await read('index.html');
  assert.match(page, /get ads\(\)\{ return inIOSApp\|\|pref\('ads'\)!=='0' \}/);
  assert.match(page, /if\(tq&&!inIOSApp\)/);
});
