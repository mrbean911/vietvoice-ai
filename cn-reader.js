/**
 * cn-reader.js - Dịch bài viết, Hỏi & Đáp, bộ Prompt & đọc thuyết minh VieNeu Local
 * trên Zhihu (zhihu.com) và Xiaohongshu (xiaohongshu.com).
 * Hoàn toàn độc lập với YouTube và X.
 */
(() => {
  'use strict';
  if (window.__vietvoiceCnReaderLoaded) return;
  window.__vietvoiceCnReaderLoaded = true;

  const HOST = location.hostname.toLowerCase();
  const IS_ZHIHU = /(^|\.)zhihu\.com$/.test(HOST);
  const IS_XHS = /(^|\.)(xiaohongshu|rednote)\.com$/.test(HOST);
  if (!IS_ZHIHU && !IS_XHS) return;

  const PLATFORM_NAME = IS_ZHIHU ? 'Zhihu' : 'RedNote / XHS';
  const HAS_ZH_RE = /[\u4e00-\u9fff]/;
  const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
  const looksVietnamese = (s) => {
    const m = String(s || '').match(VI_DIACRITICS_RE);
    return !!(m && m.length >= 2);
  };

  const DEFAULTS = {
    enabled: true,
    voice: 'vieneu_local',
    speechRate: 1.0,
    dubVolume: 100
  };
  let settings = { ...DEFAULTS };
  const textCache = new Map();
  let activeAudio = null;
  let activeSpeakState = null;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function sendBg(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, message: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, message: 'Không có phản hồi' });
        });
      } catch (e) {
        resolve({ ok: false, message: String((e && e.message) || e) });
      }
    });
  }

  function injectStyles() {
    if (document.getElementById('vv-cn-style')) return;
    const st = document.createElement('style');
    st.id = 'vv-cn-style';
    st.textContent = `
      .vv-cn-bar {
        display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px;
        margin: 8px 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .vv-cn-btn {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(229,57,53,.35);
        background: rgba(229,57,53,.08); color: #e53935; font-size: 12px; font-weight: 600;
        cursor: pointer; transition: background .15s, border-color .15s; line-height: 1.3;
      }
      .vv-cn-btn:hover:not(:disabled) { background: rgba(229,57,53,.16); border-color: #e53935; }
      .vv-cn-btn:disabled { opacity: .6; cursor: wait; }
      .vv-cn-btn.active { background: #e53935; color: #fff; border-color: #e53935; }
      .vv-cn-btn.sm { padding: 2px 8px; font-size: 11.5px; }
      .vv-cn-status { font-size: 11.5px; color: #6b7280; }
      .vv-cn-status.err { color: #d32f2f; font-weight: 600; }
      .vv-cn-box {
        margin: 6px 0 10px; padding: 9px 12px; border-radius: 9px;
        border-left: 3px solid #e53935; background: rgba(229,57,53,.055);
        color: inherit; font-size: 14.5px; line-height: 1.6;
        white-space: pre-wrap; word-break: break-word;
      }
      .vv-cn-box.sm { font-size: 13px; padding: 6px 10px; margin: 4px 0 6px; }
      .vv-cn-box[hidden] { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---- TTS đọc nối nhiều đoạn bằng VieNeu Local / Google TTS ---- */
  function b64ToBlobUrl(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
  }

  async function synthChunk(text) {
    if (settings.voice !== 'google_tts') {
      const r = await sendBg({ type: 'VIENEU_LOCAL_TTS', text });
      if (r && r.ok && r.dataUrl) return { url: r.dataUrl, isDataUrl: true };
    }
    const g = await sendBg({ type: 'GOOGLE_TTS', text });
    if (g && g.ok && g.base64) return { url: b64ToBlobUrl(g.base64, g.mime), isDataUrl: false };
    throw new Error((g && g.message) || 'Không tạo được giọng đọc');
  }

  function splitSpeakChunks(fullText) {
    const clean = String(fullText || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const raw = clean.split(/(?<=[.!?…。！？\n])\s+/);
    const out = [];
    let cur = '';
    for (const part of raw) {
      if (!part) continue;
      if (cur && cur.length + part.length > 260) {
        out.push(cur.trim());
        cur = part;
      } else {
        cur = cur ? cur + ' ' + part : part;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stopReading() {
    if (activeSpeakState) activeSpeakState.stopped = true;
    if (activeAudio) {
      try { activeAudio.pause(); } catch (e) { /* ignore */ }
      activeAudio = null;
    }
    if (activeSpeakState && activeSpeakState.btn) {
      activeSpeakState.btn.classList.remove('active');
      activeSpeakState.btn.textContent = '🔊 Đọc';
    }
    activeSpeakState = null;
  }

  async function readTextsSequential(texts, btn, statusEl) {
    if (activeSpeakState && activeSpeakState.btn === btn) {
      stopReading();
      return;
    }
    stopReading();
    const chunks = splitSpeakChunks(texts.join('\n'));
    if (!chunks.length) return;

    const st = { stopped: false, btn };
    activeSpeakState = st;
    btn.classList.add('active');
    btn.textContent = '⏹ Dừng';

    try {
      for (let i = 0; i < chunks.length; i++) {
        if (st.stopped) break;
        if (statusEl) {
          statusEl.textContent = `Đang đọc đoạn ${i + 1}/${chunks.length}…`;
          statusEl.className = 'vv-cn-status';
        }
        const info = await synthChunk(chunks[i]);
        if (st.stopped) {
          if (!info.isDataUrl) URL.revokeObjectURL(info.url);
          break;
        }
        const a = new Audio(info.url);
        a.volume = clamp(Number(settings.dubVolume) / 100, 0, 1);
        a.playbackRate = clamp(Number(settings.speechRate) || 1.0, 0.8, 1.5);
        activeAudio = a;
        await new Promise((resolve) => {
          a.onended = a.onerror = () => resolve();
          a.play().catch(() => resolve());
        });
        if (!info.isDataUrl) { try { URL.revokeObjectURL(info.url); } catch (e) { /* ignore */ } }
      }
    } catch (e) {
      if (statusEl) {
        statusEl.textContent = '⚠ ' + ((e && e.message) || e);
        statusEl.className = 'vv-cn-status err';
      }
    } finally {
      if (activeSpeakState === st) {
        stopReading();
        if (statusEl && !statusEl.classList.contains('err')) statusEl.textContent = '';
      }
    }
  }

  /* ---- Dịch 1 đoạn văn bản tiếng Trung (giữ nguyên prompt tiếng Anh & code) ---- */
  async function translateCnText(rawText, mode = 'cn_article') {
    const key = mode + '::' + rawText;
    if (textCache.has(key)) return textCache.get(key);
    const r = await sendBg({ type: 'TRANSLATE_TEXT', text: rawText, mode });
    if (!r || !r.ok || !r.text) throw new Error((r && r.message) || 'Dịch thất bại');
    textCache.set(key, r.text);
    return r.text;
  }

  /* ---- Nút dịch nhanh cho khối đơn (tiêu đề / bình luận) ---- */
  const boundResetters = new Set();

  function attachSimpleTranslator(el, { small = false, mode = 'cn_article', allowAnyForeign = false } = {}) {
    if (!el || el.dataset.vvCnBound) return;
    const raw = (el.innerText || '').trim();
    if (raw.length < 3) return;
    if (allowAnyForeign ? looksVietnamese(raw) : !HAS_ZH_RE.test(raw)) return;
    el.dataset.vvCnBound = '1';

    const bar = document.createElement('div');
    bar.className = 'vv-cn-bar';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vv-cn-btn' + (small ? ' sm' : '');
    btn.textContent = '✦ Dịch';

    const box = document.createElement('div');
    box.className = 'vv-cn-box' + (small ? ' sm' : '');
    box.hidden = true;

    let translatedSrc = '';

    const checkReset = () => {
      if (!el.isConnected) {
        boundResetters.delete(checkReset);
        return;
      }
      const cur = (el.innerText || '').trim();
      if (translatedSrc && cur !== translatedSrc) {
        translatedSrc = '';
        box.textContent = '';
        box.hidden = true;
        delete box.dataset.err;
        btn.classList.remove('active');
        btn.textContent = '✦ Dịch';
      }
    };
    boundResetters.add(checkReset);

    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cur = (el.innerText || '').trim();
      if (!box.hidden && !box.dataset.err && cur === translatedSrc) {
        box.hidden = true;
        btn.classList.remove('active');
        btn.textContent = '✦ Dịch';
        return;
      }
      btn.disabled = true;
      btn.textContent = '⏳ Đang dịch…';
      try {
        const vi = await translateCnText(cur, mode);
        translatedSrc = cur;
        delete box.dataset.err;
        box.textContent = vi;
        box.hidden = false;
        btn.classList.add('active');
        btn.textContent = '✦ Ẩn dịch';
      } catch (err) {
        box.dataset.err = '1';
        box.textContent = '⚠ ' + ((err && err.message) || err);
        box.hidden = false;
        btn.textContent = '✦ Thử lại';
      } finally {
        btn.disabled = false;
      }
    });

    bar.appendChild(btn);
    el.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', box);
  }

  /* ================================================================ */
  /* 1) ZHIHU: Dịch từng đoạn (giữ nguyên ảnh & code) + Đọc VieNeu    */
  /* ================================================================ */
  function collectZhihuBlocks(container) {
    const nodes = Array.from(container.querySelectorAll('p, li, h1, h2, h3, h4, blockquote'));
    const out = [];
    for (const n of nodes) {
      if (n.closest('pre, code, .highlight, .vv-cn-bar, .vv-cn-box')) continue;
      // Bỏ qua node cha nếu chứa <p> con bên trong (ví dụ blockquote bọc nhiều <p>)
      if (n.tagName !== 'P' && n.querySelector('p')) continue;
      const txt = (n.innerText || '').trim();
      if (txt.length >= 4 && HAS_ZH_RE.test(txt)) out.push(n);
    }
    return out;
  }

  function decorateZhihuArticle(container) {
    if (!container || container.dataset.vvCnBound) return;
    const raw = (container.innerText || '').trim();
    if (raw.length < 25 || !HAS_ZH_RE.test(raw)) return;
    container.dataset.vvCnBound = '1';

    const bar = document.createElement('div');
    bar.className = 'vv-cn-bar';

    const btnTrans = document.createElement('button');
    btnTrans.type = 'button';
    btnTrans.className = 'vv-cn-btn';
    btnTrans.textContent = '✦ Dịch bài (Zhihu)';

    const btnSpeak = document.createElement('button');
    btnSpeak.type = 'button';
    btnSpeak.className = 'vv-cn-btn';
    btnSpeak.textContent = '🔊 Đọc';

    const status = document.createElement('span');
    status.className = 'vv-cn-status';

    let translatedBoxes = [];
    let isShowing = false;

    async function ensureArticleTranslated() {
      const blocks = collectZhihuBlocks(container);
      if (!blocks.length) {
        // Fallback nếu bài không chia thẻ <p>
        const vi = await translateCnText(raw.slice(0, 3000), 'cn_article');
        let box = container.querySelector(':scope > .vv-cn-box');
        if (!box) {
          box = document.createElement('div');
          box.className = 'vv-cn-box';
          bar.insertAdjacentElement('afterend', box);
        }
        box.textContent = vi;
        box.hidden = false;
        translatedBoxes = [box];
        return [vi];
      }

      const viList = [];
      for (let i = 0; i < blocks.length; i++) {
        const node = blocks[i];
        let box = node.nextElementSibling && node.nextElementSibling.classList.contains('vv-cn-box')
          ? node.nextElementSibling
          : null;
        if (box && box.textContent.trim()) {
          box.hidden = false;
          viList.push(box.textContent.trim());
          continue;
        }
        status.textContent = `Đang dịch đoạn ${i + 1}/${blocks.length}…`;
        status.className = 'vv-cn-status';
        const vi = await translateCnText((node.innerText || '').trim(), 'cn_article');
        if (!box) {
          box = document.createElement('div');
          box.className = 'vv-cn-box';
          node.insertAdjacentElement('afterend', box);
        }
        box.textContent = vi;
        box.hidden = false;
        translatedBoxes.push(box);
        viList.push(vi);
      }
      status.textContent = `✓ Đã dịch ${viList.length} đoạn`;
      return viList;
    }

    btnTrans.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isShowing && translatedBoxes.length) {
        translatedBoxes.forEach((b) => { b.hidden = true; });
        isShowing = false;
        btnTrans.classList.remove('active');
        btnTrans.textContent = '✦ Hiện bản dịch';
        return;
      }
      btnTrans.disabled = true;
      btnTrans.textContent = '⏳ Đang dịch…';
      try {
        await ensureArticleTranslated();
        isShowing = true;
        btnTrans.classList.add('active');
        btnTrans.textContent = '✦ Ẩn bản dịch';
      } catch (err) {
        status.textContent = '⚠ ' + ((err && err.message) || err);
        status.className = 'vv-cn-status err';
        btnTrans.textContent = '✦ Thử lại';
      } finally {
        btnTrans.disabled = false;
      }
    });

    btnSpeak.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeSpeakState && activeSpeakState.btn === btnSpeak) {
        stopReading();
        return;
      }
      btnSpeak.disabled = true;
      try {
        const viList = await ensureArticleTranslated();
        isShowing = true;
        btnTrans.classList.add('active');
        btnTrans.textContent = '✦ Ẩn bản dịch';
        btnSpeak.disabled = false;
        await readTextsSequential(viList, btnSpeak, status);
      } catch (err) {
        status.textContent = '⚠ ' + ((err && err.message) || err);
        status.className = 'vv-cn-status err';
        btnSpeak.disabled = false;
      }
    });

    bar.appendChild(btnTrans);
    bar.appendChild(btnSpeak);
    bar.appendChild(status);
    container.insertAdjacentElement('afterbegin', bar);
  }

  /* ================================================================ */
  /* 2) XIAOHONGSHU: Dịch bài + Prompt (giữ nguyên prompt EN) + Đọc   */
  /* ================================================================ */
  function decorateXhsNote(noteEl) {
    if (!noteEl || noteEl.dataset.vvCnBound) return;
    const getNoteText = () => {
      const t = noteEl.querySelector('#detail-title, .title');
      const d = noteEl.querySelector('#detail-desc, .desc, .note-text');
      return [t && t.innerText, d && d.innerText].filter(Boolean).join('\n\n').trim();
    };
    const titleEl = noteEl.querySelector('#detail-title, .title');
    const descEl = noteEl.querySelector('#detail-desc, .desc, .note-text');
    const combined = getNoteText();
    if (combined.length < 3 || looksVietnamese(combined)) return;
    noteEl.dataset.vvCnBound = '1';

    const bar = document.createElement('div');
    bar.className = 'vv-cn-bar';

    const btnTrans = document.createElement('button');
    btnTrans.type = 'button';
    btnTrans.className = 'vv-cn-btn';
    btnTrans.textContent = '✦ Dịch bài (XHS)';

    const btnSpeak = document.createElement('button');
    btnSpeak.type = 'button';
    btnSpeak.className = 'vv-cn-btn';
    btnSpeak.textContent = '🔊 Đọc';

    const status = document.createElement('span');
    status.className = 'vv-cn-status';

    const box = document.createElement('div');
    box.className = 'vv-cn-box';
    box.hidden = true;

    let translatedSrc = '';
    let translatedHref = '';

    const resetIfChanged = () => {
      if (!noteEl.isConnected) {
        boundResetters.delete(resetIfChanged);
        return;
      }
      const curText = getNoteText();
      if ((translatedSrc && curText !== translatedSrc) || (translatedHref && location.href !== translatedHref)) {
        translatedSrc = '';
        translatedHref = '';
        box.textContent = '';
        box.hidden = true;
        delete box.dataset.err;
        status.textContent = '';
        btnTrans.classList.remove('active');
        btnTrans.textContent = '✦ Dịch bài (XHS)';
        if (activeSpeakState && activeSpeakState.btn === btnSpeak) stopReading();
      }
    };
    boundResetters.add(resetIfChanged);

    async function ensureXhsTranslated() {
      const textNow = getNoteText();
      if (!textNow) throw new Error('Không tìm thấy nội dung bài viết');
      const vi = await translateCnText(textNow, 'cn_xhs');
      translatedSrc = textNow;
      translatedHref = location.href;
      box.textContent = vi;
      box.hidden = false;
      return vi;
    }

    btnTrans.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const curText = getNoteText();
      if (!box.hidden && !box.dataset.err && curText === translatedSrc && location.href === translatedHref) {
        box.hidden = true;
        btnTrans.classList.remove('active');
        btnTrans.textContent = '✦ Dịch bài (XHS)';
        return;
      }
      btnTrans.disabled = true;
      btnTrans.textContent = '⏳ Đang dịch…';
      try {
        await ensureXhsTranslated();
        delete box.dataset.err;
        btnTrans.classList.add('active');
        btnTrans.textContent = '✦ Ẩn dịch';
        status.textContent = '';
      } catch (err) {
        box.dataset.err = '1';
        status.textContent = '⚠ ' + ((err && err.message) || err);
        status.className = 'vv-cn-status err';
        btnTrans.textContent = '✦ Thử lại';
      } finally {
        btnTrans.disabled = false;
      }
    });

    btnSpeak.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeSpeakState && activeSpeakState.btn === btnSpeak) {
        stopReading();
        return;
      }
      btnSpeak.disabled = true;
      try {
        const vi = await ensureXhsTranslated();
        btnTrans.classList.add('active');
        btnTrans.textContent = '✦ Ẩn dịch';
        btnSpeak.disabled = false;
        await readTextsSequential([vi], btnSpeak, status);
      } catch (err) {
        status.textContent = '⚠ ' + ((err && err.message) || err);
        status.className = 'vv-cn-status err';
        btnSpeak.disabled = false;
      }
    });

    bar.appendChild(btnTrans);
    bar.appendChild(btnSpeak);
    bar.appendChild(status);
    const anchor = descEl || titleEl || noteEl;
    anchor.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', box);
  }

  function scanPage() {
    injectStyles();
    for (const fn of boundResetters) {
      try { fn(); } catch (e) { /* ignore */ }
    }
    if (IS_ZHIHU) {
      document.querySelectorAll('.QuestionHeader-title, .Post-Title').forEach((el) =>
        attachSimpleTranslator(el, { small: true, mode: 'cn_article' })
      );
      document.querySelectorAll('.RichContent-inner, .Post-RichTextContainer').forEach(decorateZhihuArticle);
    }
    if (IS_XHS) {
      const notes = document.querySelectorAll('.note-content, .note-scroller .content');
      if (notes.length) {
        notes.forEach(decorateXhsNote);
      } else {
        const fallbackDesc = document.querySelector('#detail-desc, #detail-title');
        if (fallbackDesc && fallbackDesc.parentElement) decorateXhsNote(fallbackDesc.parentElement);
      }
      document.querySelectorAll('.comment-item .content, .comment-inner .content, [class*="comment"] .content').forEach((el) =>
        attachSimpleTranslator(el, { small: true, mode: 'cn_xhs', allowAnyForeign: true })
      );
    }
  }

  chrome.storage.local.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) {
      if (k in DEFAULTS) settings[k] = changes[k].newValue;
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'GET_STATUS') {
      sendResponse({
        active: false,
        platform: IS_ZHIHU ? 'zhihu' : 'xiaohongshu',
        platformName: PLATFORM_NAME,
        speaking: !!activeSpeakState
      });
    } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      Object.assign(settings, msg.settings);
      sendResponse({ ok: true });
    }
  });

  let scanScheduled = false;
  const scheduleScan = () => {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      scanPage();
    }, 300);
  };
  const obs = new MutationObserver(scheduleScan);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  setInterval(scanPage, 1500);
  scanPage();
})();
