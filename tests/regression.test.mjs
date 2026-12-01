/**
 * tests/regression.test.mjs - Bộ test hồi quy tự động (node --test, 0 dependency)
 * Chuyển hóa toàn bộ các lỗi lịch sử trong git log + bất biến cách ly YouTube
 * + benchmark tốc độ tìm cue O(N) vs O(1)/O(log N) thành kiểm chứng vĩnh viễn.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* 1. BẤT BIẾN CÁCH LY KIẾN TRÚC (YouTube tách biệt tuyệt đối khỏi X/RedNote/Douyin) */
test('Manifest invariant: YouTube scripts are 100% isolated from Whisper/X/CN modules', () => {
  const m = JSON.parse(read('manifest.json'));
  const ytEntries = m.content_scripts.filter((cs) => cs.matches.some((u) => u.includes('youtube.com')));
  assert.ok(ytEntries.length >= 2, 'YouTube must have inject.js and content.js');
  for (const e of ytEntries) {
    assert.ok(e.matches.every((u) => u.includes('youtube.com')), 'YouTube entry must not mix other domains');
    for (const f of e.js) {
      assert.ok(['inject.js', 'content.js'].includes(f), `Unexpected script on YouTube: ${f}`);
    }
  }
  const allMatches = m.content_scripts.flatMap((cs) => cs.matches).concat(m.host_permissions || []);
  assert.equal(allMatches.some((u) => u.includes('zhihu.com')), false, 'Zhihu must be completely removed');
});

/* 2. BẤT BIẾN KHÔNG CÒN IDLE setInterval POLLING Ở X / REDNOTE / DOUYIN */
test('Performance invariant: zero idle setInterval DOM polling in X, RedNote, Douyin content scripts', () => {
  for (const file of ['x-content.js', 'cn-video.js', 'cn-reader.js']) {
    const src = read(file);
    assert.equal(/\bsetInterval\s*\(/.test(src), false, `${file} must not have idle setInterval polling`);
  }
});

/* 3. KIỂM CHỨNG LÕI WHISPER (findCueIdx O(1)/O(log N) + benchmark vs tuyến tính O(N)) */
function loadWhisperModule() {
  const sandbox = {
    window: {},
    document: { addEventListener() {}, documentElement: {} },
    chrome: { runtime: { sendMessage() {}, lastError: null } },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    Blob: class {},
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.window = sandbox;
  vm.runInNewContext(read('whisper-dub.js'), sandbox);
  return sandbox.VietVoiceWhisper;
}

test('Whisper findCueIdx: exact sequential, gap, backward seek, and 10x+ faster than O(N) scan', () => {
  const W = loadWhisperModule();
  // Tạo 5.000 câu phụ đề (tương đương video 2 tiếng)
  const cues = Array.from({ length: 5000 }, (_, i) => ({
    start: i * 1.5,
    end: i * 1.5 + 1.1,
    text: `cue ${i}`,
    vi: `câu ${i}`
  }));

  // Kiểm tra chính xác khi đi tuần tự, vào khoảng lặng và tua ngược
  let hint = 0;
  for (let i = 0; i < 200; i++) {
    const r = W.findCueIdx(cues, i * 1.5 + 0.5, hint);
    assert.equal(r.cur, i);
    hint = r.hint;
  }
  const gap = W.findCueIdx(cues, 10 * 1.5 + 1.4, 10);
  assert.equal(gap.cur, -1);
  assert.equal(gap.next, 11);

  const backSeek = W.findCueIdx(cues, 3 * 1.5 + 0.2, 4900);
  assert.equal(backSeek.cur, 3);

  // Benchmark 10.000 nhịp tick (tuyến tính O(N) vs cursor+nhị phân)
  const queries = Array.from({ length: 10000 }, (_, i) => (i % 4990) * 1.5 + 0.4);
  const t0 = performance.now();
  let sumLinear = 0;
  for (const t of queries) {
    let cur = -1;
    for (let i = 0; i < cues.length; i++) {
      if (t >= cues[i].start && t <= cues[i].end + 0.25) { cur = i; break; }
    }
    sumLinear += cur;
  }
  const msLinear = performance.now() - t0;

  const t1 = performance.now();
  let sumFast = 0;
  let h = 0;
  for (const t of queries) {
    const r = W.findCueIdx(cues, t, h);
    h = r.hint;
    sumFast += r.cur;
  }
  const msFast = performance.now() - t1;

  assert.equal(sumFast, sumLinear, 'Fast cue lookup must match linear scan 100%');
  const speedup = msLinear / Math.max(msFast, 0.01);
  assert.ok(speedup >= 10, `Expected >=10x speedup, got ${speedup.toFixed(1)}x (${msLinear.toFixed(2)}ms vs ${msFast.toFixed(2)}ms)`);
});

/* 4. KIỂM CHỨNG PARSE JSON BỊ CẮT CỤT / ĐẢO KEY TRONG background.js */
test('Background parseTranslations: recovers valid JSON, truncated JSON objects, reversed keys, and line fallback', () => {
  const bgSrc = read('background.js');
  // Trích đúng cụm hàm parse thuần (không side-effect)
  const start = bgSrc.indexOf('function findJsonArray(');
  const end = bgSrc.indexOf('function extractContent(');
  assert.ok(start > 0 && end > start, 'Could not locate parseTranslations block in background.js');

  const sandbox = {};
  vm.runInNewContext(bgSrc.slice(start, end) + '\nthis.parseTranslations = parseTranslations;', sandbox);
  const items = [{ i: 0, t: 'a' }, { i: 1, t: 'b' }, { i: 2, t: 'c' }];

  // Case A: JSON bị cắt cụt giữa chừng ở câu #2 -> vẫn cứu được câu #0 và #1
  const truncated = '```json\n[{"i":0,"t":"Xin chào"},{"i":1,"t":"Thế giới"},{"i":2,"t":"Bị cắt cụt...';
  const rA = sandbox.parseTranslations(truncated, items);
  assert.equal(rA.map[0], 'Xin chào');
  assert.equal(rA.map[1], 'Thế giới');

  // Case B: AI đảo ngược key {"t":"...","i":0}
  const reversed = '[{"t":"Câu một","i":0},{"t":"Câu hai","i":1}]';
  const rB = sandbox.parseTranslations(reversed, items);
  assert.equal(rB.map[0], 'Câu một');
  assert.equal(rB.map[1], 'Câu hai');

  // Case C: Fallback từng dòng
  const lines = '0: Dòng một\n1: Dòng hai\n2: Dòng ba';
  const rC = sandbox.parseTranslations(lines, items);
  assert.equal(rC.map[0], 'Dòng một');
  assert.equal(rC.map[2], 'Dòng ba');
});

/* 5. KIỂM CHỨNG TỐI ƯU HOT-LOOP YOUTUBE (content.js) */
test('YouTube hot-loop invariants: O(1) translatedCount, O(1) locate cursor, memoized overlay/pill, 2-layer volume lock', () => {
  const yt = read('content.js');
  assert.ok(yt.includes('S.translatedCount'), 'content.js must maintain O(1) S.translatedCount');
  assert.equal(yt.includes('S.cues.filter((c) => c.vi).length'), false, 'content.js must not scan all cues with .filter() on every tick');
  assert.ok(yt.includes('S.lastLocateIdx'), 'locate(t) must have O(1) cursor fast-path');
  assert.ok(yt.includes('lastOverlayKey') && yt.includes('lastPillKey'), 'Overlay and status pill must memoize DOM updates');
  assert.ok(yt.includes('volumechange:') && yt.includes('targetVol'), '2-layer YouTube volume lock must remain intact');
});

/* 5. KIỂM CHỨNG KHÓA VIDEO REDNOTE KHÔNG TRÙNG NHAU TRÊN /explore */
test('RedNote cache key regression: distinct video URLs on same /explore path produce distinct keys', () => {
  const cnSrc = read('cn-video.js');
  const m = /function hashKey\(str\)\s*\{[\s\S]*?\n  \}/.exec(cnSrc);
  assert.ok(m, 'hashKey must exist in cn-video.js');
  const sandbox = {};
  vm.runInNewContext(m[0] + '\nthis.hashKey = hashKey;', sandbox);

  const k1 = 'xhs_n_' + sandbox.hashKey('https://sns-video-bd.xhscdn.com/stream/110/videoA.mp4') + '_12';
  const k2 = 'xhs_n_' + sandbox.hashKey('https://sns-video-bd.xhscdn.com/stream/110/videoB.mp4') + '_12';
  assert.notEqual(k1, k2, 'Two different RedNote videos must never share the same IndexedDB key');
});

/* 6. KIỂM CHỨNG CHỐNG ĐỌC LẠI BẢN DỊCH CŨ TRONG cn-reader.js */
test('RedNote reader regression: resets stale translated box when Vue swaps note text or URL', () => {
  const src = read('cn-reader.js');
  assert.ok(src.includes('boundResetters'), 'cn-reader.js must track boundResetters for Vue DOM reuse');
  assert.ok(src.includes('translatedSrc') && src.includes('translatedHref'), 'cn-reader.js must compare translatedSrc and translatedHref');
});
