// 복구 화면에서 다른 앱 변환 파일(babylog-import)을 가져올 때: 성공하면 복구 화면이 닫히고,
// 가족 연결이 있으면 재시작 뒤에도 서버와 먼저 대조하도록 표시가 남는지, 취소하면 그대로인지 브라우저에서 확인.
// 가짜 기록만 쓰고 Firebase 설정은 비워서(운영 서버 접속 없음) 실행. playwright가 없는 곳(CI)에서는 건너뜀.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch (_) {}
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const fake = { format: 'babylog-import', v: 1, source: '테스트앱', baby: { birth: '2026-09-01', sex: '여' },
  records: [{ time: '2026-11-30 14:30', kind: '분유', amount: 120 }, { time: '2026-11-30 23:10', end: '2026-12-01 03:40', kind: '수면' }] };
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

test('importing a converted file from the recovery screen ends recovery like a backup restore', { skip: !chromium && 'playwright 없음' }, async t => {
  const server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
    try { const body = await readFile(path.join(ROOT, path.normalize(p))); res.setHeader('content-type', types[path.extname(p)] || 'application/octet-stream'); res.end(body); }
    catch (_) { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => server.listen(0, r));
  const origin = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); server.close(); });

  async function open(family) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await ctx.route('**/*', route => {
      const url = route.request().url();
      if (url.endsWith('/firebase-config.js')) return route.fulfill({ contentType: 'text/javascript', body: 'window.FIREBASE_CONFIG=null' });
      return url.startsWith(origin) ? route.continue() : route.abort();
    });
    await ctx.addInitScript(fam => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.clear();
      localStorage.setItem('babylog-v1-known-install', '1'); // 기록이 있던 휴대폰인데 지금은 기록을 못 읽는 상태
      if (fam) localStorage.setItem('babylog-sync-v1', JSON.stringify({ fid: 'TESTFAM001' }));
    }, family);
    const page = await ctx.newPage();
    await page.goto(origin + '/');
    await page.waitForSelector('[data-act="retryRecovery"]');
    await page.locator('#importFile').setInputFiles({ name: 'import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fake)) });
    await page.waitForSelector('#opOk');
    return { ctx, page };
  }
  const look = page => page.evaluate(() => ({
    recoveryScreen: !!document.querySelector('[data-act="retryRecovery"]'), blocked: BabyApp.writesBlocked, family: BabyApp.canRecoverFamily,
    events: BabyApp.state.events.length, stored: !!localStorage.getItem('babylog-v1'), marker: localStorage.getItem('babylog-v1-family-recovery') }));

  for (const family of [false, true]) {
    await t.test(`cancel keeps the recovery screen (family=${family})`, async () => {
      const { ctx, page } = await open(family);
      await page.click('#opNo');
      assert.deepEqual(await look(page), { recoveryScreen: true, blocked: true, family, events: 0, stored: false, marker: null });
      await ctx.close();
    });
  }
  await t.test('without a family the app opens normally', async () => {
    const { ctx, page } = await open(false);
    await page.click('#opOk');
    await page.waitForFunction(() => !document.querySelector('[data-act="retryRecovery"]'));
    assert.deepEqual(await look(page), { recoveryScreen: false, blocked: false, family: false, events: 2, stored: true, marker: null });
    await ctx.close();
  });
  await t.test('with a family the server check stays pending across a restart', async () => {
    const { ctx, page } = await open(true);
    await page.click('#opOk');
    await page.waitForFunction(() => !document.querySelector('[data-act="retryRecovery"]'));
    assert.deepEqual(await look(page), { recoveryScreen: false, blocked: true, family: true, events: 2, stored: true, marker: '1' });
    await page.reload();
    await page.waitForFunction(() => window.BabyApp);
    assert.deepEqual(await look(page), { recoveryScreen: false, blocked: true, family: true, events: 2, stored: true, marker: '1' });
    await ctx.close();
  });
});
