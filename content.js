/**
 * content.js - chạy trong trang YouTube.
 * - Lấy phụ đề, gom câu
 * - Dịch cuốn chiếu (lazy) 60 giây phía trước qua background.js
 * - Đọc thuyết minh (VieNeu Local GPU -> dự phòng Google TTS), đồng bộ tốc độ, Audio Ducking
 */
(() => {
  'use strict';
  if (window.__rexapfDubberLoaded) return;
  window.__rexapfDubberLoaded = true;

  const VALID_VOICES = ['vieneu_local', 'google_tts'];
  const normalizeVoice = (v) => (VALID_VOICES.includes(v) ? v : 'vieneu_local');

  const DEFAULTS = {
    enabled: true,
    baseUrl: 'https://rexapf.com/v1',
    apiKey: '',
    model: 'deepseek-v4.1-flash',
    voice: 'vieneu_local',
    duckPercent: 15,
    speechRate: 1.0,
    dubVolume: 100,
    vieneuLocalUrl: 'http://127.0.0.1:18765',
    vieneuLocalVoice: '',
    showOverlay: true,
    subBilingual: false,
    subSize: 26,
    subPos: { x: 50, y: 12 },
    origMuted: false
  };

  const BATCH_SIZE = 15;        // số câu mỗi lần gọi API nền
  const FAST_SEEK_BATCH = 4;    // lô dịch nhanh ưu tiên ngay vị trí vừa tua (phản hồi ~1s)
  const SEEK_DEBOUNCE_MS = 180; // đợi thả chuột timeline xong mới bắn request dịch + TTS
  const LOOKAHEAD = 90;         // giây dịch trước (vùng đệm tối thiểu)
  const PREFETCH_AT = 7;        // xem tới câu thứ 7 của lô -> tải trước lô kế
  const MAX_RATE = 1.45;        // tốc độ phát tối đa
  const BACKLOG_SKIP = 2.0;     // video vượt cue.end quá ngần này giây -> bỏ câu
  const GAP_SPLIT = 1.2;        // khoảng lặng (giây) để tách câu
  const LATE_TOL = 2.0;         // trễ tối đa (giây) vẫn còn đọc
  const PREFETCH_AHEAD = 3;     // số câu TTS tải trước
  const TICK_MS = 120;          // nhịp kiểm tra nhanh giúp nối câu mượt, không khựng

  const L = (...a) => console.log('[RexAPF]', ...a);
  const log = L;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let settings = { ...DEFAULTS };

  /** Trạng thái theo từng video */
  const S = {
    session: 0,
    active: false,
    videoId: null,
    cues: [],
    trackKey: '',
    needTranslate: true,
    timer: null,
    video: null,
    playerEl: null,
    translatedCount: 0,
    lastLocateIdx: 0,
    // dịch
    translating: false,
    fastTranslating: false,
    isSeeking: false,
    seekTimer: null,
    halted: false,
    failStreak: 0,
    retryAt: 0,
    // đọc
    speaking: false,
    speakToken: 0,
    lastSpoken: -1,
    audio: null,
    // ducking
    ducked: false,
    origVolume: 1,
    setVol: 1,
    // tts
    tts: new Map(),
    vieneuLocalBlockedUntil: 0,
    vieneuLocalFails: 0
  };

  /* ================================================================ */
  /* Tiện ích: messaging, toast                                        */
  /* ================================================================ */
  function sendBg(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, code: 'RUNTIME', message: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, code: 'EMPTY', message: 'Không có phản hồi.' });
        });
      } catch (e) {
        resolve({ ok: false, code: 'RUNTIME', message: String((e && e.message) || e) });
      }
    });
  }

  let toastEl = null;
  let toastTimer = null;
  const toastShown = new Set();
  function toast(message, opts = {}) {
    try {
      const { key, ms = 7000, once = false } = opts;
      if (once && key) {
        const k = S.videoId + '|' + key;
        if (toastShown.has(k)) return;
        toastShown.add(k);
      }
      if (!toastEl || !toastEl.isConnected) {
        toastEl = document.createElement('div');
        toastEl.id = 'rexapf-dubber-toast';
        toastEl.style.cssText = [
          'position:fixed', 'left:20px', 'bottom:24px', 'max-width:340px', 'z-index:2147483647',
          'background:#fff', 'color:#222', 'border-left:4px solid #ff5722', 'border-radius:8px',
          'padding:10px 14px', 'font:13px/1.45 Roboto,Arial,sans-serif',
          'box-shadow:0 4px 16px rgba(0,0,0,.28)', 'pointer-events:none',
          'transition:opacity .25s', 'opacity:0'
        ].join(';');
        (document.body || document.documentElement).appendChild(toastEl);
      }
      toastEl.textContent = '🎙 ViệtVoice AI: ' + message;
      requestAnimationFrame(() => { if (toastEl) toastEl.style.opacity = '1'; });
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.style.opacity = '0';
      }, ms);
    } catch (e) {
      log('toast error', e);
    }
  }

  /* ================================================================ */
  /* Phụ đề                                                            */
  /* ================================================================ */
  function getVideoId() {
    try {
      if (location.pathname !== '/watch') return null;
      return new URL(location.href).searchParams.get('v');
    } catch (e) {
      return null;
    }
  }

  function getPlayer() {
    if (S.playerEl && S.playerEl.isConnected) return S.playerEl;
    S.playerEl = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
    return S.playerEl;
  }

  function getVideo() {
    if (S.video && S.video.isConnected) return S.video;
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function isAdShowing() {
    const p = getPlayer();
    return !!(p && p.classList.contains('ad-showing'));
  }

  function decodeEntities(s) {
    try {
      if (!/&[#\w]+;/.test(s)) return s;
      const doc = new DOMParser().parseFromString(s, 'text/html');
      return doc.documentElement.textContent || s;
    } catch (e) {
      return s;
    }
  }

  function cleanText(s) {
    return decodeEntities(String(s || ''))
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const NOISE_RE = /^[\[(♪].*[\])♪]$/; // [Music], (applause), ♪...♪
  const isNoise = (t) => NOISE_RE.test(t) || /^[♪\s]+$/.test(t);

  function parseJson3(txt) {
    const data = JSON.parse(txt);
    const raw = [];
    for (const e of data.events || []) {
      if (!e.segs) continue;
      const t = cleanText(e.segs.map((s) => s.utf8 || '').join(''));
      if (!t || isNoise(t)) continue;
      const start = (e.tStartMs || 0) / 1000;
      const dur = (e.dDurationMs || 2000) / 1000;
      raw.push({ start, end: start + dur, text: t });
    }
    return raw;
  }

  function parseXml(txt) {
    const doc = new DOMParser().parseFromString(txt, 'text/xml');
    const raw = [];
    doc.querySelectorAll('text').forEach((n) => {
      const t = cleanText(n.textContent);
      if (!t || isNoise(t)) return;
      const start = parseFloat(n.getAttribute('start') || '0');
      const dur = parseFloat(n.getAttribute('dur') || '2');
      raw.push({ start, end: start + dur, text: t });
    });
    doc.querySelectorAll('p').forEach((n) => {
      const t = cleanText(n.textContent);
      if (!t || isNoise(t)) return;
      const start = parseFloat(n.getAttribute('t') || '0') / 1000;
      const dur = parseFloat(n.getAttribute('d') || '2000') / 1000;
      raw.push({ start, end: start + dur, text: t });
    });
    raw.sort((a, b) => a.start - b.start);
    return raw;
  }

  /** Gom các dòng ngắn thành câu hoàn chỉnh, tránh cắt ngang xương giữa mệnh đề & khử từ lặp ở ranh giới */
  const DANGLING_END_RE = /\b(a|an|the|to|of|in|on|at|for|with|from|by|about|into|onto|over|under|and|or|but|so|if|when|while|because|that|which|who|whom|whose|this|these|those|my|your|his|her|its|our|their|is|are|was|were|be|been|being|am|have|has|had|do|does|did|will|would|can|could|should|may|might|must|going|want|need|like|just|very|really|also|even|not|no)$/i;

  function appendNoDupOverlap(prevText, nextText) {
    const a = String(prevText || '').trim();
    const b = String(nextText || '').trim();
    if (!a) return b;
    if (!b) return a;
    const aw = a.split(/\s+/);
    const bw = b.split(/\s+/);
    const maxK = Math.min(4, aw.length, bw.length);
    for (let k = maxK; k >= 1; k--) {
      const tail = aw.slice(-k).join(' ').toLowerCase();
      const head = bw.slice(0, k).join(' ').toLowerCase();
      if (tail === head) {
        const rest = bw.slice(k).join(' ');
        return rest ? a + ' ' + rest : a;
      }
    }
    return a + ' ' + b;
  }

  function mergeCues(raw) {
    const out = [];
    let cur = null;
    const flush = () => { if (cur) { out.push(cur); cur = null; } };
    for (let idx = 0; idx < raw.length; idx++) {
      const r = raw[idx];
      const next = raw[idx + 1];
      if (cur && r.start - cur.end > GAP_SPLIT) flush();
      if (!cur) cur = { start: r.start, end: r.end, text: r.text };
      else {
        cur.text = appendNoDupOverlap(cur.text, r.text);
        cur.end = Math.max(cur.end, r.end);
      }
      const dur = cur.end - cur.start;
      const len = cur.text.length;
      const hasHardEnd = /[.!?…。！？]["')\]»”’]?$/.test(cur.text);
      const hasSoftEnd = /[,;:，；：]["')\]»”’]?$/.test(cur.text);
      const nextGap = next ? (next.start - cur.end) : 99;
      const endsDangling = DANGLING_END_RE.test(cur.text.trim());

      // 1) Có dấu kết câu rõ ràng -> ngắt câu chuẩn
      if (hasHardEnd && (len >= 28 || dur >= 2.2 || nextGap >= 0.45)) {
        flush();
      // 2) Phụ đề tự động không có dấu chấm: ưu tiên ngắt ở dấu phẩy hoặc khoảng nghỉ hơi tự nhiên
      } else if (!endsDangling && ((hasSoftEnd && (len >= 115 || dur >= 6.5)) || (nextGap >= 0.55 && (len >= 95 || dur >= 5.5)))) {
        flush();
      // 3) Ngưỡng an toàn: chỉ cắt khi đủ dài và không rơi vào từ nối/giới từ lửng
      } else if (!endsDangling && (len >= 185 || dur >= 10.5)) {
        flush();
      // 4) Ngưỡng cứng tối đa (tránh 1 câu quá dài khó đồng bộ)
      } else if (len >= 240 || dur >= 13.5) {
        flush();
      }
    }
    flush();
    // Chống chồng lấn thời gian giữa các câu
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i].end > out[i + 1].start) {
        out[i].end = Math.max(out[i].start + 0.8, out[i + 1].start);
      }
    }
    return out.map((c) => ({ ...c, vi: null, fail: 0, skip: false }));
  }

  const AUTH_KEYS = ['pot', 'potc', 'c', 'cver', 'cplayer', 'cbr', 'cbrver', 'cos', 'cosver', 'cplatform', 'sparams', 'signature', 'sig', 'expire', 'ip', 'ipbits', 'key', 'xorb', 'xobt', 'xovt'];
  let capturedAuth = null; // tham số xác thực lấy từ gói timedtext thật của trình phát
  const capturedByVideo = new Map(); // videoId -> { url, body, lang, kind }

  async function fetchText(url, label) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      const txt = await res.text().catch(() => '');
      L(`    ${label}: HTTP ${res.status}, ${txt.length} ký tự`);
      return res.ok ? txt : '';
    } catch (e) {
      L(`    ${label}: lỗi mạng -`, (e && e.message) || e);
      return '';
    }
  }

  function parseAny(txt) {
    const s = String(txt || '').trim();
    if (!s) return [];
    try {
      return s[0] === '{' ? parseJson3(s) : parseXml(s);
    } catch (e) {
      L('    parse lỗi:', (e && e.message) || e);
      return [];
    }
  }

  /** Tải phụ đề từ baseUrl: json3 trước, rỗng/lỗi -> XML mặc định (thẻ <text>) */
  async function fetchTrackRaw(track) {
    try {
      const base = new URL(track.baseUrl, location.origin);
      const variants = [{ name: 'baseUrl', url: base }];
      if (capturedAuth) {
        const u2 = new URL(base.href);
        let added = 0;
        for (const k of AUTH_KEYS) {
          if (capturedAuth.has(k) && !u2.searchParams.has(k)) { u2.searchParams.set(k, capturedAuth.get(k)); added++; }
        }
        if (added) variants.push({ name: `baseUrl+${added} tham số từ gói thật`, url: u2 });
      }
      for (const v of variants) {
        const j = new URL(v.url.href);
        j.searchParams.set('fmt', 'json3');
        L(`  Tải [${v.name}] fmt=json3`);
        let raw = parseAny(await fetchText(j.href, 'json3'));
        if (raw.length) { L(`  -> json3 OK: ${raw.length} dòng`); return raw; }

        const x = new URL(v.url.href);
        x.searchParams.delete('fmt');
        L(`  Tải [${v.name}] XML mặc định (fallback)`);
        raw = parseAny(await fetchText(x.href, 'xml'));
        if (raw.length) { L(`  -> XML OK: ${raw.length} dòng`); return raw; }
      }
    } catch (e) {
      L('  fetchTrackRaw lỗi:', (e && e.message) || e);
    }
    return [];
  }

  /** Sắp xếp track theo độ ưu tiên: vi > en thủ công > asr en > còn lại */
  function orderTracks(tracks) {
    const valid = tracks.filter((t) => t && t.baseUrl);
    const score = (t) => {
      const vi = /^vi/i.test(t.languageCode), en = /^en/i.test(t.languageCode), asr = t.kind === 'asr';
      return (vi ? 0 : en ? 2 : 4) + (asr ? 1 : 0);
    };
    return valid.slice().sort((a, b) => score(a) - score(b));
  }

  /** Cắt chuỗi JSON cân bằng ngoặc bắt đầu tại idx ('{' hoặc '[') */
  function extractBalanced(text, idx) {
    const open = text[idx];
    const close = open === '{' ? '}' : ']';
    let depth = 0, inStr = false, esc = false;
    for (let i = idx; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) return text.slice(idx, i + 1);
    }
    return null;
  }

  function mapTracks(list) {
    return (list || []).map((t) => ({
      baseUrl: t.baseUrl,
      languageCode: t.languageCode || '',
      kind: t.kind || '',
      name: (t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) || ''
    })).filter((t) => t.baseUrl);
  }

  /** Trích captionTracks từ text (HTML hoặc nội dung <script>), có kiểm tra videoId để tránh dữ liệu cũ */
  function tracksFromText(text, videoId, label) {
    // (a) ytInitialPlayerResponse = {...}
    const m = /ytInitialPlayerResponse\s*=\s*\{/.exec(text);
    if (m) {
      const jsonStr = extractBalanced(text, m.index + m[0].length - 1);
      if (jsonStr) {
        try {
          const pr = JSON.parse(jsonStr);
          const vid = pr && pr.videoDetails && pr.videoDetails.videoId;
          if (vid && vid !== videoId) {
            L(`  [${label}] ytInitialPlayerResponse thuộc video cũ (${vid} != ${videoId}) -> bỏ qua`);
            return [];
          }
          const list = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer &&
            pr.captions.playerCaptionsTracklistRenderer.captionTracks;
          if (list && list.length) return mapTracks(list);
        } catch (e) {
          L(`  [${label}] parse ytInitialPlayerResponse lỗi:`, e.message);
        }
      }
    }
    // (b) Regex dự phòng: "captionTracks":[...]
    const k = text.indexOf('"captionTracks":');
    if (k >= 0) {
      const a = text.indexOf('[', k);
      const arr = a >= 0 ? extractBalanced(text, a) : null;
      if (arr) {
        try { return mapTracks(JSON.parse(arr)); } catch (e) { L(`  [${label}] parse captionTracks lỗi:`, e.message); }
      }
    }
    return [];
  }

  /* ---- Cách 1: thẻ <script> của trang hiện tại ---- */
  async function srcScriptTag(videoId) {
    for (const sc of document.querySelectorAll('script')) {
      const t = sc.textContent;
      if (t && t.length > 1000 && t.indexOf('ytInitialPlayerResponse') !== -1) {
        const r = tracksFromText(t, videoId, 'script');
        if (r.length) return r;
      }
    }
    return [];
  }

  /* ---- Cách 1b: đọc trực tiếp từ player API (MAIN world) ---- */
  async function srcPlayerApi(videoId, sess) {
    for (let i = 0; i < 4; i++) {
      if (sess !== S.session) return [];
      const r = await sendBg({ type: 'GET_PAGE_TRACKS' });
      if (r.ok && r.data) {
        if (r.data.videoId === videoId) return mapTracks(r.data.tracks);
        L(`  [player API] videoId chưa khớp (${r.data.videoId} != ${videoId}), thử lại ${i + 1}/4`);
      } else {
        L('  [player API] lỗi:', r.message || r.code);
      }
      await sleep(700);
    }
    return [];
  }

  /* ---- Cách 2: fetch lại HTML của URL hiện tại ---- */
  async function srcFetchHtml(videoId) {
    const html = await fetchText(location.href, 'HTML ' + location.pathname);
    return html ? tracksFromText(html, videoId, 'html') : [];
  }

  /* ---- Dự phòng: InnerTube ANDROID qua background ---- */
  async function srcInnertube(videoId) {
    const r = await sendBg({ type: 'GET_INNERTUBE_TRACKS', videoId });
    if (!r.ok) L('  [innertube] lỗi:', r.message || r.code);
    return r.ok ? mapTracks(r.tracks) : [];
  }

  /** Đăng ký gói timedtext bắt được từ trình phát (Cách 3) */
  function handleCaptured(msg) {
    try {
      const u = new URL(msg.url);
      const vid = u.searchParams.get('v');
      capturedAuth = u.searchParams; // lưu lại token pot... cho các lần tải sau
      const entry = { url: msg.url, body: msg.body, lang: u.searchParams.get('lang') || '', kind: u.searchParams.get('kind') || '' };
      if (vid) capturedByVideo.set(vid, entry);
      L(`[Cách 3] Bắt được phụ đề từ trình phát: v=${vid}, lang=${entry.lang}, kind=${entry.kind || 'manual'}`);
      if (S.autoCcRestore) {
        // Đã bắt được gói timedtext nhờ tự bật CC -> tắt lại CC gốc của YouTube để khỏi chồng lên phụ đề nổi
        const btn = S.autoCcRestore;
        S.autoCcRestore = null;
        setTimeout(() => {
          try { if (btn && btn.getAttribute('aria-pressed') === 'true') btn.click(); } catch (e) { /* ignore */ }
        }, 150);
      }
      if (!S.active && settings.enabled && S.videoId && (!vid || vid === S.videoId)) {
        const sess = S.awaiting ? S.awaiting.sess : S.session;
        S.awaiting = null;
        useCaptured(entry, S.videoId, sess);
      }
    } catch (e) {
      L('handleCaptured lỗi:', e);
    }
  }

  async function useCaptured(entry, videoId, sess) {
    const raw = parseAny(entry.body);
    L(`[Cách 3] Parse gói đã bắt: ${raw.length} dòng`);
    if (!raw.length || sess !== S.session) return false;
    const cues = mergeCues(raw);
    if (!cues.length) return false;
    await finishLoad(cues, { languageCode: entry.lang || 'en', kind: entry.kind }, videoId, sess);
    return true;
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'rexapf-inject' || ev.data.type !== 'TIMEDTEXT') return;
    handleCaptured(ev.data);
  });

  async function loadCaptions(videoId, sess) {
    const sources = [
      ['Cách 1: thẻ <script> ytInitialPlayerResponse', () => srcScriptTag(videoId)],
      ['Cách 1b: player API của YouTube', () => srcPlayerApi(videoId, sess)],
      ['Cách 2: fetch lại HTML của video', () => srcFetchHtml(videoId)],
      ['Dự phòng: InnerTube ANDROID', () => srcInnertube(videoId)]
    ];
    let totalTracks = 0;

    // Gói đã bắt từ trước (người dùng bật CC sớm) là nguồn đáng tin nhất
    const cap = capturedByVideo.get(videoId);
    if (cap) {
      L('[Cách 3] Dùng gói timedtext đã bắt trước đó');
      const raw = parseAny(cap.body);
      if (raw.length) return { cues: mergeCues(raw), track: { languageCode: cap.lang || 'en', kind: cap.kind }, totalTracks: 1 };
    }

    for (const [label, fn] of sources) {
      L(`Đang thử ${label} ...`);
      let tracks = [];
      try { tracks = await fn(); } catch (e) { L(`  ${label} ném lỗi:`, e); }
      if (sess !== S.session) return null;
      L(`  -> tìm thấy ${tracks.length} track phụ đề`, tracks.map((t) => `${t.languageCode}${t.kind ? '(' + t.kind + ')' : ''}`).join(', '));
      if (!tracks.length) continue;
      totalTracks = Math.max(totalTracks, tracks.length);
      for (const track of orderTracks(tracks).slice(0, 3)) {
        L(`  Thử track "${track.languageCode}" ${track.kind || 'manual'}`);
        const raw = await fetchTrackRaw(track);
        if (sess !== S.session) return null;
        if (!raw.length) { L('  -> track này không tải được nội dung'); continue; }
        const cues = mergeCues(raw);
        L(`  -> gom ${raw.length} dòng thành ${cues.length} câu`);
        if (cues.length) return { cues, track, totalTracks };
      }
      // Nếu trong lúc thử các nguồn trên mà inject.js đã bắt được gói timedtext thật -> dùng ngay
      const capMid = capturedByVideo.get(videoId);
      if (capMid) {
        L('[Cách 3] Dùng gói timedtext vừa bắt được trong lúc tải');
        const raw = parseAny(capMid.body);
        if (raw.length) return { cues: mergeCues(raw), track: { languageCode: capMid.lang || 'en', kind: capMid.kind }, totalTracks: Math.max(1, totalTracks) };
      }
    }
    return { cues: null, totalTracks };
  }

  /* ================================================================ */
  /* Vòng đời video                                                    */
  /* ================================================================ */
  /* ================================================================ */
  /* Bối cảnh video & Từ điển thuật ngữ tự động (không cần nhập tay)   */
  /* ================================================================ */
  const DOMAIN_RULES = [
    {
      name: 'Công nghệ & Lập trình / AI',
      re: /\b(ai|llm|gpt|claude|gemini|deepseek|agent|prompt|api|sdk|python|javascript|typescript|react|docker|kubernetes|git|github|linux|database|sql|cloud|server|code|coding|developer|programming|algorithm|neural|model|token|mcp|cursor|vscode)\b/i,
      hint: 'giữ nguyên thuật ngữ chuyên ngành IT/AI phổ biến như API, Prompt, Token, Framework, Deploy, Debug, Model, Agent'
    },
    {
      name: 'Tài chính & Đầu tư',
      re: /\b(stock|market|crypto|bitcoin|btc|eth|trading|invest|investing|portfolio|etf|fed|inflation|gdp|bull|bear|candle|forex|dividend|bond|roi|revenue|profit|valuation|finance)\b/i,
      hint: 'dùng đúng thuật ngữ tài chính tiếng Việt (cổ phiếu, trái phiếu, lạm phát, thanh khoản, danh mục, lãi suất) và giữ nguyên mã/chỉ số như S&P 500, ETF, ROI, Fed'
    },
    {
      name: 'Y khoa & Sức khỏe',
      re: /\b(doctor|medical|medicine|health|symptom|diagnosis|treatment|clinical|therapy|vaccine|virus|bacteria|protein|dna|rna|neuron|brain|heart|blood|cancer|sleep|nutrition|workout|muscle)\b/i,
      hint: 'dùng thuật ngữ y học/sinh học chính xác, dễ hiểu cho người nghe phổ thông'
    },
    {
      name: 'Game & Esports',
      re: /\b(game|gaming|gameplay|boss|quest|build|nerf|buff|meta|fps|rpg|moba|esports|stream|twitch|steam|playstation|xbox|nintendo|minecraft|valorant|league|dota|elden|gta)\b/i,
      hint: 'giữ nguyên tên game, nhân vật, kỹ năng và từ quen thuộc của game thủ (boss, buff, nerf, meta, build, rank)'
    }
  ];

  const COMMON_CAPS = new Set([
    'The', 'This', 'That', 'These', 'Those', 'There', 'Here', 'What', 'When', 'Where', 'Why', 'How', 'Who',
    'And', 'But', 'Because', 'So', 'If', 'Then', 'Now', 'Well', 'Just', 'Also', 'Actually', 'Basically',
    'You', 'Your', 'We', 'Our', 'They', 'Their', 'He', 'She', 'It', 'Its', 'Yes', 'No', 'Not', 'All',
    'One', 'Two', 'Three', 'First', 'Second', 'Next', 'Today', 'Let', 'Like', 'Right', 'Okay', 'Really',
    'Very', 'More', 'Most', 'Some', 'Many', 'Every', 'Other', 'New', 'Good', 'Great', 'Best', 'Thank', 'Thanks'
  ]);

  function extractVideoMeta() {
    try {
      const h1 =
        document.querySelector('ytd-watch-metadata h1 yt-formatted-string') ||
        document.querySelector('h1.ytd-watch-metadata') ||
        document.querySelector('meta[name="title"]');
      const rawTitle = h1 ? (h1.textContent || h1.getAttribute('content') || '') : document.title;
      const title = cleanText(rawTitle).replace(/\s*-\s*YouTube$/i, '').trim();

      const descEl =
        document.querySelector('#description-inline-expander yt-attributed-string') ||
        document.querySelector('meta[name="description"]');
      const rawDesc = descEl ? (descEl.textContent || descEl.getAttribute('content') || '') : '';
      const description = cleanText(rawDesc).slice(0, 320);
      return { title, description };
    } catch (e) {
      return { title: '', description: '' };
    }
  }

  /** Tự động nhận diện lĩnh vực + trích thuật ngữ/tên riêng lặp lại từ tiêu đề, mô tả và phụ đề */
  function buildAutoGlossary(meta, cues) {
    const sample =
      (meta.title || '') + ' ' +
      (meta.description || '') + ' ' +
      cues.slice(0, 120).map((c) => c.text).join(' ');

    // 1) Nhận diện lĩnh vực
    let best = null;
    let bestHits = 0;
    for (const d of DOMAIN_RULES) {
      const g = new RegExp(d.re.source, 'gi');
      const m = sample.match(g);
      const hits = m ? m.length : 0;
      if (hits > bestHits) { bestHits = hits; best = d; }
    }

    // 2) Tự trích các từ viết tắt (API, LLM, GPU...), CamelCase (TypeScript, ChatGPT...) và tên riêng lặp >= 2 lần
    const freq = new Map();
    const add = (term, weight = 1) => {
      const t = term.trim();
      if (t.length < 2 || t.length > 32 || COMMON_CAPS.has(t)) return;
      freq.set(t, (freq.get(t) || 0) + weight);
    };

    const scan = (str, weight) => {
      // Viết tắt in hoa (2-8 ký tự) hoặc có số như GPT-4, S&P, v4
      for (const m of str.matchAll(/\b([A-Z]{2,8}(?:[-+.]?\d+)?|[A-Z][a-z]+[A-Z][A-Za-z0-9]*)\b/g)) {
        add(m[1], weight);
      }
      // Tên riêng 2 từ viết hoa liên tiếp (ví dụ Open AI, Claude Code, Wall Street)
      for (const m of str.matchAll(/\b([A-Z][a-z]{2,}\s+[A-Z][a-z]{2,})\b/g)) {
        add(m[1], weight);
      }
    };

    scan(meta.title || '', 3);
    scan(meta.description || '', 2);
    for (const c of cues.slice(0, 160)) scan(c.text, 1);

    const terms = Array.from(freq.entries())
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 22)
      .map(([t]) => t);

    return {
      domain: bestHits >= 2 && best ? best.name : '',
      hint: bestHits >= 2 && best ? best.hint : '',
      terms
    };
  }

  async function finishLoad(cues, track, videoId, sess) {
    if (sess !== S.session) return;
    S.awaiting = null;
    S.cues = cues;
    S.translatedCount = 0;
    S.lastLocateIdx = 0;
    S.trackKey = `${track.languageCode}|${track.kind || 'manual'}|${cues.length}`;
    S.needTranslate = !/^vi/i.test(track.languageCode);
    S.videoMeta = extractVideoMeta();
    try {
      S.glossary = buildAutoGlossary(S.videoMeta, cues);
    } catch (e) {
      L('buildAutoGlossary lỗi (bỏ qua):', e);
      S.glossary = { domain: '', hint: '', terms: [] };
    }
    L(
      `Đã nạp ${cues.length} câu, track=${S.trackKey}, cần dịch=${S.needTranslate}` +
      (S.glossary.domain ? ` | chủ đề: ${S.glossary.domain}` : '') +
      (S.glossary.terms.length ? ` | ${S.glossary.terms.length} thuật ngữ tự động: ${S.glossary.terms.slice(0, 8).join(', ')}` : '')
    );

    if (!S.needTranslate) {
      cues.forEach((c) => { c.vi = c.text; });
      S.translatedCount = cues.length;
    } else {
      const r = await sendBg({ type: 'DB_GET', videoId });
      if (sess !== S.session) return;
      if (r.ok && r.record && r.record.trackKey === S.trackKey) {
        let n = 0;
        for (const [k, v] of Object.entries(r.record.translations || {})) {
          const c = cues[Number(k)];
          if (c && typeof v === 'string') { c.vi = v; n++; }
        }
        S.translatedCount = n;
        L(`IndexedDB: nạp ${n} bản dịch đã lưu cho video ${videoId}`);
      } else {
        L('IndexedDB: chưa có bản dịch lưu cho video này');
      }
    }
    S.errTrans = null;
    S.errTts = null;
    S.halted = false;
    S.failStreak = 0;
    S.lastSpoken = -1;
    S.active = true;
    duck(); // giữ ổn định âm lượng tiếng gốc ngay khi bắt đầu thuyết minh, không giật lên xuống giữa các câu
    // Tăng tốc mở đầu: bắn ngay lô ưu tiên 4 câu tại vị trí hiện tại để vào tiếng chỉ sau ~1-1.5s
    const vInit = getVideo();
    const initBase = vInit ? Math.max(0, locate(vInit.currentTime).cur >= 0 ? locate(vInit.currentTime).cur : locate(vInit.currentTime).next) : 0;
    if (S.needTranslate) translateFastAt(initBase);
    else prefetchTts(initBase);
    clearInterval(S.timer);
    S.timer = setInterval(tick, TICK_MS);
    setTimeout(tick, 0);
  }

  async function startVideo() {
    stopAll();
    const sess = ++S.session;
    const videoId = getVideoId();
    S.videoId = videoId;
    S.awaiting = null;
    if (!videoId || !settings.enabled) {
      setTimeout(ensurePlayerControls, 800);
      return;
    }
    try { ensurePlayerControls(); } catch (e) { L('ensurePlayerControls lỗi:', e); }
    try { updateStatusPill('Đang tải phụ đề…', 'loading'); } catch (e) { /* ignore */ }
    L(`=== Bắt đầu video ${videoId} ===`);

    try {
      const loaded = await loadCaptions(videoId, sess);
      if (sess !== S.session || S.active) return;
      if (loaded && loaded.cues) {
        await finishLoad(loaded.cues, loaded.track, videoId, sess);
        return;
      }
      // Cách 3: tự động bật nhanh nút CC của YouTube để trình phát tải /api/timedtext kèm token `pot`
      S.awaiting = { videoId, sess };
      const ccBtn = document.querySelector('.ytp-subtitles-button');
      if (ccBtn && ccBtn.offsetParent !== null && !ccBtn.disabled) {
        const wasOn = ccBtn.getAttribute('aria-pressed') === 'true';
        L('Tự kích hoạt nút CC trên trình phát để lấy gói phụ đề có token pot...');
        if (wasOn) {
          ccBtn.click();
          await sleep(250);
          if (sess !== S.session || S.active) return;
          ccBtn.click();
        } else {
          S.autoCcRestore = ccBtn;
          ccBtn.click();
        }
        await sleep(1800);
        if (sess !== S.session || S.active) return;
        // Nếu vẫn chưa bắt được thì khôi phục trạng thái nút CC
        if (S.autoCcRestore) {
          const b = S.autoCcRestore;
          S.autoCcRestore = null;
          try { if (b.getAttribute('aria-pressed') === 'true') b.click(); } catch (e) { /* ignore */ }
        }
      }
      if (loaded && loaded.totalTracks > 0) {
        L(`Có ${loaded.totalTracks} track nhưng không tải được nội dung (thường do thiếu token pot). Đang chờ bắt gói timedtext - hãy bật nút CC.`);
        toast('Chưa tải được phụ đề tự động. Hãy bật nút CC trên trình phát, tiện ích sẽ lấy phụ đề ngay.', { key: 'needcc', ms: 12000 });
      } else {
        L('Không tìm thấy track phụ đề nào bằng mọi cách. Vẫn chờ bắt gói timedtext nếu bạn bật CC.');
        toast('Không tìm thấy phụ đề. Nếu video có nút CC, hãy bật CC để tiện ích bắt phụ đề.', { key: 'nosubs', ms: 9000 });
      }
    } catch (e) {
      L('startVideo lỗi:', e);
      toast('Không thể tải phụ đề: ' + ((e && e.message) || e), { key: 'loaderr', once: true });
    }
  }

  function stopAll() {
    S.session++; // vô hiệu hóa mọi tác vụ bất đồng bộ đang chờ
    S.active = false;
    S.awaiting = null;
    clearInterval(S.timer);
    S.timer = null;
    stopSpeaking(true);
    unduck(true);
    clearTts(true);
    unbindVideo();
    S.cues = [];
    S.translatedCount = 0;
    S.lastLocateIdx = 0;
    S.translating = false;
    S.fastTranslating = false;
    S.isSeeking = false;
    clearTimeout(S.seekTimer);
    S.seekTimer = null;
    S.lastSpoken = -1;
    renderOverlay(null);
    updateStatusPill(null);
    syncPlayerControls();
  }

  /* ================================================================ */
  /* Gắn sự kiện video                                                 */
  /* ================================================================ */
  const videoHandlers = {
    pause: () => pauseSpeaking(),
    play: () => resumeSpeaking(),
    seeking: () => {
      S.isSeeking = true;
      clearTimeout(S.seekTimer);
      S.seekTimer = null;
      stopSpeaking();
      S.lastSpoken = -1;
    },
    seeked: () => onSeeked(),
    ended: () => stopSpeaking(true),
    volumechange: () => {
      const v = S.video;
      if (!v || S.fading) return;
      // Khi đang bật thuyết minh: khóa chặt âm lượng video gốc ở đúng mức duckLevel(),
      // chặn tuyệt đối việc YouTube (Stable Volume / chuyển chất lượng / hết quảng cáo) tự đẩy lên 100%.
      if (settings.enabled && S.active && !isAdShowing()) {
        const target = duckLevel();
        if (Math.abs(v.volume - target) > 0.01) {
          S.fading = true;
          S.setVol = target;
          v.volume = target;
          S.fading = false;
        }
        return;
      }
      if (Math.abs(v.volume - S.setVol) <= 0.03) return;
      S.ducked = false;
      S.origVolume = v.volume;
    }
  };

  function bindVideo(v) {
    if (S.video === v) return;
    unbindVideo();
    S.video = v;
    for (const [ev, fn] of Object.entries(videoHandlers)) v.addEventListener(ev, fn);
  }

  function unbindVideo() {
    if (!S.video) return;
    for (const [ev, fn] of Object.entries(videoHandlers)) S.video.removeEventListener(ev, fn);
    S.video = null;
  }

  /* ================================================================ */
  /* Tick: đồng bộ thời gian, dịch lazy, đọc                           */
  /* ================================================================ */
  function locate(t) {
    const c = S.cues;
    const len = c.length;
    if (!len) return { cur: -1, next: 0 };
    // Fast-path O(1): kiểm tra ngay vị trí con trỏ lần trước (hoặc câu sát kế tiếp)
    const hint = S.lastLocateIdx;
    if (hint >= 0 && hint < len) {
      const h = c[hint];
      if (t >= h.start && t < h.end) return { cur: hint, next: hint + 1 };
      const nxt = hint + 1 < len ? c[hint + 1] : null;
      if (t >= h.end && (!nxt || t < nxt.start)) return { cur: -1, next: hint + 1 };
      if (nxt && t >= nxt.start && t < nxt.end) {
        S.lastLocateIdx = hint + 1;
        return { cur: hint + 1, next: hint + 2 };
      }
    }
    // Nhị phân O(log N) khi người dùng tua hoặc nhảy đoạn
    let lo = 0, hi = len - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans >= 0) S.lastLocateIdx = ans;
    const cur = ans >= 0 && t < c[ans].end ? ans : -1;
    return { cur, next: ans + 1 };
  }

  function tick() {
    try {
      if (!ctrlWrap || !ctrlWrap.isConnected) {
        try { ensurePlayerControls(); } catch (e) { /* không để lỗi UI chặn dịch/đọc */ }
      }
      if (!S.active) {
        try { renderOverlay(null); } catch (e) { /* ignore */ }
        return;
      }
      const v = getVideo();
      if (!v) return;
      bindVideo(v);
      if (isAdShowing()) {
        if (S.speaking) stopSpeaking(true);
        try { renderOverlay(null); } catch (e) { /* ignore */ }
        return;
      }
      // Giữ khóa âm lượng gốc ổn định mỗi nhịp tick để YouTube không tự reset
      if (settings.enabled && !S.fading) {
        const targetVol = duckLevel();
        if (Math.abs(v.volume - targetVol) > 0.015) {
          S.fading = true;
          S.setVol = targetVol;
          v.volume = targetVol;
          S.fading = false;
        }
      }
      const t = v.currentTime;
      const { cur, next } = locate(t);
      const base = cur >= 0 ? cur : next;

      // Cập nhật phụ đề song ngữ nổi và pill trạng thái ở góc trên trái player
      try { renderOverlay(cur >= 0 ? S.cues[cur] : null); } catch (e) { /* ignore */ }
      try { syncStatusPillFromState(cur); } catch (e) { /* ignore */ }

      // Khi người dùng đang kéo rê thanh timeline -> không spam dịch/TTS ở các điểm lướt qua
      if (S.isSeeking) return;

      if (S.needTranslate) scheduleTranslation(t, base);
      prefetchTts(base);

      if (v.paused || v.ended) return;

      // Anti-backlog 1: câu đang đọc chạy quá hạn (đã sang câu sau) -> cắt đuôi để bắt kịp
      if (S.speaking && t > S.speakDeadline) {
        L(`Anti-backlog: cắt đuôi câu #${S.lastSpoken} (trễ ${(t - S.speakDeadline).toFixed(1)}s)`);
        stopSpeaking();
      }
      if (cur >= 0 && cur > S.lastSpoken && !S.speaking) {
        const c = S.cues[cur];
        if (c.vi) {
          const minRemain = S.lastSpoken < 0 ? 0.15 : 0.4;
          // Anti-backlog 2: video đã vượt cue.end quá 2s -> bỏ ngay (không đọc bù)
          if (t - c.end > BACKLOG_SKIP) {
            L(`Anti-backlog: bỏ câu #${cur} (video vượt ${(t - c.end).toFixed(1)}s)`);
            S.lastSpoken = cur;
          } else if (t < c.end - minRemain) {
            const skipped = S.lastSpoken >= 0 ? cur - S.lastSpoken - 1 : 0;
            if (skipped > 0) L(`Anti-backlog: ${skipped} câu bị bỏ qua để theo kịp video`);
            speakCue(cur, Math.max(0, t - c.start));
          } else {
            // Câu hiện tại sắp kết thúc hẳn -> chốt để câu kế tiếp vào tiếng ngay không bị khựng
            S.lastSpoken = cur;
            prefetchTts(cur + 1);
          }
        }
      }
    } catch (e) {
      log('tick lỗi', e);
    }
  }

  /* ================================================================ */
  /* Dịch cuốn chiếu + Lô dịch nhanh ưu tiên khi tua timeline         */
  /* ================================================================ */
  function collectBatchItems(startIdx, maxCount) {
    const cues = S.cues;
    const items = [];
    for (let i = Math.max(0, startIdx); i < cues.length && items.length < maxCount; i++) {
      const c = cues[i];
      if (!c.vi && !c.skip && !c.inFlight) {
        const next = cues[i + 1];
        const d = Math.round(((next ? next.start : c.end + 1) - c.start) * 10) / 10;
        items.push({ i, t: c.text, d });
      }
    }
    return items;
  }

  /** Lô ưu tiên 4 câu ngay vị trí vừa tua -> chạy song song không bị chặn bởi lô nền cũ */
  function translateFastAt(base) {
    if (!S.needTranslate || S.halted || S.fastTranslating || Date.now() < S.retryAt) return;
    const cues = S.cues;
    // Chỉ bắn lô nhanh nếu ngay tại base (hoặc câu sát kế tiếp) chưa có bản dịch
    const c0 = cues[base];
    const c1 = cues[base + 1];
    if ((c0 && (c0.vi || c0.inFlight)) && (!c1 || c1.vi || c1.inFlight)) return;
    const items = collectBatchItems(base, FAST_SEEK_BATCH);
    if (!items.length) return;
    translateBatch(items, { fast: true });
  }

  function scheduleTranslation(t, base) {
    if (S.translating || S.halted || Date.now() < S.retryAt) return;
    const cues = S.cues;
    let first = -1;
    for (let i = Math.max(0, base); i < cues.length; i++) {
      if (!cues[i].vi && !cues[i].skip && !cues[i].inFlight) { first = i; break; }
    }
    if (first < 0) return;
    // Tải trước: còn <= 8 câu đã dịch phía trước (tức đã xem tới câu 7 của lô 15)
    // hoặc vùng đệm dịch trước chưa đủ 90 giây.
    const aheadCount = first - Math.max(0, base);
    if (!(cues[first].start <= t + LOOKAHEAD || aheadCount <= BATCH_SIZE - PREFETCH_AT)) return;
    const items = collectBatchItems(first, BATCH_SIZE);
    if (items.length) translateBatch(items, { fast: false });
  }

  async function translateBatch(items, { fast = false } = {}) {
    const sess = S.session;
    if (fast) S.fastTranslating = true;
    else S.translating = true;
    for (const it of items) {
      if (S.cues[it.i]) S.cues[it.i].inFlight = true;
    }
    L(`Dịch${fast ? ' NHANH (tua)' : ''}: gửi lô ${items.length} câu (#${items[0].i}-#${items[items.length - 1].i})...`);
    try {
      const res = await sendBg({
        type: 'TRANSLATE_BATCH',
        videoId: S.videoId,
        trackKey: S.trackKey,
        cueCount: S.cues.length,
        videoMeta: S.videoMeta,
        glossary: S.glossary,
        items
      });
      if (sess !== S.session) return;

      if (res.ok) {
        S.failStreak = 0;
        S.errTrans = null;
        const map = res.translations || {};
        L(`Dịch${fast ? ' NHANH' : ''}: thành công ${Object.keys(map).length}/${items.length} câu`);
        for (const it of items) {
          const c = S.cues[it.i];
          if (!c) continue;
          const v = map[it.i];
          if (typeof v === 'string' && v) {
            if (!c.vi) S.translatedCount++;
            c.vi = v;
          } else if (++c.fail >= 2) {
            c.skip = true;
          }
        }
        if (fast && items.length) prefetchTts(items[0].i);
        setTimeout(tick, 0); // đọc ngay khi có bản dịch, không chờ nhịp tick kế
        return;
      }

      L(`Dịch: THẤT BẠI [${res.code}] ${res.message || ''}`);
      S.errTrans = res.message || res.code || 'Lỗi dịch không xác định';
      if (res.code === 'AUTH' || res.code === 'NO_KEY' || res.code === 'MODEL') {
        S.halted = true; // thử lại cũng vô ích cho tới khi người dùng sửa cài đặt
        toast(S.errTrans, { key: res.code, ms: 12000 });
      } else {
        S.failStreak++;
        S.retryAt = Date.now() + 5000 * S.failStreak;
        if (S.failStreak >= 3) {
          S.halted = true;
          toast('Không thể dịch phụ đề: ' + S.errTrans, { key: 'transfail', ms: 12000 });
        }
      }
    } catch (e) {
      log('translateBatch lỗi', e);
      S.errTrans = 'Lỗi nội bộ khi dịch: ' + ((e && e.message) || e);
      S.failStreak++;
      S.retryAt = Date.now() + 5000;
    } finally {
      for (const it of items) {
        if (S.cues[it.i]) S.cues[it.i].inFlight = false;
      }
      if (sess === S.session) {
        if (fast) S.fastTranslating = false;
        else S.translating = false;
      }
    }
  }

  /* ================================================================ */
  /* TTS: VieNeu Local (GPU trên máy) + dự phòng Google Translate TTS */
  /* ================================================================ */
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** Nếu server VieNeu Local chưa chạy -> tạm chuyển sang Google TTS 30s rồi tự thử lại */
  function markVieneuLocalFail(res) {
    const code = (res && res.code) || 'OFFLINE';
    S.errTts = ((res && res.message) || 'Lỗi VieNeu Local') + ' → đang dùng dự phòng Google TTS';
    L('VieNeu Local lỗi:', code, res && res.message);
    let ms = 0, msg = null;
    if (code === 'OFFLINE') {
      ms = 30e3;
      msg = 'Chưa bật VieNeu Local Server (start-vieneu-local.bat). Tạm dùng Google TTS 30s.';
    } else if (code === 'LOADING') {
      ms = 10e3;
      msg = 'VieNeu Local đang nạp model lên GPU… tạm dùng Google TTS 10s.';
    } else if (++S.vieneuLocalFails >= 2) {
      ms = 30e3;
      msg = 'VieNeu Local phản hồi lỗi/chậm, tạm dùng Google TTS 30s.';
    }
    if (ms) {
      S.vieneuLocalBlockedUntil = Date.now() + ms;
      S.vieneuLocalFails = 0;
      toast(msg, { key: 'vieneulocal-' + code, once: true, ms: 8000 });
    }
  }

  function getTts(idx) {
    const voice = settings.voice;
    const hit = S.tts.get(idx);
    if (hit && hit.voice === voice) return hit.promise;
    const cue = S.cues[idx];
    if (!cue || !cue.vi) return Promise.reject(new Error('Chưa có bản dịch tiếng Việt'));

    const p = (async () => {
      // 1) VieNeu Local Server (GPU trên máy, miễn phí 100%)
      if (voice === 'vieneu_local' && Date.now() >= S.vieneuLocalBlockedUntil) {
        const lRes = await sendBg({ type: 'VIENEU_LOCAL_TTS', text: cue.vi });
        if (lRes && lRes.ok && lRes.dataUrl) {
          S.vieneuLocalFails = 0;
          S.errTts = null;
          return {
            url: lRes.dataUrl,
            est: Math.max(1.0, cue.vi.length / 13.5),
            provider: 'vieneu_local',
            isDataUrl: true
          };
        }
        markVieneuLocalFail(lRes || { code: 'OFFLINE', message: 'Không có phản hồi VieNeu Local' });
      }

      // 2) Google Translate TTS tiếng Việt (chế độ chọn trực tiếp hoặc dự phòng)
      const gRes = await sendBg({ type: 'GOOGLE_TTS', text: cue.vi });
      if (gRes && gRes.ok) {
        if (voice === 'google_tts') S.errTts = null;
        const bytes = b64ToBytes(gRes.base64);
        const url = URL.createObjectURL(new Blob([bytes], { type: gRes.mime || 'audio/mpeg' }));
        return { url, est: bytes.length / 4000, provider: 'google' };
      }
      const msg = (gRes && (gRes.message || gRes.code)) || 'Google TTS lỗi';
      S.errTts = 'Lỗi kết nối TTS: ' + msg;
      throw new Error(msg);
    })();

    S.tts.set(idx, { voice, promise: p });
    p.catch(() => { if (S.tts.get(idx) && S.tts.get(idx).promise === p) S.tts.delete(idx); });
    return p;
  }

  function revokeInfoUrl(info) {
    if (info && info.url && !info.isDataUrl) {
      try { URL.revokeObjectURL(info.url); } catch (e) { /* ignore */ }
    }
  }

  function prefetchTts(base) {
    for (let i = base; i < Math.min(S.cues.length, base + PREFETCH_AHEAD + 1); i++) {
      const c = S.cues[i];
      if (!c || !c.vi || i <= S.lastSpoken) continue;
      if (!S.tts.has(i)) getTts(i).catch((e) => L('prefetch TTS lỗi:', e && e.message));
    }
    for (const [i, e] of S.tts) {
      if (i < base - 3 || i > base + 10) {
        S.tts.delete(i);
        e.promise.then(revokeInfoUrl).catch(() => {});
      }
    }
  }

  function clearTts() {
    for (const [, e] of S.tts) e.promise.then(revokeInfoUrl).catch(() => {});
    S.tts.clear();
  }

  /** Người dùng tua video: debounce 180ms khi kéo rê, sau đó dịch ưu tiên 4 câu & đọc ngay */
  function onSeeked() {
    try {
      stopSpeaking();
      S.lastSpoken = -1;
      S.isSeeking = true;
      clearTimeout(S.seekTimer);
      const sess = S.session;
      S.seekTimer = setTimeout(() => {
        if (sess !== S.session) return;
        S.seekTimer = null;
        S.isSeeking = false;
        const v = getVideo();
        if (v && S.cues.length) {
          const { cur, next } = locate(v.currentTime);
          const base = cur >= 0 ? cur : next;
          let dropped = 0;
          for (const [i, e] of S.tts) {
            if (i < base || i > base + PREFETCH_AHEAD) {
              S.tts.delete(i);
              e.promise.then(revokeInfoUrl).catch(() => {});
              dropped++;
            }
          }
          L(`Tua tới ${v.currentTime.toFixed(1)}s (câu #${base}): xóa ${dropped} âm thanh cũ, kích hoạt dịch nhanh 4 câu`);
          translateFastAt(base);
          prefetchTts(base);
        }
        tick();
      }, SEEK_DEBOUNCE_MS);
    } catch (e) {
      S.isSeeking = false;
      log('onSeeked lỗi', e);
    }
  }

  function cueLimit(idx) {
    const c = S.cues[idx];
    const nxt = S.cues[idx + 1];
    return nxt ? nxt.start : c.end + 1.0;
  }

  function remainingAvail(idx) {
    const v = getVideo();
    const rate = (v && v.playbackRate) || 1;
    const now = v ? v.currentTime : S.cues[idx].start;
    return Math.max(0.8, (cueLimit(idx) - now) / rate);
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
  }

  function playAudio(info, idx, token) {
    return new Promise((resolve, reject) => {
      const a = new Audio();
      a.preload = 'auto';
      a.preservesPitch = true;
      a.volume = clamp(Number(settings.dubVolume != null ? settings.dubVolume : 100) / 100, 0, 1);
      a.src = info.url;
      const baseRate = clamp(Number(settings.speechRate) || 1.0, 0.75, 1.5);
      a.playbackRate = clamp(Math.max(baseRate, info.est / remainingAvail(idx)), 0.75, Math.max(MAX_RATE, baseRate));
      const guard = setTimeout(() => resolve(), (info.est + 8) * 1000);
      a.onloadedmetadata = () => {
        if (token !== S.speakToken) return;
        const d = a.duration;
        if (isFinite(d) && d > 0) {
          const avail = remainingAvail(idx);
          a.playbackRate = clamp(Math.max(baseRate, d / avail), 0.75, Math.max(MAX_RATE, baseRate));
          L(`Đồng bộ #${idx}: audio ${d.toFixed(2)}s, khả dụng ${avail.toFixed(2)}s -> ${a.playbackRate.toFixed(2)}x`);
        }
      };
      a.onended = () => { clearTimeout(guard); resolve(); };
      a.onerror = () => { clearTimeout(guard); reject(new Error('Không phát được âm thanh')); };
      S.audio = a;
      a.play().catch((e) => { clearTimeout(guard); reject(e); });
    });
  }

  async function speakCue(idx) {
    const cue = S.cues[idx];
    if (!cue || !cue.vi || !cue.vi.trim()) return;

    const token = ++S.speakToken;
    S.lastSpoken = idx;
    S.speaking = true;
    S.speakDeadline = cueLimit(idx) + 0.8;

    const finished = () => {
      if (token !== S.speakToken) return;
      S.speaking = false;
      S.audio = null;
      // Giải phóng ngay buffer âm thanh WAV/MP3 của câu đã đọc xong để RAM luôn nhẹ
      for (const [i, entry] of S.tts) {
        if (i <= idx) {
          S.tts.delete(i);
          entry.promise.then(revokeInfoUrl).catch(() => {});
        }
      }
      unduck();
    };

    try {
      duck();
      const waitMs = settings.voice === 'vieneu_local' ? 12000 : 6000;
      const info = await withTimeout(getTts(idx), waitMs);
      if (token !== S.speakToken) return;
      const vNow = getVideo();
      if (vNow && vNow.currentTime >= cueLimit(idx) - 0.3) {
        L(`Anti-backlog: bỏ câu #${idx} vì âm thanh đến quá trễ`);
        finished();
        return;
      }
      L(`Đọc câu #${idx} (${info.provider}): ${cue.vi.slice(0, 60)}`);
      await playAudio(info, idx, token);
    } catch (e) {
      if (token !== S.speakToken) return;
      L(`TTS lỗi ở câu #${idx}:`, e && e.message);
      if (S.audio) { try { S.audio.pause(); } catch (x) { /* ignore */ } S.audio = null; }
    }
    finished();
  }

  function stopSpeaking() {
    S.speakToken++;
    try {
      if (S.audio) { S.audio.pause(); S.audio.removeAttribute('src'); S.audio = null; }
    } catch (e) { /* ignore */ }
    S.speaking = false;
    unduck(false);
  }

  function pauseSpeaking() {
    try { if (S.audio && !S.audio.paused) S.audio.pause(); } catch (e) { /* ignore */ }
  }

  function resumeSpeaking() {
    try { if (S.audio && S.audio.paused && !S.audio.ended) S.audio.play().catch(() => {}); } catch (e) { /* ignore */ }
  }

  /* ================================================================ */
  /* Audio Ducking mượt (Fade 180–240ms + giữ 0.5s giữa 2 câu)        */
  /* ================================================================ */
  const DUCK_FADE_DOWN_MS = 180;
  const DUCK_FADE_UP_MS = 240;
  const DUCK_HOLD_MS = 500;
  let fadeRaf = null;
  let unduckHoldTimer = null;

  function duckLevel() {
    if (settings.origMuted) return 0;
    return clamp(Number(settings.duckPercent) / 100, 0, 1);
  }

  function fadeVolume(target, durationMs) {
    try {
      const v = getVideo();
      if (!v) return;
      if (fadeRaf) { cancelAnimationFrame(fadeRaf); fadeRaf = null; }
      target = clamp(target, 0, 1);
      const from = v.volume;
      if (Math.abs(from - target) < 0.008 || durationMs <= 0) {
        S.fading = true;
        S.setVol = target;
        v.volume = target;
        S.fading = false;
        return;
      }
      const start = performance.now();
      S.fading = true;
      const step = (now) => {
        const curV = getVideo();
        if (!curV) { S.fading = false; fadeRaf = null; return; }
        const p = Math.min(1, (now - start) / durationMs);
        // easeOutQuad cho cảm giác tai nghe mượt hơn
        const ease = 1 - (1 - p) * (1 - p);
        const val = clamp(from + (target - from) * ease, 0, 1);
        S.setVol = val;
        curV.volume = val;
        if (p < 1) {
          fadeRaf = requestAnimationFrame(step);
        } else {
          fadeRaf = null;
          S.fading = false;
        }
      };
      fadeRaf = requestAnimationFrame(step);
    } catch (e) {
      S.fading = false;
      log('fadeVolume lỗi', e);
    }
  }

  function duck() {
    try {
      clearTimeout(unduckHoldTimer);
      unduckHoldTimer = null;
      const v = getVideo();
      if (!v) return;
      if (!S.ducked && !settings.origMuted) {
        S.origVolume = v.volume > 0.05 ? v.volume : 1;
      }
      S.ducked = true;
      fadeVolume(duckLevel(), DUCK_FADE_DOWN_MS);
    } catch (e) {
      log('duck lỗi', e);
    }
  }

  function unduck(forceRestore = false) {
    try {
      clearTimeout(unduckHoldTimer);
      unduckHoldTimer = null;
      if (settings.origMuted) {
        if (!forceRestore) { fadeVolume(0, 120); return; }
      }
      // Khi đang bật thuyết minh: giữ ổn định âm lượng tiếng gốc ở mức duckLevel(),
      // không tự vọt lên 100% ở khoảng nghỉ giữa các câu gây giật tai người nghe.
      if (!forceRestore && settings.enabled && S.active) {
        return;
      }
      if (!S.ducked) return;
      S.ducked = false;
      fadeVolume(S.origVolume, DUCK_FADE_UP_MS);
    } catch (e) {
      log('unduck lỗi', e);
    }
  }

  function applyOrigMute() {
    try {
      const v = getVideo();
      if (!v) return;
      if (settings.origMuted) {
        if (!S.ducked && v.volume > 0.05) S.origVolume = v.volume;
        S.ducked = true;
        fadeVolume(0, 150);
      } else if (settings.enabled && S.active) {
        S.ducked = true;
        fadeVolume(duckLevel(), 180);
      } else {
        S.ducked = false;
        fadeVolume(S.origVolume, 180);
      }
    } catch (e) { /* ignore */ }
  }

  /* ================================================================ */
  /* Giao diện trên trình phát YouTube:                                */
  /* 1) Phụ đề song ngữ nổi (kéo thả, chỉnh cỡ chữ, bật/tắt tiếng gốc) */
  /* 2) Thanh nút điều khiển nhanh cạnh nút CC                         */
  /* ================================================================ */
  function saveQuickSetting(patch) {
    try {
      chrome.storage.local.set(patch).catch(() => {});
    } catch (e) { /* ignore */ }
  }

  function injectPlayerStyles() {
    if (document.getElementById('rexapf-player-style')) return;
    const st = document.createElement('style');
    st.id = 'rexapf-player-style';
    st.textContent = `
      #rexapf-sub-overlay {
        position: absolute; z-index: 62; max-width: 82%; transform: translateX(-50%);
        padding: 8px 16px; border-radius: 10px; text-align: center;
        background: rgba(12, 12, 12, 0.74); backdrop-filter: blur(4px);
        color: #fff; font-family: "Segoe UI", Roboto, Arial, sans-serif;
        text-shadow: 0 1px 3px rgba(0,0,0,.9); cursor: grab; user-select: none;
        transition: opacity .15s ease; pointer-events: auto;
        box-shadow: 0 4px 18px rgba(0,0,0,.35); border: 1px solid rgba(255,255,255,.08);
      }
      #rexapf-sub-overlay.dragging { cursor: grabbing; border-color: #ff5722; }
      #rexapf-sub-overlay[hidden] { display: none !important; }
      #rexapf-sub-vi { font-weight: 600; line-height: 1.35; }
      #rexapf-sub-en {
        margin-top: 4px; color: rgba(255, 226, 214, 0.88); font-weight: 400; line-height: 1.3;
      }
      #rexapf-sub-bar {
        position: absolute; top: -26px; right: 0; display: flex; gap: 4px;
        opacity: 0; transition: opacity .15s; padding: 2px 4px; border-radius: 6px;
        background: rgba(20, 20, 20, 0.88);
      }
      #rexapf-sub-overlay:hover #rexapf-sub-bar,
      #rexapf-sub-overlay.dragging #rexapf-sub-bar { opacity: 1; }
      #rexapf-sub-bar button {
        border: none; background: transparent; color: #eee; font: 600 11px/1 sans-serif;
        padding: 4px 6px; border-radius: 4px; cursor: pointer;
      }
      #rexapf-sub-bar button:hover { background: #ff5722; color: #fff; }
      #rexapf-player-ctrls {
        display: inline-flex; align-items: center; gap: 2px; vertical-align: top; height: 100%;
        margin-right: 4px;
      }
      #rexapf-player-ctrls .rex-pbtn {
        display: inline-flex; align-items: center; justify-content: center;
        min-width: 32px; height: 32px; padding: 0 6px; border: none; border-radius: 6px;
        background: transparent; color: rgba(255,255,255,.88); cursor: pointer;
        font: 700 12px/1 "Segoe UI", Roboto, sans-serif; transition: background .15s, color .15s, opacity .15s;
      }
      #rexapf-player-ctrls .rex-pbtn:hover { background: rgba(255,255,255,.15); color: #fff; }
      #rexapf-player-ctrls .rex-pbtn.on { color: #ff7043; }
      #rexapf-player-ctrls .rex-pbtn.off { opacity: .5; }
      #vv-status-pill {
        position: absolute; top: 14px; left: 14px; z-index: 63;
        display: inline-flex; align-items: center; gap: 9px;
        padding: 5px 13px 5px 6px; border-radius: 999px;
        background: rgba(15, 15, 18, 0.84); backdrop-filter: blur(8px);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.38);
        color: #fff; font: 600 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        pointer-events: auto; user-select: none; cursor: pointer;
        transition: opacity .22s ease, transform .22s ease;
      }
      #vv-status-pill[hidden] { display: none !important; }
      #vv-status-pill.idle { opacity: .72; }
      #vv-status-pill.idle:hover { opacity: 1; }
      #vv-status-pill .vv-logo {
        width: 22px; height: 22px; border-radius: 7px;
        background: linear-gradient(135deg, #ef4444, #d32f2f);
        display: grid; place-items: center; color: #fff; flex-shrink: 0;
        box-shadow: 0 1px 6px rgba(229, 57, 53, .45);
      }
      #vv-status-pill .vv-txt { white-space: nowrap; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
      #vv-status-pill .vv-eq {
        display: inline-flex; align-items: flex-end; gap: 2.5px; height: 13px; margin-left: 1px;
      }
      #vv-status-pill .vv-eq i {
        display: block; width: 3px; border-radius: 2px; background: #ef4444; height: 5px;
      }
      #vv-status-pill.speaking .vv-eq i:nth-child(1) { animation: vv-eq-bar .65s ease-in-out infinite; }
      #vv-status-pill.speaking .vv-eq i:nth-child(2) { animation: vv-eq-bar .65s ease-in-out .16s infinite; }
      #vv-status-pill.speaking .vv-eq i:nth-child(3) { animation: vv-eq-bar .65s ease-in-out .32s infinite; }
      #vv-status-pill.idle .vv-eq i:nth-child(1) { height: 5px; opacity: .7; }
      #vv-status-pill.idle .vv-eq i:nth-child(2) { height: 10px; opacity: .85; }
      #vv-status-pill.idle .vv-eq i:nth-child(3) { height: 7px; opacity: .7; }
      #vv-status-pill .vv-spin {
        width: 13px; height: 13px; border-radius: 50%;
        border: 2px solid rgba(239, 68, 68, .28); border-top-color: #ef4444;
        animation: vv-spin .75s linear infinite; flex-shrink: 0;
      }
      @keyframes vv-eq-bar {
        0%, 100% { height: 4px; }
        50% { height: 13px; }
      }
      @keyframes vv-spin {
        to { transform: rotate(360deg); }
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  let statusPillEl = null;
  let statusPillTxt = null;
  let statusPillEq = null;
  let statusPillSpin = null;
  let statusPillHiddenByUser = false;

  function ensureStatusPill() {
    const player = getPlayer();
    if (!player) return null;
    injectPlayerStyles();
    if (statusPillEl && statusPillEl.isConnected && player.contains(statusPillEl)) return statusPillEl;

    const pill = document.createElement('div');
    pill.id = 'vv-status-pill';
    pill.hidden = true;
    pill.title = 'ViệtVoice AI (bấm để ẩn tạm thông báo)';
    pill.innerHTML =
      '<span class="vv-logo"><svg width="13" height="13" viewBox="0 0 24 24" fill="none">' +
      '<path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z" fill="currentColor"/>' +
      '</svg></span>' +
      '<span class="vv-txt">Đang tải…</span>' +
      '<span class="vv-spin" hidden></span>' +
      '<span class="vv-eq" hidden><i></i><i></i><i></i></span>';

    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      statusPillHiddenByUser = true;
      pill.hidden = true;
    });

    player.appendChild(pill);
    statusPillEl = pill;
    statusPillTxt = pill.querySelector('.vv-txt');
    statusPillSpin = pill.querySelector('.vv-spin');
    statusPillEq = pill.querySelector('.vv-eq');
    return pill;
  }

  let lastPillKey = '';
  function updateStatusPill(text, mode = 'idle') {
    if (!text || !settings.enabled) {
      if (statusPillEl && !statusPillEl.hidden) statusPillEl.hidden = true;
      lastPillKey = '';
      if (!text) statusPillHiddenByUser = false;
      return;
    }
    if (statusPillHiddenByUser && mode !== 'loading') return;
    const key = mode + '|' + text;
    if (key === lastPillKey && statusPillEl && statusPillEl.isConnected && !statusPillEl.hidden) return;
    const pill = ensureStatusPill();
    if (!pill) return;
    lastPillKey = key;
    statusPillTxt.textContent = text;
    pill.className = mode || 'idle';
    const isLoad = mode === 'loading';
    const isEq = mode === 'speaking' || mode === 'idle';
    statusPillSpin.hidden = !isLoad;
    statusPillEq.hidden = !isEq;
    pill.hidden = false;
  }

  function syncStatusPillFromState(cur) {
    if (!settings.enabled || !S.active || isAdShowing()) {
      if (statusPillEl && !statusPillEl.hidden) statusPillEl.hidden = true;
      lastPillKey = '';
      return;
    }
    const total = S.cues.length;
    const translated = S.translatedCount;
    const curCue = cur >= 0 ? S.cues[cur] : null;
    const waitingCur = curCue && !curCue.vi && !curCue.skip;

    if (S.errTrans && !translated) {
      updateStatusPill('⚠ ' + S.errTrans.slice(0, 34), 'error');
      return;
    }
    if (S.isSeeking) {
      updateStatusPill('Đang đồng bộ vị trí…', 'loading');
      return;
    }
    if ((S.translating || S.fastTranslating) && (translated === 0 || waitingCur)) {
      updateStatusPill(`Đang dịch phụ đề… (${translated}/${total})`, 'loading');
      return;
    }
    if (S.speaking) {
      updateStatusPill('Đang thuyết minh', 'speaking');
      return;
    }
    if (S.translating || S.fastTranslating) {
      updateStatusPill(`Đang dịch… (${translated}/${total})`, 'loading');
      return;
    }
    updateStatusPill('Đang thuyết minh', 'idle');
  }

  let overlayEl = null;
  let overlayVi = null;
  let overlayEn = null;
  let overlayBiBtn = null;

  function applyOverlayStyle() {
    if (!overlayEl) return;
    const pos = settings.subPos && typeof settings.subPos.x === 'number' ? settings.subPos : { x: 50, y: 12 };
    const size = clamp(Number(settings.subSize) || 26, 14, 44);
    overlayEl.style.left = clamp(pos.x, 12, 88) + '%';
    overlayEl.style.bottom = clamp(pos.y, 4, 82) + '%';
    if (overlayVi) overlayVi.style.fontSize = size + 'px';
    if (overlayEn) {
      overlayEn.style.fontSize = Math.max(12, Math.round(size * 0.7)) + 'px';
      overlayEn.style.display = settings.subBilingual ? 'block' : 'none';
    }
    if (overlayBiBtn) overlayBiBtn.textContent = settings.subBilingual ? 'VN+EN' : 'VN';
  }

  function ensureOverlay() {
    const player = getPlayer();
    if (!player) return null;
    injectPlayerStyles();
    if (overlayEl && overlayEl.isConnected && player.contains(overlayEl)) return overlayEl;

    overlayEl = document.createElement('div');
    overlayEl.id = 'rexapf-sub-overlay';
    overlayEl.hidden = true;

    const bar = document.createElement('div');
    bar.id = 'rexapf-sub-bar';
    const mkBtn = (txt, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = txt;
      b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    bar.appendChild(mkBtn('A-', 'Giảm cỡ chữ', () => {
      settings.subSize = clamp((Number(settings.subSize) || 26) - 2, 14, 44);
      applyOverlayStyle();
      saveQuickSetting({ subSize: settings.subSize });
    }));
    bar.appendChild(mkBtn('A+', 'Tăng cỡ chữ', () => {
      settings.subSize = clamp((Number(settings.subSize) || 26) + 2, 14, 44);
      applyOverlayStyle();
      saveQuickSetting({ subSize: settings.subSize });
    }));
    overlayBiBtn = mkBtn(settings.subBilingual ? 'VN+EN' : 'VN', 'Bật/tắt dòng tiếng Anh gốc', () => {
      settings.subBilingual = !settings.subBilingual;
      applyOverlayStyle();
      saveQuickSetting({ subBilingual: settings.subBilingual });
    });
    bar.appendChild(overlayBiBtn);
    bar.appendChild(mkBtn('✕', 'Ẩn phụ đề nổi', () => {
      settings.showOverlay = false;
      overlayEl.hidden = true;
      syncPlayerControls();
      saveQuickSetting({ showOverlay: false });
    }));

    overlayVi = document.createElement('div');
    overlayVi.id = 'rexapf-sub-vi';
    overlayEn = document.createElement('div');
    overlayEn.id = 'rexapf-sub-en';

    overlayEl.appendChild(bar);
    overlayEl.appendChild(overlayVi);
    overlayEl.appendChild(overlayEn);

    // Kéo thả vị trí phụ đề bằng chuột/cảm ứng
    let drag = null;
    overlayEl.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#rexapf-sub-bar')) return;
      e.stopPropagation();
      const rect = player.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const curPos = settings.subPos || { x: 50, y: 12 };
      drag = { sx: e.clientX, sy: e.clientY, x: curPos.x, y: curPos.y, w: rect.width, h: rect.height };
      overlayEl.classList.add('dragging');
      try { overlayEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    overlayEl.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dxPct = ((e.clientX - drag.sx) / drag.w) * 100;
      const dyPct = ((drag.sy - e.clientY) / drag.h) * 100;
      settings.subPos = {
        x: Math.round(clamp(drag.x + dxPct, 12, 88) * 10) / 10,
        y: Math.round(clamp(drag.y + dyPct, 4, 82) * 10) / 10
      };
      applyOverlayStyle();
    });
    const endDrag = () => {
      if (!drag) return;
      drag = null;
      overlayEl.classList.remove('dragging');
      saveQuickSetting({ subPos: settings.subPos });
    };
    overlayEl.addEventListener('pointerup', endDrag);
    overlayEl.addEventListener('pointercancel', endDrag);

    player.appendChild(overlayEl);
    applyOverlayStyle();
    return overlayEl;
  }

  let lastOverlayKey = '';
  function renderOverlay(cue) {
    if (!settings.enabled || !settings.showOverlay || !cue || !cue.vi) {
      if (overlayEl && !overlayEl.hidden) overlayEl.hidden = true;
      lastOverlayKey = '';
      return;
    }
    const showEn = !!(settings.subBilingual && S.needTranslate && cue.text);
    const key = cue.vi + '\u0001' + (showEn ? cue.text : '');
    if (key === lastOverlayKey && overlayEl && overlayEl.isConnected && !overlayEl.hidden) return;
    const el = ensureOverlay();
    if (!el) return;
    lastOverlayKey = key;
    overlayVi.textContent = cue.vi;
    overlayEn.textContent = showEn ? cue.text : '';
    overlayEn.style.display = showEn ? 'block' : 'none';
    el.hidden = false;
  }

  /* ---- Nút điều khiển nhanh ngay cạnh nút CC trên thanh player YouTube ---- */
  let ctrlWrap = null;
  let btnToggle = null;
  let btnVoice = null;
  let btnSub = null;
  let btnMuteOrig = null;

  function syncPlayerControls() {
    if (!ctrlWrap) return;
    if (btnToggle) {
      btnToggle.className = 'rex-pbtn ' + (settings.enabled ? 'on' : 'off');
      btnToggle.title = settings.enabled ? 'ViệtVoice AI: Đang bật thuyết minh (bấm để tắt)' : 'ViệtVoice AI: Đang tắt thuyết minh (bấm để bật)';
    }
    if (btnVoice) {
      const isGoogle = settings.voice === 'google_tts';
      btnVoice.textContent = isGoogle ? '🌐 GG' : '🖥 VN';
      btnVoice.className = 'rex-pbtn ' + (settings.enabled ? 'on' : 'off');
      btnVoice.title = isGoogle
        ? 'Đang dùng Google TTS (bấm để chuyển sang VieNeu Local)'
        : 'Đang dùng VieNeu Local (bấm để chuyển sang Google TTS)';
    }
    if (btnSub) {
      btnSub.className = 'rex-pbtn ' + (settings.showOverlay ? 'on' : 'off');
      btnSub.title = settings.showOverlay ? 'Ẩn phụ đề song ngữ nổi' : 'Hiện phụ đề song ngữ nổi';
    }
    if (btnMuteOrig) {
      btnMuteOrig.textContent = settings.origMuted ? '🔇' : '🔊';
      btnMuteOrig.className = 'rex-pbtn ' + (settings.origMuted ? 'on' : '');
      btnMuteOrig.title = settings.origMuted ? 'Bật lại tiếng gốc video' : 'Tắt hẳn tiếng gốc video (chỉ nghe thuyết minh)';
    }
  }

  function ensurePlayerControls() {
    if (location.pathname !== '/watch') return;
    const right = document.querySelector('.ytp-right-controls');
    if (!right) return;
    injectPlayerStyles();
    if (ctrlWrap && ctrlWrap.isConnected && right.contains(ctrlWrap)) {
      syncPlayerControls();
      return;
    }

    ctrlWrap = document.createElement('div');
    ctrlWrap.id = 'rexapf-player-ctrls';

    const makeCtrl = (label, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rex-pbtn';
      b.textContent = label;
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };

    btnToggle = makeCtrl('🎙', () => {
      const next = !settings.enabled;
      applySettings({ enabled: next });
      saveQuickSetting({ enabled: next });
      syncPlayerControls();
      toast(next ? 'Đã bật thuyết minh' : 'Đã tắt thuyết minh', { ms: 2000 });
    });

    btnVoice = makeCtrl('🖥 VN', () => {
      const next = settings.voice === 'google_tts' ? 'vieneu_local' : 'google_tts';
      applySettings({ voice: next });
      saveQuickSetting({ voice: next });
      syncPlayerControls();
      toast('Giọng đọc: ' + (next === 'google_tts' ? 'Google Translate TTS' : 'VieNeu Local (GPU)'), { ms: 2200 });
    });

    btnSub = makeCtrl('VN', () => {
      const next = !settings.showOverlay;
      applySettings({ showOverlay: next });
      saveQuickSetting({ showOverlay: next });
      syncPlayerControls();
    });

    btnMuteOrig = makeCtrl('🔊', () => {
      const next = !settings.origMuted;
      applySettings({ origMuted: next });
      saveQuickSetting({ origMuted: next });
      syncPlayerControls();
      toast(next ? 'Đã tắt tiếng gốc video' : 'Đã bật lại tiếng gốc video', { ms: 2000 });
    });

    ctrlWrap.appendChild(btnToggle);
    ctrlWrap.appendChild(btnVoice);
    ctrlWrap.appendChild(btnSub);
    ctrlWrap.appendChild(btnMuteOrig);

    const ccBtn = right.querySelector('.ytp-subtitles-button');
    if (ccBtn && ccBtn.parentNode) ccBtn.parentNode.insertBefore(ctrlWrap, ccBtn);
    else right.prepend(ctrlWrap);
    syncPlayerControls();
  }

  /* ================================================================ */
  /* Sự kiện trang & cài đặt                                           */
  /* ================================================================ */
  document.addEventListener('yt-navigate-start', () => stopAll());
  document.addEventListener('yt-navigate-finish', () => startVideo());
  window.addEventListener('pagehide', () => { stopSpeaking(); });

  function applySettings(patch) {
    if (!patch || typeof patch !== 'object') return;
    const prev = { ...settings };
    for (const k of Object.keys(patch)) {
      if (k in DEFAULTS) {
        settings[k] = patch[k] !== undefined ? patch[k] : DEFAULTS[k];
      }
    }
    settings.voice = normalizeVoice(settings.voice);
    if (settings.enabled !== prev.enabled) {
      if (settings.enabled) startVideo(); else stopAll();
    }
    if (
      settings.voice !== prev.voice ||
      settings.vieneuLocalUrl !== prev.vieneuLocalUrl ||
      settings.vieneuLocalVoice !== prev.vieneuLocalVoice
    ) {
      stopSpeaking(true);
      clearTts();
      S.vieneuLocalBlockedUntil = 0;
      S.vieneuLocalFails = 0;
      S.errTts = null;
      L('Đã áp dụng giọng đọc mới ngay lập tức:', settings.voice);
    }
    if (settings.origMuted !== prev.origMuted || settings.duckPercent !== prev.duckPercent) {
      applyOrigMute();
    }
    if (
      settings.showOverlay !== prev.showOverlay ||
      settings.subBilingual !== prev.subBilingual ||
      settings.subSize !== prev.subSize ||
      settings.subPos !== prev.subPos
    ) {
      applyOverlayStyle();
      if (!settings.showOverlay) renderOverlay(null);
    }
    syncPlayerControls();
    if (
      settings.apiKey !== prev.apiKey ||
      settings.baseUrl !== prev.baseUrl ||
      settings.model !== prev.model
    ) {
      S.halted = false;
      S.failStreak = 0;
      S.retryAt = 0;
      S.cues.forEach((c) => { if (!c.vi) { c.fail = 0; c.skip = false; } });
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const patch = {};
      for (const k of Object.keys(changes)) {
        if (k in DEFAULTS) patch[k] = changes[k].newValue;
      }
      applySettings(patch);
    });

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return;
      if (msg.type === 'GET_STATUS') {
        const total = S.cues.length;
        sendResponse({
          active: S.active,
          videoId: S.videoId,
          total,
          translated: S.translatedCount,
          spoken: S.lastSpoken >= 0 ? S.lastSpoken + 1 : 0,
          speaking: S.speaking,
          halted: S.halted,
          errTrans: S.errTrans || null,
          errTts: S.errTts || null,
          awaiting: !!S.awaiting,
          domain: (S.glossary && S.glossary.domain) || '',
          termCount: (S.glossary && S.glossary.terms && S.glossary.terms.length) || 0
        });
      } else if (msg.type === 'SETTINGS_UPDATED') {
        applySettings(msg.settings);
        sendResponse({ ok: true });
      } else if (msg.type === 'RELOAD_SUBS' || msg.type === 'CACHE_CLEARED') {
        if (settings.enabled && getVideoId()) startVideo();
        sendResponse({ ok: true });
      }
    });
  } catch (e) {
    log('Không đăng ký được listener:', e);
  }

  (async () => {
    try {
      const loaded = await chrome.storage.local.get(DEFAULTS);
      settings = { ...DEFAULTS, ...loaded, voice: normalizeVoice(loaded.voice) };
    } catch (e) {
      log('Không đọc được cài đặt', e);
    }
    startVideo();
  })();
})();
