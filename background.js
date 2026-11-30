/**
 * background.js - Service Worker (MV3)
 * Trung gian gọi API dịch (RexAPF), Edge TTS (WebSocket) và lấy danh sách track phụ đề
 * để tránh lỗi CORS trên trang YouTube. Mọi dữ liệu chỉ lưu cục bộ.
 */
importScripts('db.js');

const DEFAULTS = {
  enabled: true,
  baseUrl: 'https://rexapf.com/v1',
  apiKey: '',
  model: 'deepseek-v4.1-flash',
  voice: 'vieneu_local',
  duckPercent: 15,
  vieneuLocalUrl: 'http://127.0.0.1:18765',
  vieneuLocalVoice: '',
  cachePolicy: 'session' // 'session' | 'off' | '1d' | '7d'
};

const BATCH_SYSTEM_PROMPT = [
  'Bạn là biên dịch viên thuyết minh video chuyên nghiệp, dịch sang tiếng Việt văn nói tự nhiên để đọc liền mạch bằng giọng AI (VieNeu TTS).',
  'Quy tắc quan trọng nhất để câu đọc MƯỢT, KHÔNG BỊ NGẮT QUÃNG hay LẶP TỪ:',
  '- Đọc hiểu trọn vẹn cả đoạn (nhiều câu liên tiếp) trước khi dịch. Phụ đề tự động YouTube thường bị cắt lửng giữa chừng 1 câu thành 2 phần liên tiếp.',
  '- NỐI MẠCH LIỀN LẠC giữa câu i và câu i+1: tuyệt đối KHÔNG lặp lại từ ở điểm nối (ví dụ: nếu câu i kết thúc bằng "tôi đang đi" thì câu i+1 phải nối tiếp thẳng "ra chợ mua đồ", KHÔNG viết lại "đi chợ...").',
  '- Khi 1 câu gốc bị tách lửng giữa mệnh đề, hãy chia vế hợp lý sao cho cả hai vế đều đọc tự nhiên; dùng dấu phẩy đúng nhịp thở, tránh đặt dấu chấm cứng khi ý vẫn đang nối sang câu sau.',
  '- Dịch tự nhiên, giàu nhịp điệu như người Việt kể chuyện/thuyết minh thật; lược bỏ từ đệm thừa để đọc kịp thời lượng "d" (tối đa khoảng 4.5–5.5 âm tiết/giây × d).',
  '- Giữ đúng ý chính, không bịa thêm. Giữ nguyên tên riêng, thương hiệu, thuật ngữ tiếng Anh quen thuộc; viết số/đơn vị sao cho dễ đọc thành tiếng.',
  '- Đầu vào là JSON array các object {"i": số thứ tự, "t": "câu gốc", "d": số giây khả dụng}.',
  '- Đầu ra CHỈ là một JSON array hợp lệ gồm các object {"i": số thứ tự, "t": "bản dịch tiếng Việt"},',
  '  đúng số lượng, đúng thứ tự và đúng giá trị "i" như đầu vào. Không markdown, không giải thích, không văn bản thừa.'
].join('\n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e) => String((e && e.message) || e);
/** Lọc bỏ ký tự ẩn/Unicode ngoài ASCII (0x21–0x7E) để tránh lỗi non ISO-8859-1 trong HTTP headers */
const cleanAsciiKey = (v) => String(v || '').replace(/[^\x21-\x7E]/g, '').trim();

async function getSettings() {
  try {
    return await chrome.storage.local.get(DEFAULTS);
  } catch (e) {
    return { ...DEFAULTS };
  }
}

/* ------------------------------------------------------------------ */
/* Message router                                                      */
/* ------------------------------------------------------------------ */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, code: 'EXCEPTION', message: errMsg(e) }));
  return true; // phản hồi bất đồng bộ
});

async function handleMessage(msg, sender) {
  if (!msg || typeof msg.type !== 'string') return { ok: false, code: 'BAD_MSG' };
  switch (msg.type) {
    case 'GET_PAGE_TRACKS':
      return getPageTracks(sender);
    case 'GET_INNERTUBE_TRACKS':
      return getInnertubeTracks(msg.videoId);
    case 'TRANSLATE_BATCH':
      return translateBatch(msg);
    case 'TRANSLATE_TEXT':
      return translateText(msg.text, msg.mode);
    case 'GOOGLE_TTS':
      return googleTts(msg.text);
    case 'VIENEU_LOCAL_TTS':
      return vieneuLocalTts(msg.text, msg.voice, msg.url);
    case 'VIENEU_LOCAL_TRANSCRIBE':
      return vieneuLocalTranscribe(msg.url, msg.language, msg.referer);
    case 'VIENEU_LOCAL_VOICES':
      return vieneuLocalVoices(msg.url);
    case 'VIENEU_LOCAL_CONTROL':
      return vieneuLocalControl(msg.action, msg.url);
    case 'TEST_API':
      return testApi();
    case 'FETCH_MODELS':
      return fetchModels(msg.baseUrl, msg.apiKey);
    case 'DB_GET': {
      try {
        const s = await getSettings();
        const policy = s.cachePolicy || 'session';
        if (policy === 'off') {
          RexDB.clear().catch(() => {});
          return { ok: true, record: null };
        }
        const rec = await RexDB.get(msg.videoId);
        // Nếu bật chế độ chỉ giữ video đang xem -> dọn ngay toàn bộ kịch bản video cũ khác
        enforceCachePolicy(policy, msg.videoId);
        return { ok: true, record: rec };
      } catch (e) {
        return { ok: false, code: 'DB', message: errMsg(e) };
      }
    }
    case 'DB_APPLY_POLICY': {
      const policy = msg.policy || 'session';
      await enforceCachePolicy(policy, msg.keepVideoId || null);
      return { ok: true, stats: await RexDB.stats() };
    }
    default:
      return { ok: false, code: 'UNKNOWN_TYPE' };
  }
}

async function enforceCachePolicy(policy, keepVideoId = null) {
  try {
    if (policy === 'off') {
      await RexDB.clear();
    } else if (policy === 'session') {
      await RexDB.keepOnly(keepVideoId);
    } else if (policy === '1d') {
      await RexDB.prune({ maxVideos: 20, ttlMs: 24 * 3600e3 });
    } else if (policy === '7d') {
      await RexDB.prune({ maxVideos: 50, ttlMs: 7 * 24 * 3600e3 });
    }
  } catch (e) { /* ignore */ }
}

if (chrome.runtime && chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(async () => {
    const s = await getSettings();
    const p = s.cachePolicy || 'session';
    if (p === 'session' || p === 'off') await RexDB.clear().catch(() => {});
    else await enforceCachePolicy(p, null);
  });
}

/* ------------------------------------------------------------------ */
/* 1. Lấy captionTracks từ trình phát YouTube (MAIN world)             */
/* ------------------------------------------------------------------ */

// Hàm này được serialize và chạy trong trang YouTube (MAIN world) -> phải tự chứa.
function pageGetTracks() {
  try {
    const player = document.getElementById('movie_player');
    let pr = null;
    if (player && typeof player.getPlayerResponse === 'function') {
      pr = player.getPlayerResponse();
    }
    if (!pr || !pr.videoDetails) pr = window.ytInitialPlayerResponse || null;
    const list =
      (pr &&
        pr.captions &&
        pr.captions.playerCaptionsTracklistRenderer &&
        pr.captions.playerCaptionsTracklistRenderer.captionTracks) ||
      [];
    return {
      videoId: (pr && pr.videoDetails && pr.videoDetails.videoId) || null,
      tracks: list.map((t) => ({
        baseUrl: t.baseUrl,
        languageCode: t.languageCode,
        kind: t.kind || '',
        name:
          (t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) ||
          ''
      }))
    };
  } catch (e) {
    return { videoId: null, tracks: [], error: String(e) };
  }
}

async function getPageTracks(sender) {
  try {
    const tabId = sender && sender.tab && sender.tab.id;
    if (tabId == null) return { ok: false, code: 'NO_TAB', message: 'Không xác định được tab.' };
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: pageGetTracks
    });
    const data = results && results[0] && results[0].result;
    return { ok: true, data: data || { videoId: null, tracks: [] } };
  } catch (e) {
    return { ok: false, code: 'SCRIPTING', message: errMsg(e) };
  }
}

/**
 * Dự phòng: YouTube hiện yêu cầu "pot" cho timedtext của client web nên đôi khi
 * baseUrl của trang trả về rỗng. Client ANDROID của InnerTube trả về baseUrl dùng được.
 */
async function getInnertubeTracks(videoId) {
  try {
    if (!videoId) return { ok: false, code: 'NO_VIDEO' };
    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
            androidSdkVersion: 30,
            hl: 'en',
            gl: 'US'
          }
        },
        videoId
      })
    });
    if (!res.ok) return { ok: false, code: 'HTTP', message: 'InnerTube HTTP ' + res.status };
    const data = await res.json();
    const list =
      (data &&
        data.captions &&
        data.captions.playerCaptionsTracklistRenderer &&
        data.captions.playerCaptionsTracklistRenderer.captionTracks) ||
      [];
    return {
      ok: true,
      tracks: list.map((t) => ({
        baseUrl: t.baseUrl,
        languageCode: t.languageCode,
        kind: t.kind || '',
        name: (t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) || ''
      }))
    };
  } catch (e) {
    return { ok: false, code: 'NETWORK', message: errMsg(e) };
  }
}

/* ------------------------------------------------------------------ */
/* 2. Dịch theo lô qua RexAPF (OpenAI Chat Completions)                */
/* ------------------------------------------------------------------ */
const TAG = '[RexAPF]';

/** Chuẩn hóa endpoint: .../v1 -> .../v1/chat/completions ; chưa có phiên bản -> thử cả /v1/... và /... */
function buildChatUrls(baseUrl) {
  const u = String(baseUrl || DEFAULTS.baseUrl).trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(u)) return [u];
  if (/\/v\d+(beta)?$/i.test(u)) return [u + '/chat/completions'];
  return [u + '/v1/chat/completions', u + '/chat/completions'];
}

function extractBalancedArray(s, from) {
  let depth = 0, inStr = false, esc = false;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return s.slice(from, i + 1);
  }
  return null;
}

/** Tìm mảng JSON hợp lệ trong văn bản LLM (bỏ markdown, lời dẫn) */
function findJsonArray(text) {
  let s = String(text || '').trim();
  // Ưu tiên nội dung trong khối ```json ... ```
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(s);
  const candidates = [];
  if (fence) candidates.push(fence[1].trim());
  candidates.push(s);
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (Array.isArray(v)) return v;
      if (v && typeof v === 'object') {
        const arr = Object.values(v).find((x) => Array.isArray(x));
        if (arr) return arr;
      }
    } catch (e) { /* thử tiếp */ }
    // thử từng dấu '[' để bỏ qua lời dẫn như "Đây là kết quả: [..]"
    let from = c.indexOf('[');
    let guard = 0;
    while (from >= 0 && guard++ < 10) {
      const chunk = extractBalancedArray(c, from);
      if (chunk) {
        try {
          const v = JSON.parse(chunk);
          if (Array.isArray(v) && v.length) return v;
        } catch (e) { /* tiếp */ }
      }
      from = c.indexOf('[', from + 1);
    }
  }
  return null;
}

function mapFromArray(arr, items) {
  const valid = new Set(items.map((x) => x.i));
  const out = {};
  arr.forEach((el, pos) => {
    let idx, text;
    if (typeof el === 'string') {
      idx = items[pos] && items[pos].i;
      text = el;
    } else if (el && typeof el === 'object') {
      idx = Number.isInteger(el.i) ? el.i : (items[pos] && items[pos].i);
      text = el.t != null ? el.t : el.vi != null ? el.vi : el.text != null ? el.text : el.translation;
    }
    if (idx !== undefined && valid.has(idx) && typeof text === 'string' && text.trim()) {
      out[idx] = text.trim();
    }
  });
  return out;
}

/** Fallback cuối: tách theo dòng khi mô hình không trả JSON */
function parseByLines(content, items) {
  const lines = String(content || '')
    .replace(/```[a-z]*/gi, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[\[\]{},]+$/.test(l));
  const out = {};
  const valid = new Set(items.map((x) => x.i));
  const numbered = [];
  const plain = [];
  for (const raw of lines) {
    let l = raw.replace(/^[-*•]\s+/, '');
    const m = /^(\d+)\s*[.):\]\-–:]\s*(.+)$/.exec(l);
    if (m) numbered.push({ n: Number(m[1]), t: m[2] });
    plain.push(l);
  }
  const clean = (t) =>
    t.replace(/^["'“”]+|["'“”,]+$/g, '').replace(/^\s*"?t"?\s*:\s*"?/i, '').replace(/"\s*}?$/, '').trim();

  // 1) có số thứ tự trùng chỉ số câu (i)
  const byIdx = numbered.filter((x) => valid.has(x.n));
  if (byIdx.length >= Math.ceil(items.length / 2)) {
    byIdx.forEach((x) => { const t = clean(x.t); if (t) out[x.n] = t; });
    if (Object.keys(out).length) return out;
  }
  // 2) có số thứ tự 1..N -> theo vị trí
  if (numbered.length >= Math.ceil(items.length / 2)) {
    numbered.forEach((x) => {
      const it = items[x.n - 1];
      const t = clean(x.t);
      if (it && t) out[it.i] = t;
    });
    if (Object.keys(out).length) return out;
  }
  // 3) mỗi dòng một câu theo thứ tự
  plain.slice(0, items.length).forEach((l, pos) => {
    const t = clean(l);
    if (t && items[pos]) out[items[pos].i] = t;
  });
  return out;
}

/**
 * Làm sạch chuỗi trả về từ LLM và trích xuất từng object {"i": N, "t": "..."} độc lập.
 * Kể cả khi câu cuối bị cắt cụt giữa chừng, toàn bộ các câu hoàn chỉnh trước đó vẫn lấy đủ 100%.
 */
function cleanModelContent(raw) {
  let s = String(raw || '').trim();
  // Bỏ mở/đóng markdown code block (kể cả khi bị cắt cụt không có ``` đóng)
  s = s.replace(/^```(?:json|JSON)?\s*/i, '').replace(/\s*```$/i, '').trim();
  // Thay ký tự xuống dòng/tab thô bên trong chuỗi thành khoảng trắng để tránh hỏng JSON
  s = s.replace(/[\r\n\t]+/g, ' ');
  return s;
}

function unescapeJsonString(raw) {
  try {
    return JSON.parse('"' + raw + '"');
  } catch (e) {
    return raw
      .replace(/\\"/g, '"')
      .replace(/\\n/g, ' ')
      .replace(/\\r/g, '')
      .replace(/\\t/g, ' ')
      .replace(/\\\\/g, '\\');
  }
}

function extractObjectsByRegex(content, items) {
  const valid = new Set(items.map((x) => x.i));
  const out = {};
  // Khớp từng object hoàn chỉnh {"i": 12, "t": "..."} (không cần toàn mảng phải đóng ngoặc)
  const reObj = /\{\s*"i"\s*:\s*(\d+)\s*,\s*"t"\s*:\s*"((?:\\.|[^"\\])*)"\s*\}/g;
  let m;
  while ((m = reObj.exec(content))) {
    const idx = Number(m[1]);
    const text = unescapeJsonString(m[2]).trim();
    if (valid.has(idx) && text) out[idx] = text;
  }
  if (Object.keys(out).length) return out;

  // Trường hợp AI đảo thứ tự key {"t": "...", "i": 12}
  const reRev = /\{\s*"t"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"i"\s*:\s*(\d+)\s*\}/g;
  while ((m = reRev.exec(content))) {
    const idx = Number(m[2]);
    const text = unescapeJsonString(m[1]).trim();
    if (valid.has(idx) && text) out[idx] = text;
  }
  return out;
}

function parseTranslations(content, items) {
  const cleaned = cleanModelContent(content);

  // 1) Ưu tiên trích từng object {"i": ..., "t": "..."} bằng Regex (chống cắt cụt tuyệt đối)
  const objMap = extractObjectsByRegex(cleaned, items);
  if (Object.keys(objMap).length) return { map: objMap, how: 'obj-regex' };

  // 2) Thử parse toàn mảng JSON (nếu mô hình dùng định dạng mảng string hoặc key khác)
  const arr = findJsonArray(cleaned);
  if (arr) {
    const m = mapFromArray(arr, items);
    if (Object.keys(m).length) return { map: m, how: 'json' };
  }

  // 3) Regex lấy các cặp "t":"..." (JSON hỏng nhẹ)
  const re = /"t"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  const ts = [];
  let mm;
  while ((mm = re.exec(cleaned))) {
    const t = unescapeJsonString(mm[1]).trim();
    if (t) ts.push(t);
  }
  if (ts.length) {
    const m = mapFromArray(ts, items);
    if (Object.keys(m).length) return { map: m, how: 't-regex' };
  }

  // 4) Fallback cuối: tách theo từng dòng
  const m2 = parseByLines(content, items);
  if (Object.keys(m2).length) return { map: m2, how: 'lines' };
  return { map: {}, how: 'none' };
}

function extractContent(data) {
  const ch = data && data.choices && data.choices[0];
  if (!ch) return '';
  let c = ch.message && ch.message.content;
  if (Array.isArray(c)) c = c.map((p) => (typeof p === 'string' ? p : p && (p.text || ''))).join('');
  if (!c && ch.text) c = ch.text;
  if (!c && ch.message && ch.message.reasoning_content) c = ch.message.reasoning_content;
  return typeof c === 'string' ? c : '';
}

function apiErrorText(status, txt, data) {
  const m = (data && data.error && (data.error.message || data.error)) || (data && data.message) || txt || '';
  return String(typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 300);
}

function buildSystemPrompt(videoMeta, glossary) {
  const parts = [BATCH_SYSTEM_PROMPT];
  if (videoMeta && (videoMeta.title || videoMeta.description)) {
    const title = String(videoMeta.title || '').trim().slice(0, 180);
    const desc = String(videoMeta.description || '').replace(/\s+/g, ' ').trim().slice(0, 280);
    parts.push('\nBối cảnh video (hãy dịch thuật ngữ và văn phong đúng chủ đề này):');
    if (title) parts.push('- Tiêu đề: ' + title);
    if (desc) parts.push('- Mô tả ngắn: ' + desc);
  }
  if (glossary) {
    if (glossary.domain) {
      parts.push('- Lĩnh vực nhận diện: ' + glossary.domain + (glossary.hint ? ' (' + glossary.hint + ')' : ''));
    }
    if (Array.isArray(glossary.terms) && glossary.terms.length) {
      parts.push(
        '- Thuật ngữ/tên riêng xuất hiện nhiều trong video (giữ nguyên tên tiếng Anh chuẩn hoặc dịch nhất quán xuyên suốt): ' +
        glossary.terms.slice(0, 25).join(', ')
      );
    }
  }
  return parts.join('\n');
}

/**
 * Gọi API 1 lần cho 1 lô. Trả về { ok, map, how, url } hoặc { ok:false, code, status, message }.
 * code: NO_KEY | AUTH | MODEL | ENDPOINT | RATE | SERVER | HTTP | PARSE | TIMEOUT | NETWORK
 */
async function callApi(s, items, context = {}) {
  if (!s.apiKey || !String(s.apiKey).trim()) {
    return { ok: false, code: 'NO_KEY', message: 'Chưa nhập API Key RexAPF.' };
  }
  const urls = buildChatUrls(s.baseUrl);
  const body = {
    model: (s.model || DEFAULTS.model).trim(),
    temperature: 0.3,
    messages: [
      { role: 'system', content: buildSystemPrompt(context.videoMeta, context.glossary) },
      { role: 'user', content: JSON.stringify(items.map((x) => (x.d ? { i: x.i, t: x.t, d: x.d } : { i: x.i, t: x.t }))) }
    ]
  };
  let lastErr = { ok: false, code: 'UNKNOWN', message: 'Lỗi không xác định.' };

  for (let u = 0; u < urls.length; u++) {
    const url = urls[u];
    let tryNextUrl = false;
    for (let attempt = 0; attempt < 3 && !tryNextUrl; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      console.log(TAG, `BG dịch: POST ${url} | model=${body.model} | ${items.length} câu | lần ${attempt + 1}`);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cleanAsciiKey(s.apiKey) },
          body: JSON.stringify(body),
          signal: ctrl.signal
        });
        const txt = await res.text().catch(() => '');
        clearTimeout(timer);
        console.log(TAG, `BG dịch: HTTP ${res.status} ${res.statusText} | ${txt.length} ký tự | ${txt.slice(0, 600)}`);
        let data = null;
        try { data = JSON.parse(txt); } catch (e) { /* không phải JSON */ }

        if (!res.ok) {
          const detail = apiErrorText(res.status, txt, data);
          if (res.status === 401 || res.status === 403) {
            return { ok: false, code: 'AUTH', status: res.status, message: `Lỗi API ${res.status}: Sai Key (${detail})` };
          }
          if (/temperature/i.test(detail) && body.temperature !== undefined) {
            console.warn(TAG, 'Model không hỗ trợ temperature -> bỏ tham số và thử lại');
            delete body.temperature;
            attempt--;
            continue;
          }
          if (/model/i.test(detail) && (res.status === 400 || res.status === 404)) {
            return { ok: false, code: 'MODEL', status: res.status, message: `Lỗi Model "${body.model}" (HTTP ${res.status}): ${detail}` };
          }
          if (res.status === 404 || res.status === 405) {
            lastErr = { ok: false, code: 'ENDPOINT', status: res.status, message: `Lỗi API ${res.status}: sai Base URL/endpoint (${url})` };
            tryNextUrl = true;
            continue;
          }
          if (res.status === 429 || res.status >= 500) {
            lastErr = {
              ok: false, code: res.status === 429 ? 'RATE' : 'SERVER', status: res.status,
              message: `Lỗi API ${res.status}: ${res.status === 429 ? 'vượt giới hạn/hết quota' : 'máy chủ lỗi'} (${detail})`
            };
            await sleep(1500 * (attempt + 1));
            continue;
          }
          return { ok: false, code: 'HTTP', status: res.status, message: `Lỗi API ${res.status}: ${detail}` };
        }

        // HTTP 200 nhưng body có thể báo lỗi
        if (data && data.error) {
          const detail = apiErrorText(res.status, txt, data);
          return { ok: false, code: /model/i.test(detail) ? 'MODEL' : 'HTTP', status: res.status, message: `Lỗi API: ${detail}` };
        }

        let content = '';
        if (data) {
          content = extractContent(data);
        } else {
          // Trường hợp HTTP 200 nhưng response JSON bị cắt cụt ở cuối -> thử cứu trực tiếp từ raw text
          const cm = /"content"\s*:\s*"((?:\\.|[^"\\])*)/.exec(txt);
          if (cm) {
            content = unescapeJsonString(cm[1]);
            console.warn(TAG, 'BG dịch: response bị cắt cụt, đã cứu content bằng Regex');
          } else {
            lastErr = { ok: false, code: 'ENDPOINT', status: res.status, message: `Phản hồi không phải JSON (sai Base URL?): ${txt.slice(0, 120)}` };
            tryNextUrl = true;
            continue;
          }
        }
        console.log(TAG, 'BG dịch: nội dung mô hình trả về =', content.slice(0, 800));
        const { map, how } = parseTranslations(content, items);
        const n = Object.keys(map).length;
        console.log(TAG, `BG dịch: parse bằng "${how}" -> ${n}/${items.length} câu`);
        if (!n) {
          lastErr = { ok: false, code: 'PARSE', status: res.status, message: 'Không đọc được kết quả dịch: ' + (content.slice(0, 100) || '(rỗng)') };
          continue;
        }
        return { ok: true, map, how, url };
      } catch (e) {
        clearTimeout(timer);
        const aborted = e && e.name === 'AbortError';
        console.warn(TAG, 'BG dịch: lỗi mạng/timeout:', errMsg(e));
        lastErr = {
          ok: false, code: aborted ? 'TIMEOUT' : 'NETWORK',
          message: aborted ? 'API phản hồi quá lâu (60s).' : 'Lỗi kết nối API: ' + errMsg(e)
        };
        await sleep(1000);
      }
    }
  }
  return lastErr;
}

async function translateBatch(msg) {
  const { videoId, trackKey, cueCount, videoMeta, glossary } = msg;
  const items = Array.isArray(msg.items) ? msg.items : [];
  if (!items.length) return { ok: true, translations: {} };
  const s = await getSettings();
  const r = await callApi(s, items, { videoMeta, glossary });
  if (!r.ok) {
    console.error(TAG, `BG dịch THẤT BẠI [${r.code}] ${r.message}`);
    return r;
  }
  const policy = s.cachePolicy || 'session';
  if (policy !== 'off') {
    try {
      await RexDB.mergeTranslations(videoId, { trackKey, cueCount }, r.map);
      enforceCachePolicy(policy, videoId);
    } catch (e) {
      console.warn(TAG, 'Lưu IndexedDB lỗi:', e);
    }
  }
  return { ok: true, translations: r.map };
}

/** Dịch nhanh 1 bài đăng / đoạn văn (dùng cho X, Zhihu, Xiaohongshu) */
async function translateText(rawText, mode = 'social') {
  const text = String(rawText || '').trim().slice(0, 3500);
  if (!text) return { ok: false, code: 'EMPTY', message: 'Nội dung trống.' };
  const s = await getSettings();
  if (!s.apiKey || !String(s.apiKey).trim()) {
    return { ok: false, code: 'NO_KEY', message: 'Chưa nhập API Key AI trong Cài đặt.' };
  }
  const sysPrompt =
    mode === 'cn_xhs'
      ? 'Bạn là dịch giả chuyên mảng AI & sáng tạo nội dung (Xiaohongshu). Hãy dịch bài viết tiếng Trung sang tiếng Việt tự nhiên, súc tích. QUAN TRỌNG: giữ nguyên các đoạn Prompt tiếng Anh (nếu có), tên công cụ AI, mã code, #hashtag và cấu trúc xuống dòng. CHỈ trả về bản dịch tiếng Việt.'
      : mode === 'cn_article'
      ? 'Bạn là biên dịch viên công nghệ/AI chuyên sâu (Zhihu). Hãy dịch đoạn văn tiếng Trung sang tiếng Việt chính xác, tự nhiên, giữ nguyên thuật ngữ kỹ thuật tiếng Anh quen thuộc, tên thư viện, tham số, mã lệnh và định dạng xuống dòng. CHỈ trả về bản dịch tiếng Việt.'
      : 'Bạn là dịch giả mạng xã hội chuyên nghiệp. Hãy dịch bài đăng sau sang tiếng Việt tự nhiên, dễ hiểu, giữ nguyên @mention, #hashtag, link và định dạng xuống dòng. CHỈ trả về bản dịch tiếng Việt, không giải thích.';
  const urls = buildChatUrls(s.baseUrl);
  const body = {
    model: (s.model || DEFAULTS.model).trim(),
    temperature: 0.3,
    messages: [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: text }
    ]
  };
  let lastErr = { ok: false, code: 'UNKNOWN', message: 'Lỗi dịch bài đăng.' };
  for (const url of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cleanAsciiKey(s.apiKey) },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const txt = await res.text().catch(() => '');
      clearTimeout(timer);
      let data = null;
      try { data = JSON.parse(txt); } catch (e) { /* ignore */ }
      if (!res.ok) {
        const detail = apiErrorText(res.status, txt, data);
        lastErr = { ok: false, code: 'HTTP', message: `Lỗi API ${res.status}: ${detail.slice(0, 120)}` };
        if (res.status === 404 || res.status === 405) continue;
        return lastErr;
      }
      const out = cleanModelContent(extractContent(data));
      if (out) return { ok: true, text: out };
    } catch (e) {
      clearTimeout(timer);
      lastErr = { ok: false, code: 'NETWORK', message: 'Lỗi kết nối API: ' + errMsg(e) };
    }
  }
  return lastErr;
}

/** Popup: kiểm tra nhanh API */
async function testApi() {
  const s = await getSettings();
  const t0 = Date.now();
  const r = await callApi(s, [{ i: 0, t: 'Hello, how are you today?' }]);
  if (!r.ok) return r;
  return { ok: true, text: r.map[0], url: r.url, ms: Date.now() - t0 };
}

/** Popup: tải danh sách model từ GET ${baseUrl}/models */
function buildModelsUrls(baseUrl) {
  let u = String(baseUrl || DEFAULTS.baseUrl).trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '');
  if (/\/v\d+(beta)?$/i.test(u)) return [u + '/models'];
  return [u + '/v1/models', u + '/models'];
}

async function fetchModels(rawBaseUrl, rawApiKey) {
  const s = await getSettings();
  const baseUrl = String(rawBaseUrl != null ? rawBaseUrl : s.baseUrl).trim();
  const apiKey = String(rawApiKey != null ? rawApiKey : s.apiKey).trim();
  if (!apiKey) return { ok: false, code: 'NO_KEY', message: 'Chưa nhập API Key.' };
  if (!/^https?:\/\/.+/i.test(baseUrl)) {
    return { ok: false, code: 'ENDPOINT', message: 'Base URL không hợp lệ.' };
  }

  const urls = buildModelsUrls(baseUrl);
  let lastErr = { ok: false, code: 'UNKNOWN', message: 'Không tải được danh sách model.' };

  for (const url of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    console.log(TAG, 'BG tải model: GET', url);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + apiKey },
        signal: ctrl.signal
      });
      const txt = await res.text().catch(() => '');
      clearTimeout(timer);
      console.log(TAG, `BG tải model: HTTP ${res.status} (${txt.length} ký tự)`);

      let data = null;
      try { data = JSON.parse(txt); } catch (e) { /* không phải JSON */ }

      if (!res.ok) {
        const detail = apiErrorText(res.status, txt, data);
        if (res.status === 401 || res.status === 403) {
          return { ok: false, code: 'AUTH', message: `Sai API Key (HTTP ${res.status})` };
        }
        if (res.status === 404 || res.status === 405) {
          lastErr = { ok: false, code: 'UNSUPPORTED', message: 'Endpoint /models không được hỗ trợ.' };
          continue;
        }
        lastErr = { ok: false, code: 'HTTP', message: `Lỗi HTTP ${res.status}: ${detail.slice(0, 100)}` };
        return lastErr;
      }

      const rawList = Array.isArray(data && data.data) ? data.data : Array.isArray(data) ? data : null;
      if (!rawList) {
        lastErr = { ok: false, code: 'PARSE', message: 'Phản hồi /models không đúng định dạng OpenAI (sai Base URL?).' };
        continue;
      }

      const ids = Array.from(
        new Set(
          rawList
            .map((m) => (typeof m === 'string' ? m : m && m.id))
            .filter((id) => typeof id === 'string' && id.trim())
            .map((id) => id.trim())
        )
      ).sort((a, b) => a.localeCompare(b));

      if (!ids.length) {
        return { ok: false, code: 'EMPTY', message: 'API trả về danh sách model trống.' };
      }
      return { ok: true, models: ids, url };
    } catch (e) {
      clearTimeout(timer);
      const aborted = e && e.name === 'AbortError';
      lastErr = {
        ok: false,
        code: aborted ? 'TIMEOUT' : 'NETWORK',
        message: aborted ? 'Tải model quá thời gian (15s).' : 'Lỗi kết nối Base URL: ' + errMsg(e)
      };
    }
  }
  return lastErr;
}

/* ------------------------------------------------------------------ */
/* 3. Google Translate TTS (dự phòng tiếng Việt miễn phí)             */
/* ------------------------------------------------------------------ */
function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/* ---- Google Translate TTS (dự phòng tiếng Việt miễn phí) ---- */
function splitTtsChunks(text, maxLen = 180) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const out = [];
  let rest = clean;
  while (rest.length > maxLen) {
    let cut = -1;
    // Ưu tiên cắt tại dấu câu gần maxLen nhất
    for (const p of ['. ', '! ', '? ', '; ', ', ', ' ']) {
      const i = rest.lastIndexOf(p, maxLen);
      if (i >= Math.floor(maxLen * 0.4)) { cut = i + p.length; break; }
    }
    if (cut < 0) cut = maxLen;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

async function googleTts(text) {
  try {
    const parts = splitTtsChunks(text, 180);
    if (!parts.length) return { ok: false, code: 'EMPTY', message: 'Không có văn bản.' };
    const chunks = [];
    for (const part of parts) {
      const url =
        'https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=' +
        encodeURIComponent(part);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      let res;
      try {
        res = await fetch(url, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        return { ok: false, code: 'HTTP', message: 'Google TTS HTTP ' + res.status };
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length < 100) {
        return { ok: false, code: 'EMPTY', message: 'Google TTS trả về âm thanh rỗng.' };
      }
      chunks.push(buf);
    }
    const merged = concatBytes(chunks);
    return { ok: true, base64: bytesToBase64(merged), mime: 'audio/mpeg', provider: 'google' };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    console.warn(TAG, 'Google TTS lỗi:', errMsg(e));
    return {
      ok: false,
      code: aborted ? 'TIMEOUT' : 'NETWORK',
      message: aborted ? 'Google TTS timeout.' : 'Google TTS lỗi mạng: ' + errMsg(e)
    };
  }
}

/* ------------------------------------------------------------------ */
/* 4. VieNeu Local TTS Server (chạy cục bộ trên máy, miễn phí 100%)   */
/* ------------------------------------------------------------------ */
function normalizeLocalUrl(raw) {
  let u = String(raw || DEFAULTS.vieneuLocalUrl).trim().replace(/\/+$/, '');
  if (!u) u = DEFAULTS.vieneuLocalUrl;
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  return u;
}

const NATIVE_HOST_NAME = 'com.vietvoice.vieneu_local';

function extractPortFromUrl(rawUrl) {
  try {
    const u = new URL(normalizeLocalUrl(rawUrl));
    return Number(u.port) || 18765;
  } catch (e) {
    return 18765;
  }
}

async function vieneuLocalControl(action, rawUrl) {
  const s = await getSettings();
  const base = normalizeLocalUrl(rawUrl != null ? rawUrl : s.vieneuLocalUrl);
  const port = extractPortFromUrl(base);

  if (!chrome.runtime.sendNativeMessage) {
    return { ok: false, code: 'NO_API', message: 'Trình duyệt không hỗ trợ Native Messaging.' };
  }

  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(
        NATIVE_HOST_NAME,
        { action: String(action || 'status'), port },
        (res) => {
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              code: 'NATIVE_ERR',
              message: chrome.runtime.lastError.message
            });
            return;
          }
          // Tự động đồng bộ URL cổng mới nếu Native Host tự chọn cổng rảnh khác
          if (res && res.ok && res.url && res.url !== s.vieneuLocalUrl) {
            chrome.storage.local.set({ vieneuLocalUrl: res.url }).catch(() => {});
          }
          resolve(res || { ok: false, code: 'EMPTY', message: 'Không có phản hồi từ Native Host.' });
        }
      );
    } catch (e) {
      resolve({ ok: false, code: 'NATIVE_ERR', message: errMsg(e) });
    }
  });
}

async function vieneuLocalVoices(rawUrl) {
  const s = await getSettings();
  const base = normalizeLocalUrl(rawUrl != null ? rawUrl : s.vieneuLocalUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const [hRes, vRes] = await Promise.all([
      fetch(base + '/health', { signal: ctrl.signal }).catch(() => null),
      fetch(base + '/voices', { signal: ctrl.signal }).catch(() => null)
    ]);
    clearTimeout(timer);
    if (!hRes && !vRes) {
      return {
        ok: false,
        code: 'OFFLINE',
        message: 'Server đang tắt.'
      };
    }
    const health = hRes && hRes.ok ? await hRes.json().catch(() => null) : null;
    // Kiểm tra chữ ký để không nhận nhầm phần mềm khác đang chiếm cùng cổng
    if (!health || (health.app && health.app !== 'vietvoice-vieneu-local') || !('ready' in health && 'voices_count' in health)) {
      return {
        ok: false,
        code: 'PORT_CONFLICT',
        message: 'Cổng hiện tại đang bị phần mềm khác sử dụng. Bấm Bật Server để tự đổi sang cổng trống.'
      };
    }
    const vData = vRes && vRes.ok ? await vRes.json().catch(() => null) : null;
    const voices = Array.isArray(vData && vData.voices) ? vData.voices : [];
    return {
      ok: true,
      url: base,
      ready: !!(health && health.ready),
      loading: !!(health && health.loading),
      error: (health && health.error) || null,
      device: (health && health.device) || '',
      gpu: (health && health.gpu) || '',
      vramGb: (health && health.vram_gb) || 0,
      hwTier: (health && health.hw_tier) || '',
      hwWarning: (health && health.hw_warning) || '',
      whisperModel: (health && health.whisper_model) || '',
      defaultVoice: (vData && vData.default_voice) || (health && health.default_voice) || '',
      voices
    };
  } catch (e) {
    clearTimeout(timer);
    return {
      ok: false,
      code: 'OFFLINE',
      message: 'Không kết nối được server local: ' + errMsg(e)
    };
  }
}

async function vieneuLocalTts(text, voiceOverride, urlOverride) {
  try {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (!text) return { ok: false, code: 'EMPTY', message: 'Không có văn bản.' };
    const s = await getSettings();
    const base = normalizeLocalUrl(urlOverride != null ? urlOverride : s.vieneuLocalUrl);
    const voice = String(voiceOverride != null ? voiceOverride : (s.vieneuLocalVoice || '')).trim();

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    let res;
    try {
      res = await fetch(base + '/v1/audio/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: text, voice: voice || undefined }),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }

    const ctype = res.headers.get('content-type') || '';
    if (!res.ok || /json/i.test(ctype)) {
      const body = await res.text().catch(() => '');
      let detail = body.slice(0, 200);
      try {
        const j = JSON.parse(body);
        if (j && j.error) detail = String(j.error);
      } catch (e) { /* ignore */ }
      return {
        ok: false,
        code: res.status === 503 ? 'LOADING' : 'HTTP',
        status: res.status,
        message: `VieNeu Local (${res.status}): ${detail}`
      };
    }

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 100) return { ok: false, code: 'EMPTY', message: 'VieNeu Local trả về âm thanh rỗng.' };
    const mime = /audio\//i.test(ctype) ? ctype.split(';')[0] : 'audio/wav';
    return {
      ok: true,
      dataUrl: `data:${mime};base64,` + bytesToBase64(buf),
      bytesLen: buf.length,
      provider: 'vieneu_local'
    };
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    console.warn(TAG, 'VieNeu Local TTS lỗi:', errMsg(e));
    return {
      ok: false,
      code: aborted ? 'TIMEOUT' : 'OFFLINE',
      message: aborted
        ? 'VieNeu Local phản hồi quá lâu (25s).'
        : 'Chưa chạy VieNeu Local Server (hãy mở start-vieneu-local.bat).'
    };
  }
}

async function vieneuLocalTranscribe(mediaUrl, language = 'auto', referer = null) {
  try {
    const s = await getSettings();
    const base = normalizeLocalUrl(s.vieneuLocalUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300000);
    let res;
    try {
      res = await fetch(base + '/v1/audio/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: mediaUrl, language, referer: referer || undefined }),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) {
      return {
        ok: false,
        code: 'HTTP',
        message: (data && data.error) || `Whisper lỗi HTTP ${res.status}`
      };
    }
    return data;
  } catch (e) {
    const aborted = e && e.name === 'AbortError';
    return {
      ok: false,
      code: aborted ? 'TIMEOUT' : 'OFFLINE',
      message: aborted
        ? 'Whisper xử lý quá lâu (>5 phút).'
        : 'Chưa bật VieNeu Local Server (hãy bấm ▶ Bật Server trong popup ViệtVoice AI).'
    };
  }
}
