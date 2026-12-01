/**
 * x-content.js - Chạy trên X (x.com / twitter.com).
 * 1) Dịch bài đăng / bình luận / thread bằng AI + Đọc bằng VieNeu Local / Google TTS.
 * 2) Thuyết minh video trên X (chế độ thủ công bấm 🎙) qua lõi VietVoiceWhisper.
 */
(() => {
  'use strict';
  if (window.__vietvoiceXLoaded || !window.VietVoiceWhisper) return;
  window.__vietvoiceXLoaded = true;

  const W = window.VietVoiceWhisper;
  const DEFAULTS = {
    enabled: true,
    voice: 'vieneu_local',
    speechRate: 1.0,
    duckPercent: 15,
    dubVolume: 100,
    showOverlay: true
  };

  let settings = { ...DEFAULTS };
  const tweetVideos = new Map(); // tweetId -> mp4/m3u8 url
  let lastMediaUrl = '';
  const textCache = new Map();
  let postAudio = null;
  let postSpeakBtn = null;

  const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi;
  const looksVietnamese = (s) => {
    const m = String(s || '').trim().match(VI_DIACRITICS_RE);
    return !!(m && m.length >= 2);
  };

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'VIETVOICE_X') return;
    if (d.type === 'TWEET_VIDEOS' && Array.isArray(d.items)) {
      for (const it of d.items) {
        if (it && it.tweetId && it.url) {
          tweetVideos.set(String(it.tweetId), String(it.url));
          if (tweetVideos.size > 300) tweetVideos.delete(tweetVideos.keys().next().value);
        }
      }
    } else if (d.type === 'MEDIA_URL' && d.url) {
      lastMediaUrl = String(d.url);
    }
  });

  function injectStyles() {
    if (document.getElementById('vv-x-style')) return;
    const st = document.createElement('style');
    st.id = 'vv-x-style';
    st.textContent = `
      .vv-x-bar { display: inline-flex; align-items: center; gap: 6px; margin-top: 6px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .vv-x-btn { display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 999px; border: 1px solid rgba(229,57,53,.35); background: rgba(229,57,53,.08); color: #e53935; font-size: 12px; font-weight: 600; cursor: pointer; transition: background .15s, border-color .15s; }
      .vv-x-btn:hover:not(:disabled) { background: rgba(229,57,53,.16); border-color: #e53935; }
      .vv-x-btn:disabled { opacity: .6; cursor: wait; }
      .vv-x-btn.active { background: #e53935; color: #fff; border-color: #e53935; }
      .vv-x-trans { margin-top: 6px; padding: 9px 12px; border-radius: 10px; border-left: 3px solid #e53935; background: rgba(229,57,53,.06); font-size: 14px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
      .vv-x-trans.err { color: #d32f2f; font-size: 12.5px; }
      .vv-x-vdub-btn { position: absolute; top: 10px; right: 10px; z-index: 40; display: inline-flex; align-items: center; gap: 5px; padding: 6px 11px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25); background: rgba(17,24,39,.82); backdrop-filter: blur(6px); color: #fff; font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.35); transition: all .15s; }
      .vv-x-vdub-btn:hover, .vv-x-vdub-btn.active { background: #e53935; border-color: #ff8a80; }
      .vv-x-vdub-btn.loading { background: rgba(229,57,53,.9); cursor: wait; }
      .vv-x-vsub { position: absolute; left: 50%; bottom: 44px; transform: translateX(-50%); z-index: 39; width: max-content; max-width: 92%; padding: 4px 10px; border-radius: 7px; text-align: center; background: rgba(12,12,12,.76); color: #fff; font: 600 14px/1.3 "Segoe UI", Roboto, sans-serif; text-shadow: 0 1px 2px rgba(0,0,0,.9); pointer-events: none; box-shadow: 0 2px 10px rgba(0,0,0,.35); white-space: normal; word-break: break-word; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function stopPostAudio() {
    if (postAudio) {
      try { postAudio.pause(); } catch (e) { /* ignore */ }
      postAudio = null;
    }
    if (postSpeakBtn) {
      postSpeakBtn.classList.remove('active');
      postSpeakBtn.textContent = '🔊 Đọc';
      postSpeakBtn = null;
    }
  }

  /* 1) Dịch & đọc bài đăng / bình luận trên X */
  function decorateTweetText(el) {
    if (el.dataset.vvBound) return;
    el.dataset.vvBound = '1';
    const rawText = (el.innerText || '').trim();
    if (rawText.length < 4 || looksVietnamese(rawText)) return;

    const bar = document.createElement('div');
    bar.className = 'vv-x-bar';
    const btnTrans = document.createElement('button');
    btnTrans.type = 'button';
    btnTrans.className = 'vv-x-btn';
    btnTrans.textContent = '✦ Dịch';
    const btnSpeak = document.createElement('button');
    btnSpeak.type = 'button';
    btnSpeak.className = 'vv-x-btn';
    btnSpeak.textContent = '🔊 Đọc';
    const box = document.createElement('div');
    box.className = 'vv-x-trans';
    box.hidden = true;

    async function ensureTranslated() {
      const cur = (el.innerText || '').trim();
      if (textCache.has(cur)) return textCache.get(cur);
      const r = await W.sendBg({ type: 'TRANSLATE_TEXT', text: cur });
      if (!r || !r.ok || !r.text) throw new Error((r && r.message) || 'Dịch thất bại');
      textCache.set(cur, r.text);
      return r.text;
    }

    btnTrans.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!box.hidden && !box.classList.contains('err')) {
        box.hidden = true;
        btnTrans.classList.remove('active');
        btnTrans.textContent = '✦ Dịch';
        return;
      }
      btnTrans.disabled = true;
      btnTrans.textContent = '⏳ Đang dịch…';
      try {
        box.classList.remove('err');
        box.textContent = await ensureTranslated();
        box.hidden = false;
        btnTrans.classList.add('active');
        btnTrans.textContent = '✦ Ẩn dịch';
      } catch (err) {
        box.classList.add('err');
        box.textContent = '⚠ ' + ((err && err.message) || err);
        box.hidden = false;
        btnTrans.textContent = '✦ Thử lại';
      } finally {
        btnTrans.disabled = false;
      }
    });

    btnSpeak.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (postSpeakBtn === btnSpeak) { stopPostAudio(); return; }
      stopPostAudio();
      btnSpeak.disabled = true;
      btnSpeak.textContent = '⏳ Đang tạo…';
      try {
        const vi = await ensureTranslated();
        if (box.hidden) {
          box.classList.remove('err');
          box.textContent = vi;
          box.hidden = false;
          btnTrans.classList.add('active');
          btnTrans.textContent = '✦ Ẩn dịch';
        }
        const info = await W.synthesizeText(vi, settings);
        const a = new Audio(info.url);
        a.volume = W.clamp(Number(settings.dubVolume) / 100, 0, 1);
        a.playbackRate = W.clamp(Number(settings.speechRate) || 1.0, 0.8, 1.5);
        postAudio = a;
        postSpeakBtn = btnSpeak;
        btnSpeak.classList.add('active');
        btnSpeak.textContent = '⏹ Dừng';
        a.onended = a.onerror = () => {
          if (!info.isDataUrl) { try { URL.revokeObjectURL(info.url); } catch (x) { /* ignore */ } }
          if (postSpeakBtn === btnSpeak) stopPostAudio();
        };
        await a.play();
      } catch (err) {
        box.classList.add('err');
        box.textContent = '⚠ ' + ((err && err.message) || err);
        box.hidden = false;
        stopPostAudio();
      } finally {
        btnSpeak.disabled = false;
      }
    });

    bar.appendChild(btnTrans);
    bar.appendChild(btnSpeak);
    el.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', box);
  }

  /* 2) Thuyết minh video trên X (thủ công bấm 🎙) */
  function findTweetIdForVideo(videoEl) {
    const art = videoEl.closest('article[data-testid="tweet"]');
    if (art) {
      for (const a of art.querySelectorAll('a[href*="/status/"]')) {
        const m = /\/status\/(\d+)/.exec(a.getAttribute('href') || '');
        if (m) return m[1];
      }
    }
    const pageMatch = /\/status\/(\d+)/.exec(location.pathname);
    return pageMatch ? pageMatch[1] : null;
  }

  function resolveVideoUrl(videoEl) {
    const tid = findTweetIdForVideo(videoEl);
    if (tid && tweetVideos.has(tid)) return tweetVideos.get(tid);
    const direct = videoEl.currentSrc || videoEl.src || '';
    if (/^https?:\/\//i.test(direct)) return direct;
    const srcEl = videoEl.querySelector('source[src]');
    if (srcEl && /^https?:\/\//i.test(srcEl.src)) return srcEl.src;
    return lastMediaUrl || null;
  }

  const dubCtrl = W.createVideoDubController({
    getSettings: () => settings,
    defaultLabel: '🎙 Thuyết minh',
    trackKey: 'whisper',
    onBeforeStart: stopPostAudio,
    makeVideoId: (videoEl) => 'x_' + (findTweetIdForVideo(videoEl) || Date.now())
  });

  function decorateVideo(videoEl) {
    if (videoEl.dataset.vvBound) return;
    const wrap = videoEl.closest('[data-testid="videoPlayer"]') || videoEl.parentElement;
    if (!wrap) return;
    videoEl.dataset.vvBound = '1';
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vv-x-vdub-btn';
    btn.textContent = '🎙 Thuyết minh';
    btn.title = 'ViệtVoice AI: Bấm để nhận diện lời nói (Whisper GPU), dịch & thuyết minh tiếng Việt';

    const subEl = document.createElement('div');
    subEl.className = 'vv-x-vsub';
    subEl.hidden = true;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const act = dubCtrl.getActive();
      if (act && act.video === videoEl) {
        dubCtrl.stop();
        return;
      }
      const mediaUrl = resolveVideoUrl(videoEl);
      if (!mediaUrl) {
        btn.textContent = '⚠ Hãy bấm Play video trước';
        setTimeout(() => { btn.textContent = '🎙 Thuyết minh'; }, 2500);
        return;
      }
      dubCtrl.start(videoEl, btn, subEl, mediaUrl);
    });

    wrap.appendChild(btn);
    wrap.appendChild(subEl);
  }

  function scanPage() {
    injectStyles();
    document.querySelectorAll('[data-testid="tweetText"]').forEach(decorateTweetText);
    document.querySelectorAll('video').forEach(decorateVideo);
  }

  chrome.storage.local.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) if (k in DEFAULTS) settings[k] = changes[k].newValue;
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'GET_STATUS') {
      const act = dubCtrl.getActive();
      if (!act) {
        sendResponse({ active: false, platform: 'x' });
      } else {
        sendResponse({
          active: true,
          platform: 'x',
          videoId: 'X Video',
          total: act.cues.length,
          translated: act.translatedCount,
          spoken: act.lastSpoken >= 0 ? act.lastSpoken + 1 : 0,
          speaking: act.speaking,
          domain: 'X · Whisper GPU'
        });
      }
    } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      Object.assign(settings, msg.settings);
      if (settings.enabled === false) dubCtrl.stop();
      sendResponse({ ok: true });
    }
  });

  W.observeSpaDom(scanPage, decorateVideo);
})();
