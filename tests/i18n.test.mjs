// 화면 번역(i18n.js + i18n/*.js) 점검: 사전에 빠진 문구가 없는지, 숫자 자리(#) 수가 맞는지, 실제 문장이 바뀌는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { extract } from '../tools/i18n-extract.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = p => readFileSync(root + p, 'utf8');
function load(lang) {
  const ctx = { navigator: { language: 'ko' }, localStorage: { getItem: () => lang, setItem() {} },
    document: { write() {}, documentElement: {}, currentScript: null }, MutationObserver: class { observe() {} } };
  ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(read('i18n.js'), ctx); vm.runInContext(read(`i18n/${lang}.js`), ctx);
  return ctx.BabyI18n;
}
const LANGS = ['en', 'zh', 'ja'];
const skip = new Set(JSON.parse(read('i18n/src/_skip.json')));

test('every screen text piece has a translation in each language', () => {
  const keys = [...extract(['index.html', 'import-format.js', 'sync.js', 'sleep_rules.js'].map(f => root + f)).keys()].filter(k => !skip.has(k));
  for (const l of LANGS) {
    const d = JSON.parse(read(`i18n/src/${l}.json`));
    assert.deepEqual(keys.filter(k => !(k in d)), [], `${l}: 번역 없음 → i18n/src/${l}.json에 추가`);
  }
});

test('built dictionaries match their sources', () => {
  for (const l of LANGS) {
    const src = JSON.parse(read(`i18n/src/${l}.json`)), b = load(l);
    for (const k of Object.keys(src).slice(0, 50)) if (!/[#\n]/.test(k)) assert.equal(b.t(k), src[k]);
  }
});

test('composed sentences and numbers translate', () => {
  const en = load('en');
  assert.equal(en.t('생후 9주 · D+64'), 'Age 9wk · D+64');
  assert.equal(en.t('수면 합계'), 'Total sleep');
  assert.match(en.t('- 한국어로, 부모가 읽기 쉽게 짧게 답해 줘. 순서: 한 줄 요약 → 눈에 띄는 점(중요한 순서로 3개까지, 근거 숫자와 함께) → 이 시기에 흔한 일 → 집에서 해 볼 것·지켜볼 것 → 소아과에 물어볼 신호 → 부모에게 확인할 것(있을 때만 한두 개).'), /^- Answer in English/);
  assert.equal(en.t('메모: '+en.keep('수유 내용 그대로')), 'memo: 수유 내용 그대로', 'keep()으로 감싼 사용자 메모는 그대로');
  assert.equal(en.t(en.keep('note')), 'note');
  assert.equal(load('ja').t('수유를 기록했어요'), '授乳を記録しました');
  assert.equal(load('zh').t('수유를 기록했어요'), '已记录喂奶');
  assert.equal(load('en').dateLong(new Date(2026, 10, 5).getTime()), 'Thu, Nov 5');
});

test('Korean stays as-is', () => {
  const ctx = { navigator: { language: 'ko-KR' }, localStorage: { getItem: () => null, setItem() {} }, document: {}, MutationObserver: class {} };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(read('i18n.js'), ctx);
  assert.equal(ctx.BabyI18n.lang, 'ko'); assert.equal(ctx.BabyI18n.t('수유'), '수유');
});

test('Galaxy and iPhone widget dictionaries cover the same words', () => {
  const kt = [...read('android-app/shared/kr/babylog/app/Tr.kt').matchAll(/^\s*"((?:[^"\\]|\\.)*)" to listOf\(/gm)].map(m => m[1]);
  const sw = new Set([...read('ios-app/Shared/Tr.swift').matchAll(/^\s*"((?:[^"\\]|\\.)*)": \[/gm)].map(m => m[1]));
  assert.ok(kt.length > 50);
  assert.deepEqual(kt.filter(k => !sw.has(k)), [], '갤럭시 Tr.kt에만 있는 말 → 아이폰 Tr.swift에도');
  // 위젯·잠금화면에서 쓰는 말이 사전에 있는지
  const used = s => [...s.matchAll(/Tr\.[tf]\("((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  const ktSet = new Set(kt);
  for (const f of ['QuickWidget.kt', 'LiveNotify.kt', 'StopReceiver.kt', 'MainActivity.kt', 'Updater.kt'])
    assert.deepEqual(used(read('android-app/app/src/main/java/kr/babylog/app/' + f)).filter(k => !ktSet.has(k)), [], f);
  for (const f of ['BabylogWidget/Widgets.swift', 'BabylogWidget/TimerLiveActivity.swift', 'Shared/Summary.swift', 'Shared/TimerActivity.swift', 'Babylog/NativeSync.swift', 'Babylog/WebViewController.swift'])
    assert.deepEqual(used(read('ios-app/' + f)).filter(k => !sw.has(k)), [], f);
  // 애플워치·갤럭시워치 앱
  for (const f of ['ios-app/BabylogWatch/WatchApp.swift', 'ios-app/BabylogWatchWidget/WatchWidgets.swift'])
    assert.deepEqual(used(read(f)).filter(k => !sw.has(k)), [], f);
  for (const f of ['WearActivity.kt', 'Surfaces.kt'])
    assert.deepEqual(used(read('android-app/wear/src/main/java/kr/babylog/wear/' + f)).filter(k => !ktSet.has(k)), [], f);
});

// 11/16 애플 심사 2.1 거절: 번역문에 한국어(음성 명령)가 남으면 화면 감시가 그 결과를 또 번역해 끝없이 길어지며 앱이 멈췄음
test('translating an already translated text does not change it again', () => {
  for (const l of LANGS) {
    const b = load(l);
    for (const s of ['"시리야, 베이비노트 아기 깼어"처럼 말하면 손 안 대고 기록돼요. 따로 설정하지 않아도 돼요.',
      '"시리야, 아기 깼어"처럼 더 짧게 말하려면 단축어 앱에서 한 번 설정해야 해요.',
      '"하이 빅스비, 아기깼어 열어"처럼 말하면 손 안 대고 기록돼요. 따로 설정하지 않아도 돼요.']) {
      const once = b.t(s);
      assert.equal(b.t(once), once, `${l}: 두 번째 번역에서 바뀜`);
    }
  }
});
