/**
 * cn-video.js - Thuyết minh video trên Xiaohongshu / RedNote và Bilibili
 * bằng Faster-Whisper (GPU, language="zh") + Dịch AI + VieNeu Local (48kHz).
 */
(() => {
  'use strict';
  if (window.__vietvoiceCnVideoLoaded) return;
  window.__vietvoiceCnVideoLoaded = true;

  const HOST = location.hostname.toLowerCase();
  const IS_DOUYIN = /(^|\.)douyin\.com$/.test(HOST);
  const IS_XHS = /(^|\.)(xiaohongshu|rednote)\.com$/.test(HOST);
  if (!IS_DOUYIN && !IS_XHS) return;

  const PLATFORM_NAME = IS_DOUYIN ? 'Douyin' : 'RedNote / XHS';
  const REFERER = IS_DOUYIN ? 'https://www.douyin.com/' : 'https://www.xiaohongshu.com/';

  const DEFAULTS = {
    enabled: true,
    voice: 'vieneu_local',
    speechRate: 1.0,
    duckPercent: 15,
    dubVolume: 100,
    showOverlay: true
  };
  let settings = { ...DEFAULTS };
  let capturedMediaUrl = '';
  const douyinMap = new Map(); // awemeId -> exact video url
  let lastDouyinUrl = '';
  let lastDouyinHref = '';
  let activeDub = null;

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

  let douyinReqSeq = 0;
  const douyinPending = new Map();

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'VIETVOICE_CN_MEDIA') return;
    if (d.type === 'DOUYIN_MAP' && Array.isArray(d.items)) {
      for (const it of d.items) {
        if (it && it.id && it.url) {
          douyinMap.set(String(it.id), String(it.url));
          if (douyinMap.size > 300) douyinMap.delete(douyinMap.keys().next().value);
        }
      }
    } else if (d.type === 'DOUYIN_ACTIVE_RESULT' && d.reqId != null) {
      const fn = douyinPending.get(d.reqId);
      if (fn) {
        douyinPending.delete(d.reqId);
        fn(d.hit || null);
      }
    } else if (d.type === 'MEDIA_URL' && d.url && /^https?:\/\//i.test(d.url)) {
      capturedMediaUrl = String(d.url);
    }
  });

  function askInjectActiveDouyin(avoidUrl = '') {
    return new Promise((resolve) => {
      const reqId = ++douyinReqSeq;
      const timer = setTimeout(() => {
        douyinPending.delete(reqId);
        resolve(null);
      }, 350);
      douyinPending.set(reqId, (hit) => {
        clearTimeout(timer);
        resolve(hit);
      });
      try {
        window.postMessage({ source: 'VIETVOICE_CN_REQ', type: 'FIND_DOUYIN_ACTIVE', reqId, avoidUrl }, '*');
      } catch (e) {
        clearTimeout(timer);
        douyinPending.delete(reqId);
        resolve(null);
      }
    });
  }

  function injectStyles() {
    if (document.getElementById('vv-cnv-style')) return;
    const st = document.createElement('style');
    st.id = 'vv-cnv-style';
    st.textContent = `
      .vv-cnv-btn {
        position: absolute; top: 12px; right: 12px; z-index: 95;
        display: inline-flex; align-items: center; gap: 5px;
        padding: 6px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25);
        background: rgba(17,24,39,.84); backdrop-filter: blur(6px);
        color: #fff; font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.38); transition: all .15s;
      }
      .vv-cnv-btn:hover { background: #e53935; border-color: #e53935; }
      .vv-cnv-btn.active { background: #e53935; border-color: #ff8a80; }
      .vv-cnv-btn.loading { background: rgba(229,57,53,.92); cursor: wait; }
      .vv-cnv-sub {
        position: absolute; left: 50%; bottom: 48px; transform: translateX(-50%); z-index: 94;
        width: max-content; max-width: 90%; padding: 5px 11px; border-radius: 8px; text-align: center;
        background: rgba(12,12,12,.78); color: #fff; font: 600 15px/1.32 "Segoe UI", Roboto, sans-serif;
        text-shadow: 0 1px 2px rgba(0,0,0,.92); pointer-events: none;
        box-shadow: 0 2px 12px rgba(0,0,0,.4); white-space: normal; word-break: break-word;
      }
      .vv-cnv-sub[hidden] { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function b64ToBlobUrl(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
  }

  async function synthesizeText(text) {
    if (settings.voice !== 'google_tts') {
      const r = await sendBg({ type: 'VIENEU_LOCAL_TTS', text });
      if (r && r.ok && r.dataUrl) return { url: r.dataUrl, isDataUrl: true };
    }
    const g = await sendBg({ type: 'GOOGLE_TTS', text });
    if (g && g.ok && g.base64) return { url: b64ToBlobUrl(g.base64, g.mime), isDataUrl: false };
    throw new Error((g && g.message) || 'Không tạo được giọng đọc');
  }

  function findDouyinIdForVideo(videoEl) {
    // 1) Tìm thuộc tính data-e2e-vid hoặc link /video/<id> ngay trên container của chính video đó
    let node = videoEl;
    for (let i = 0; i < 12 && node && node !== document.body; i++) {
      if (node.getAttribute) {
        const vid = node.getAttribute('data-e2e-vid') || node.getAttribute('data-aweme-id');
        if (vid && /^\d{10,}$/.test(vid)) return vid;
      }
      if (node.querySelector) {
        const a = node.querySelector('a[href*="/video/"]');
        if (a) {
          const m = /\/video\/(\d{10,})/.exec(a.getAttribute('href') || '');
          if (m) return m[1];
        }
      }
      node = node.parentElement;
    }
    // 2) Trang chi tiết /video/<id> hoặc modal_id=<id>
    const m = /\/video\/(\d{10,})/.exec(location.pathname) || /[?&]modal_id=(\d{10,})/.exec(location.search);
    return m ? m[1] : null;
  }

  function resolveMediaUrl(videoEl) {
    // Ưu tiên 1: link trực tiếp trên đúng thẻ <video> đó (chính xác 100%, không bao giờ nhầm video khác)
    const direct = videoEl.currentSrc || videoEl.src || '';
    if (/^https?:\/\//i.test(direct)) return direct;
    const srcEl = videoEl.querySelector('source[src]');
    if (srcEl && /^https?:\/\//i.test(srcEl.src)) return srcEl.src;

    // Ưu tiên 2 (Douyin): tra đúng awemeId của chính slide video này trong douyinMap
    if (IS_DOUYIN) {
      const aid = findDouyinIdForVideo(videoEl);
      if (aid && douyinMap.has(aid)) return douyinMap.get(aid);
      // Không dùng bừa capturedMediaUrl ở trang feed Douyin vì dễ trúng video preload tiếp theo
      if (/\/video\/\d+/.test(location.pathname) && capturedMediaUrl) return capturedMediaUrl;
      return null;
    }

    if (capturedMediaUrl) return capturedMediaUrl;
    return null;
  }

  function stopActiveDub() {
    if (!activeDub) return;
    const d = activeDub;
    activeDub = null;
    clearInterval(d.timer);
    if (d.audio) { try { d.audio.pause(); } catch (e) { /* ignore */ } }
    for (const [, p] of d.tts) {
      p.then((info) => { if (info && !info.isDataUrl) URL.revokeObjectURL(info.url); }).catch(() => {});
    }
    d.tts.clear();
    if (d.video && d.origVol != null) {
      try { d.video.volume = d.origVol; } catch (e) { /* ignore */ }
    }
    if (d.onVol) try { d.video.removeEventListener('volumechange', d.onVol); } catch (e) { /* ignore */ }
    if (d.onPause) try { d.video.removeEventListener('pause', d.onPause); } catch (e) { /* ignore */ }
    if (d.onPlay) try { d.video.removeEventListener('play', d.onPlay); } catch (e) { /* ignore */ }
    if (d.onSeek) try { d.video.removeEventListener('seeked', d.onSeek); } catch (e) { /* ignore */ }
    if (d.subEl) d.subEl.hidden = true;
    if (d.btn) {
      d.btn.classList.remove('active', 'loading');
      d.btn.textContent = IS_DOUYIN ? '🎙 Thuyết minh (Beta)' : '🎙 Thuyết minh';
    }
  }

  async function startDub(videoEl, btn, subEl) {
    if (activeDub && activeDub.video === videoEl) {
      stopActiveDub();
      return;
    }
    stopActiveDub();

    // Nhờ cn-inject.js quét lại đúng video đang phát (né URL của video cũ nếu vừa chuyển sang video mới)
    const avoidUrl = (IS_DOUYIN && lastDouyinHref && lastDouyinHref !== location.href) ? lastDouyinUrl : '';
    let mediaUrl = resolveMediaUrl(videoEl);
    if (avoidUrl && mediaUrl && mediaUrl.split('?')[0] === avoidUrl.split('?')[0]) mediaUrl = null;
    let resolvedDouyinId = IS_DOUYIN ? findDouyinIdForVideo(videoEl) : null;
    if (!mediaUrl && IS_DOUYIN) {
      const hit = await askInjectActiveDouyin(avoidUrl);
      if (hit && hit.url) {
        mediaUrl = hit.url;
        if (hit.id) resolvedDouyinId = hit.id;
      }
    }
    if (!mediaUrl) {
      try { window.postMessage({ source: 'VIETVOICE_CN_REQ', type: 'RESCAN' }, '*'); } catch (e) { /* ignore */ }
      await new Promise((r) => setTimeout(r, 200));
      mediaUrl = resolveMediaUrl(videoEl);
      if (avoidUrl && mediaUrl && mediaUrl.split('?')[0] === avoidUrl.split('?')[0]) mediaUrl = null;
    }
    if (!mediaUrl) {
      btn.textContent = '⚠ Hãy bấm Play video trước';
      setTimeout(() => { btn.textContent = '🎙 Thuyết minh'; }, 2500);
      return;
    }
    if (IS_DOUYIN) {
      lastDouyinUrl = mediaUrl;
      lastDouyinHref = location.href;
    }

    const dub = {
      video: videoEl,
      btn,
      subEl,
      startHref: location.href,
      startSrc: videoEl.currentSrc || videoEl.src || '',
      cues: [],
      tts: new Map(),
      timer: null,
      audio: null,
      speaking: false,
      lastSpoken: -1,
      origVol: videoEl.volume > 0.05 ? videoEl.volume : 1,
      fading: false
    };
    activeDub = dub;

    btn.classList.add('loading');
    btn.textContent = '⏳ Đang nghe (Whisper GPU)…';

    try {
      const tr = await sendBg({
        type: 'VIENEU_LOCAL_TRANSCRIBE',
        url: mediaUrl,
        language: 'zh',
        referer: REFERER
      });
      if (activeDub !== dub) return;
      if (!tr || !tr.ok || !Array.isArray(tr.cues) || !tr.cues.length) {
        throw new Error((tr && tr.message) || 'Không nhận diện được lời nói (kiểm tra VieNeu Local Server)');
      }

      const cues = tr.cues.map((c) => ({ start: c.start, end: c.end, text: c.text, vi: null }));
      dub.cues = cues;

      const translateSlice = async (off, size) => {
        const slice = cues.slice(off, off + size);
        const items = slice.map((c, j) => {
          const idx = off + j;
          const nxt = cues[idx + 1];
          const d = Math.round(((nxt ? nxt.start : c.end + 1) - c.start) * 10) / 10;
          return { i: idx, t: c.text, d };
        });
        const douyinAid = resolvedDouyinId || (IS_DOUYIN ? findDouyinIdForVideo(videoEl) : null);
        const vidKey = IS_DOUYIN
          ? ('douyin_' + (douyinAid || Date.now()))
          : ('xhs_' + location.pathname.replace(/[^a-z0-9]/gi, '').slice(-16));
        const r = await sendBg({
          type: 'TRANSLATE_BATCH',
          videoId: vidKey,
          trackKey: 'whisper_zh',
          cueCount: cues.length,
          items
        });
        if (activeDub !== dub) return;
        if (!r || !r.ok) throw new Error((r && r.message) || 'Lỗi dịch phụ đề AI');
        for (const [k, v] of Object.entries(r.translations || {})) {
          if (cues[Number(k)] && typeof v === 'string') cues[Number(k)].vi = v;
        }
      };

      // Lô mở đầu siêu nhanh 5 câu để vào tiếng ngay lập tức (~1s), các lô sau dịch ngầm song song
      btn.textContent = `⏳ Đang dịch nhanh… (0/${cues.length})`;
      await translateSlice(0, 5);
      if (activeDub !== dub) return;

      // Dịch ngầm các lô còn lại trong lúc đang phát
      if (cues.length > 5) {
        (async () => {
          for (let off = 5; off < cues.length; off += 20) {
            if (activeDub !== dub) return;
            try { await translateSlice(off, 20); } catch (e) { /* tiếp tục lô sau */ }
          }
        })();
      }

      btn.classList.remove('loading');
      btn.classList.add('active');
      btn.textContent = '⏹ Dừng thuyết minh';

      const duckTarget = () => clamp(Number(settings.duckPercent) / 100, 0, 1);
      const lockVol = () => {
        if (activeDub !== dub || dub.fading) return;
        const t = duckTarget();
        if (Math.abs(videoEl.volume - t) > 0.015) {
          dub.fading = true;
          videoEl.volume = t;
          dub.fading = false;
        }
      };

      dub.onVol = lockVol;
      dub.onPause = () => { if (dub.audio && !dub.audio.paused) dub.audio.pause(); };
      dub.onPlay = () => { if (dub.audio && dub.audio.paused && !dub.audio.ended) dub.audio.play().catch(() => {}); };
      dub.onSeek = () => {
        if (dub.audio) { try { dub.audio.pause(); } catch (e) { /* ignore */ } dub.audio = null; }
        dub.speaking = false;
        dub.lastSpoken = -1;
      };
      videoEl.addEventListener('volumechange', dub.onVol);
      videoEl.addEventListener('pause', dub.onPause);
      videoEl.addEventListener('play', dub.onPlay);
      videoEl.addEventListener('seeked', dub.onSeek);

      lockVol();
      if (videoEl.paused) { try { videoEl.play().catch(() => {}); } catch (e) { /* ignore */ } }

      const getTts = (idx) => {
        if (dub.tts.has(idx)) return dub.tts.get(idx);
        const c = dub.cues[idx];
        if (!c || !c.vi) return Promise.reject(new Error('empty'));
        const p = synthesizeText(c.vi);
        dub.tts.set(idx, p);
        p.catch(() => { if (dub.tts.get(idx) === p) dub.tts.delete(idx); });
        return p;
      };

      const speakIdx = async (idx) => {
        const c = dub.cues[idx];
        if (!c || !c.vi || activeDub !== dub) return;
        dub.speaking = true;
        dub.lastSpoken = idx;
        try {
          const info = await getTts(idx);
          if (activeDub !== dub) return;
          const a = new Audio(info.url);
          a.preservesPitch = true;
          a.volume = clamp(Number(settings.dubVolume) / 100, 0, 1);
          const baseRate = clamp(Number(settings.speechRate) || 1.0, 0.8, 1.5);
          const nxt = dub.cues[idx + 1];
          const avail = Math.max(0.8, (nxt ? nxt.start : c.end + 1) - videoEl.currentTime);
          a.onloadedmetadata = () => {
            if (isFinite(a.duration) && a.duration > 0) {
              a.playbackRate = clamp(Math.max(baseRate, a.duration / avail), 0.8, 1.5);
            }
          };
          dub.audio = a;
          await new Promise((resolve) => {
            a.onended = a.onerror = () => resolve();
            a.play().catch(() => resolve());
          });
        } catch (e) { /* ignore */ }
        if (activeDub !== dub) return;
        dub.speaking = false;
        dub.audio = null;
        for (const [i, p] of dub.tts) {
          if (i <= idx) {
            dub.tts.delete(i);
            p.then((info) => { if (info && !info.isDataUrl) URL.revokeObjectURL(info.url); }).catch(() => {});
          }
        }
      };

      dub.timer = setInterval(() => {
        const curSrc = videoEl.currentSrc || videoEl.src || '';
        if (
          activeDub !== dub ||
          !videoEl.isConnected ||
          location.href !== dub.startHref ||
          (dub.startSrc && curSrc && curSrc !== dub.startSrc) ||
          (IS_DOUYIN && (!isVisibleVideo(videoEl) || videoEl.muted))
        ) {
          stopActiveDub();
          return;
        }
        lockVol();
        const t = videoEl.currentTime;
        let cur = -1;
        for (let i = 0; i < dub.cues.length; i++) {
          if (t >= dub.cues[i].start && t <= dub.cues[i].end + 0.25) { cur = i; break; }
        }
        if (settings.showOverlay && cur >= 0 && dub.cues[cur].vi) {
          const vw = videoEl.clientWidth || 520;
          subEl.textContent = dub.cues[cur].vi;
          subEl.style.fontSize = Math.round(clamp(vw * 0.028, 13, 26)) + 'px';
          subEl.hidden = false;
        } else {
          subEl.hidden = true;
        }
        const base = cur >= 0 ? cur : dub.cues.findIndex((c) => c.start >= t);
        if (base >= 0) {
          for (let i = base; i < Math.min(dub.cues.length, base + 3); i++) {
            if (i > dub.lastSpoken && dub.cues[i].vi && !dub.tts.has(i)) getTts(i).catch(() => {});
          }
        }
        if (!videoEl.paused && !videoEl.ended && cur >= 0 && cur > dub.lastSpoken && !dub.speaking) {
          speakIdx(cur);
        }
      }, 150);
    } catch (err) {
      if (activeDub === dub) {
        stopActiveDub();
        btn.textContent = '⚠ ' + String((err && err.message) || err).slice(0, 42);
        setTimeout(() => { btn.textContent = '🎙 Thuyết minh'; }, 4000);
      }
    }
  }

  function decorateVideo(videoEl) {
    if (videoEl.dataset.vvCnvBound) return;
    // Bỏ qua video preview quá nhỏ (thumbnail feed)
    if (videoEl.clientWidth > 0 && videoEl.clientWidth < 180) return;
    const wrap =
      (IS_DOUYIN && videoEl.closest('xg-video-container, .xgplayer, [data-e2e="feed-active-video"]')) ||
      (IS_XHS && videoEl.closest('.player-container, .video-player, .media-container')) ||
      videoEl.parentElement;
    if (!wrap) return;
    videoEl.dataset.vvCnvBound = '1';

    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vv-cnv-btn';
    btn.textContent = IS_DOUYIN ? '🎙 Thuyết minh (Beta)' : '🎙 Thuyết minh';
    btn.title = IS_DOUYIN
      ? 'ViệtVoice AI (Douyin Beta - Thủ công): Bấm để thử nhận diện & thuyết minh video này'
      : `ViệtVoice AI (${PLATFORM_NAME}): Nhận diện tiếng Trung (Whisper GPU) & thuyết minh tiếng Việt`;

    const subEl = document.createElement('div');
    subEl.className = 'vv-cnv-sub';
    subEl.hidden = true;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeDub && activeDub.video === videoEl) {
        videoEl.dataset.vvUserStopped = '1';
        stopActiveDub();
      } else {
        delete videoEl.dataset.vvUserStopped;
        startDub(videoEl, btn, subEl);
      }
    });

    wrap.appendChild(btn);
    wrap.appendChild(subEl);
    videoEl.__vvDubBtn = btn;
    videoEl.__vvSubEl = subEl;
    maybeAutoStartVideo(videoEl);
  }

  let autoStartTimer = null;
  function isVisibleVideo(v) {
    if (!v || !v.isConnected) return false;
    const r = v.getBoundingClientRect();
    // Yêu cầu khung video thực sự lớn (tránh ô preview nhỏ trên lưới) và phần lớn nằm trong viewport
    const visH = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return r.width >= 280 && r.height >= 200 && visH >= Math.min(r.height * 0.5, 160);
  }

  function maybeAutoStartVideo(videoEl) {
    // Douyin chỉ chạy ở chế độ thủ công (Beta) để tránh nền tảng bóp băng thông khi lướt feed
    if (IS_DOUYIN) return;
    if (!settings.enabled || !videoEl || videoEl.dataset.vvUserStopped === '1') return;
    if (activeDub && activeDub.video === videoEl) return;
    if (videoEl.paused || videoEl.ended || !isVisibleVideo(videoEl)) return;
    // Không tự bật thuyết minh cho video preview đang tắt tiếng (muted) trên màn hình lưới Douyin/RedNote
    if (videoEl.muted) return;
    clearTimeout(autoStartTimer);
    autoStartTimer = setTimeout(() => {
      if (!settings.enabled || !videoEl.isConnected || videoEl.paused || videoEl.ended || videoEl.muted) return;
      if (videoEl.dataset.vvUserStopped === '1') return;
      if (activeDub && activeDub.video === videoEl) return;
      if (!isVisibleVideo(videoEl)) return;
      if (videoEl.__vvDubBtn && videoEl.__vvSubEl) {
        startDub(videoEl, videoEl.__vvDubBtn, videoEl.__vvSubEl);
      }
    }, 650);
  }

  function scan() {
    injectStyles();
    document.querySelectorAll('video').forEach(decorateVideo);
  }

  chrome.storage.local.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) {
      if (k in DEFAULTS) settings[k] = changes[k].newValue;
    }
    if (changes.enabled && changes.enabled.newValue === false) stopActiveDub();
  });

  if (IS_DOUYIN) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return;
      if (msg.type === 'GET_STATUS') {
        if (!activeDub) {
          sendResponse({ active: false, platform: 'douyin' });
        } else {
          sendResponse({
            active: true,
            platform: 'douyin',
            videoId: 'Douyin',
            total: activeDub.cues.length,
            translated: activeDub.cues.filter((c) => c.vi).length,
            spoken: activeDub.lastSpoken >= 0 ? activeDub.lastSpoken + 1 : 0,
            speaking: activeDub.speaking,
            domain: 'Douyin · Whisper ZH'
          });
        }
      } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
        Object.assign(settings, msg.settings);
        if (settings.enabled === false) stopActiveDub();
        sendResponse({ ok: true });
      }
    });
  }

  // Dùng Throttle + bắt sự kiện play/loadedmetadata (capture phase) để nút 🎙 Thuyết minh hiện ngay và tự bật thuyết minh
  let scanScheduled = false;
  const scheduleScan = () => {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      scan();
    }, 250);
  };
  const obs = new MutationObserver(scheduleScan);
  obs.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('play', (e) => {
    if (e.target && e.target.tagName === 'VIDEO') {
      decorateVideo(e.target);
      maybeAutoStartVideo(e.target);
    }
  }, true);
  document.addEventListener('volumechange', (e) => {
    if (e.target && e.target.tagName === 'VIDEO' && !e.target.muted) {
      decorateVideo(e.target);
      maybeAutoStartVideo(e.target);
    }
  }, true);
  document.addEventListener('loadedmetadata', (e) => {
    if (e.target && e.target.tagName === 'VIDEO') decorateVideo(e.target);
  }, true);
  setInterval(scan, 1000);
  scan();
})();
