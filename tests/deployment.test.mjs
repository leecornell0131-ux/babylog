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
// 애플 심사 2.1(a)(켜자마자 꺼짐) 재발 방지 (12/21): iOS 27부터는 화면을 SceneDelegate(UIScene 방식)로 만들지 않으면
// 최신 Xcode로 만든 앱이 켜지자마자 꺼짐. 1.1(빌드 18)이 이걸로 거절됨
test('iOS app adopts the UIScene life cycle', async () => {
  const plist = await read('ios-app/Babylog/Info.plist');
  assert.match(plist, /<key>UIApplicationSceneManifest<\/key>/);
  assert.match(plist, /<key>UISceneDelegateClassName<\/key>\s*<string>\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate<\/string>/);
  const scene = await read('ios-app/Babylog/SceneDelegate.swift');
  assert.match(scene, /class SceneDelegate: UIResponder, UIWindowSceneDelegate/);
  assert.match(scene, /UIWindow\(windowScene:/);
  const app = await read('ios-app/Babylog/AppDelegate.swift');
  assert.doesNotMatch(app, /UIWindow\(|UIScreen\.main/);
  assert.match(app, /configurationForConnecting/);
  const ci = await read('codemagic.yaml');
  assert.ok(ci.indexOf('최신 iOS에서 켜지는지 시험') < ci.indexOf('앱 파일(ipa) 만들기'));
});
