/**
 * cn-reader.js - Dịch bài viết, bộ Prompt, bình luận & đọc VieNeu Local
 * trên Xiaohongshu / RedNote (xiaohongshu.com, rednote.com).
 * Dùng chung helper VietVoiceWhisper (cách ly hoàn toàn khỏi YouTube).
 */
(() => {
  'use strict';
  if (window.__vietvoiceCnReaderLoaded || !window.VietVoiceWhisper) return;
  window.__vietvoiceCnReaderLoaded = true;

  if (!/(^|\.)(xiaohongshu|rednote)\.com$/.test(location.hostname.toLowerCase())) return;

  const W = window.VietVoiceWhisper;
  const HAS_ZH_RE = /[\u4e00-\u9fff]/;
  const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
  const looksVietnamese = (s) => {
    const m = String(s || '').match(VI_DIACRITICS_RE);
    return !!(m && m.length >= 2);
  };

  const DEFAULTS = { enabled: true, voice: 'vieneu_local', speechRate: 1.0, dubVolume: 100 };
  let settings = { ...DEFAULTS };
  const textCache = new Map();
  const boundResetters = new Set();
  let activeAudio = null;
  let activeSpeakState = null;

  function injectStyles() {
    if (document.getElementById('vv-cn-style')) return;
    const st = document.createElement('style');
    st.id = 'vv-cn-style';
    st.textContent = `
      .vv-cn-bar { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 8px 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .vv-cn-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(229,57,53,.35); background: rgba(229,57,53,.08); color: #e53935; font-size: 12px; font-weight: 600; cursor: pointer; transition: background .15s, border-color .15s; line-height: 1.3; }
      .vv-cn-btn:hover:not(:disabled) { background: rgba(229,57,53,.16); border-color: #e53935; }
      .vv-cn-btn:disabled { opacity: .6; cursor: wait; }
      .vv-cn-btn.active { background: #e53935; color: #fff; border-color: #e53935; }
      .vv-cn-btn.sm { padding: 2px 8px; font-size: 11.5px; }
      .vv-cn-status { font-size: 11.5px; color: #6b7280; }
      .vv-cn-status.err { color: #d32f2f; font-weight: 600; }
      .vv-cn-box { margin: 6px 0 10px; padding: 9px 12px; border-radius: 9px; border-left: 3px solid #e53935; background: rgba(229,57,53,.055); color: inherit; font-size: 14.5px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
      .vv-cn-box.sm { font-size: 13px; padding: 6px 10px; margin: 4px 0 6px; }
      .vv-cn-box[hidden] { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function splitSpeakChunks(fullText) {
    const clean = String(fullText || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const out = [];
    let cur = '';
    for (const part of clean.split(/(?<=[.!?…。！？\n])\s+/)) {
      if (!part) continue;
      if (cur && cur.length + part.length > 260) { out.push(cur.trim()); cur = part; }
      else cur = cur ? cur + ' ' + part : part;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stopReading() {
    if (activeSpeakState) activeSpeakState.stopped = true;
    if (activeAudio) { try { activeAudio.pause(); } catch (e) { /* ignore */ } activeAudio = null; }
    if (activeSpeakState && activeSpeakState.btn) {
      activeSpeakState.btn.classList.remove('active');
      activeSpeakState.btn.textContent = '🔊 Đọc';
    }
    activeSpeakState = null;
  }

  async function readTextsSequential(texts, btn, statusEl) {
    if (activeSpeakState && activeSpeakState.btn === btn) { stopReading(); return; }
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
        if (statusEl) { statusEl.textContent = `Đang đọc đoạn ${i + 1}/${chunks.length}…`; statusEl.className = 'vv-cn-status'; }
        const info = await W.synthesizeText(chunks[i], settings);
        if (st.stopped) { if (!info.isDataUrl) URL.revokeObjectURL(info.url); break; }
        const a = new Audio(info.url);
        a.volume = W.clamp(Number(settings.dubVolume) / 100, 0, 1);
        a.playbackRate = W.clamp(Number(settings.speechRate) || 1.0, 0.8, 1.5);
        activeAudio = a;
        await new Promise((resolve) => { a.onended = a.onerror = () => resolve(); a.play().catch(() => resolve()); });
        if (!info.isDataUrl) { try { URL.revokeObjectURL(info.url); } catch (e) { /* ignore */ } }
      }
    } catch (e) {
      if (statusEl) { statusEl.textContent = '⚠ ' + ((e && e.message) || e); statusEl.className = 'vv-cn-status err'; }
    } finally {
      if (activeSpeakState === st) {
        stopReading();
        if (statusEl && !statusEl.classList.contains('err')) statusEl.textContent = '';
      }
    }
  }

  async function translateCnText(rawText) {
    if (textCache.has(rawText)) return textCache.get(rawText);
    const r = await W.sendBg({ type: 'TRANSLATE_TEXT', text: rawText, mode: 'cn_xhs' });
    if (!r || !r.ok || !r.text) throw new Error((r && r.message) || 'Dịch thất bại');
    textCache.set(rawText, r.text);
    return r.text;
  }

  function attachCommentTranslator(el) {
    if (!el || el.dataset.vvCnBound) return;
    const raw = (el.innerText || '').trim();
    if (raw.length < 3 || looksVietnamese(raw)) return;
    el.dataset.vvCnBound = '1';

    const bar = document.createElement('div');
    bar.className = 'vv-cn-bar';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vv-cn-btn sm';
    btn.textContent = '✦ Dịch';
    const box = document.createElement('div');
    box.className = 'vv-cn-box sm';
    box.hidden = true;
    let translatedSrc = '';

    const checkReset = () => {
      if (!el.isConnected) { boundResetters.delete(checkReset); return; }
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
        const vi = await translateCnText(cur);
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

  function decorateXhsNote(noteEl) {
    if (!noteEl || noteEl.dataset.vvCnBound) return;
    const getNoteText = () => {
      const t = noteEl.querySelector('#detail-title, .title');
      const d = noteEl.querySelector('#detail-desc, .desc, .note-text');
      return [t && t.innerText, d && d.innerText].filter(Boolean).join('\n\n').trim();
    };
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
      if (!noteEl.isConnected) { boundResetters.delete(resetIfChanged); return; }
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
      const vi = await translateCnText(textNow);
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
      if (activeSpeakState && activeSpeakState.btn === btnSpeak) { stopReading(); return; }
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
    const anchor = noteEl.querySelector('#detail-desc, .desc, .note-text') || noteEl.querySelector('#detail-title, .title') || noteEl;
    anchor.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', box);
  }

  function scanPage() {
    injectStyles();
    for (const fn of boundResetters) { try { fn(); } catch (e) { /* ignore */ } }
    const notes = document.querySelectorAll('.note-content, .note-scroller .content');
    if (notes.length) {
      notes.forEach(decorateXhsNote);
    } else {
      const fallbackDesc = document.querySelector('#detail-desc, #detail-title');
      if (fallbackDesc && fallbackDesc.parentElement) decorateXhsNote(fallbackDesc.parentElement);
    }
    document.querySelectorAll('.comment-item .content, .comment-inner .content, [class*="comment"] .content').forEach(attachCommentTranslator);
  }

  chrome.storage.local.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) if (k in DEFAULTS) settings[k] = changes[k].newValue;
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'GET_STATUS') {
      sendResponse({ active: false, platform: 'xiaohongshu', platformName: 'RedNote / XHS', speaking: !!activeSpeakState });
    } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      Object.assign(settings, msg.settings);
      sendResponse({ ok: true });
    }
  });

  W.observeSpaDom(scanPage);
})();
