/**
 * cn-video.js - Thuyết minh video trên Xiaohongshu / RedNote và Douyin (Beta)
 * bằng Faster-Whisper (GPU, language="zh") + Dịch AI + VieNeu Local (48kHz).
 * Chế độ thủ công bấm nút 🎙, dùng chung lõi VietVoiceWhisper (cách ly khỏi YouTube).
 */
(() => {
  'use strict';
  if (window.__vietvoiceCnVideoLoaded || !window.VietVoiceWhisper) return;
  window.__vietvoiceCnVideoLoaded = true;

  const HOST = location.hostname.toLowerCase();
  const IS_DOUYIN = /(^|\.)douyin\.com$/.test(HOST);
  const IS_XHS = /(^|\.)(xiaohongshu|rednote)\.com$/.test(HOST);
  if (!IS_DOUYIN && !IS_XHS) return;

  const W = window.VietVoiceWhisper;
  const PLATFORM_NAME = IS_DOUYIN ? 'Douyin' : 'RedNote / XHS';
  const REFERER = IS_DOUYIN ? 'https://www.douyin.com/' : 'https://www.xiaohongshu.com/';
  const DEFAULT_BTN_LABEL = IS_DOUYIN ? '🎙 Thuyết minh (Beta)' : '🎙 Thuyết minh';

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
  const douyinMap = new Map();
  const xhsMap = new Map();
  let lastPlayedUrl = '';
  let lastPlayedHref = '';
  let lastSeenHref = location.href;
  let douyinReqSeq = 0;
  const douyinPending = new Map();

  function hashKey(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function currentXhsNoteId() {
    const m = /\/(?:explore|discovery\/item)\/([a-z0-9]+)/i.exec(location.pathname);
    return m ? m[1] : null;
  }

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
    } else if (d.type === 'XHS_MAP' && Array.isArray(d.items)) {
      for (const it of d.items) {
        if (it && it.id && it.url) {
          xhsMap.set(String(it.id), String(it.url));
          if (xhsMap.size > 300) xhsMap.delete(xhsMap.keys().next().value);
        }
      }
    } else if (d.type === 'DOUYIN_ACTIVE_RESULT' && d.reqId != null) {
      const fn = douyinPending.get(d.reqId);
      if (fn) { douyinPending.delete(d.reqId); fn(d.hit || null); }
    } else if (d.type === 'MEDIA_URL' && d.url && /^https?:\/\//i.test(d.url)) {
      capturedMediaUrl = String(d.url);
    }
  });

  function askInjectActiveDouyin(avoidUrl = '') {
    return new Promise((resolve) => {
      const reqId = ++douyinReqSeq;
      const timer = setTimeout(() => { douyinPending.delete(reqId); resolve(null); }, 350);
      douyinPending.set(reqId, (hit) => { clearTimeout(timer); resolve(hit); });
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
      .vv-cnv-btn { position: absolute; top: 12px; right: 12px; z-index: 95; display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25); background: rgba(17,24,39,.84); backdrop-filter: blur(6px); color: #fff; font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.38); transition: all .15s; }
      .vv-cnv-btn:hover, .vv-cnv-btn.active { background: #e53935; border-color: #ff8a80; }
      .vv-cnv-btn.loading { background: rgba(229,57,53,.92); cursor: wait; }
      .vv-cnv-sub { position: absolute; left: 50%; bottom: 48px; transform: translateX(-50%); z-index: 94; width: max-content; max-width: 90%; padding: 5px 11px; border-radius: 8px; text-align: center; background: rgba(12,12,12,.78); color: #fff; font: 600 15px/1.32 "Segoe UI", Roboto, sans-serif; text-shadow: 0 1px 2px rgba(0,0,0,.92); pointer-events: none; box-shadow: 0 2px 12px rgba(0,0,0,.4); white-space: normal; word-break: break-word; }
      .vv-cnv-sub[hidden] { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function findDouyinIdForVideo(videoEl) {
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
    const m = /\/video\/(\d{10,})/.exec(location.pathname) || /[?&]modal_id=(\d{10,})/.exec(location.search);
    return m ? m[1] : null;
  }

  function resolveMediaUrl(videoEl) {
    const direct = videoEl.currentSrc || videoEl.src || '';
    if (/^https?:\/\//i.test(direct)) return direct;
    const srcEl = videoEl.querySelector('source[src]');
    if (srcEl && /^https?:\/\//i.test(srcEl.src)) return srcEl.src;
    if (IS_DOUYIN) {
      const aid = findDouyinIdForVideo(videoEl);
      if (aid && douyinMap.has(aid)) return douyinMap.get(aid);
      if (/\/video\/\d+/.test(location.pathname) && capturedMediaUrl) return capturedMediaUrl;
      return null;
    }
    if (IS_XHS) {
      const nid = currentXhsNoteId();
      if (nid && xhsMap.has(nid)) return xhsMap.get(nid);
    }
    return capturedMediaUrl || null;
  }

  function isVisibleVideo(v) {
    if (!v || !v.isConnected) return false;
    const r = v.getBoundingClientRect();
    const visH = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return r.width >= 280 && r.height >= 200 && visH >= Math.min(r.height * 0.5, 160);
  }

  const dubCtrl = W.createVideoDubController({
    getSettings: () => settings,
    defaultLabel: DEFAULT_BTN_LABEL,
    language: 'zh',
    referer: REFERER,
    trackKey: 'whisper_zh',
    alwaysTranslate: true,
    makeVideoId: (videoEl, mediaUrl, cueCount, extra) => {
      const mediaHash = hashKey(mediaUrl.split('?')[0]);
      if (IS_DOUYIN) {
        const aid = (extra && extra.douyinId) || findDouyinIdForVideo(videoEl);
        return 'douyin_' + (aid || mediaHash);
      }
      return 'xhs_' + (currentXhsNoteId() || 'n') + '_' + mediaHash + '_' + cueCount;
    },
    shouldStop: (dub) => {
      const curSrc = dub.video.currentSrc || dub.video.src || '';
      return (
        location.href !== dub.startHref ||
        (dub.startSrc && curSrc && curSrc !== dub.startSrc) ||
        (IS_DOUYIN && (!isVisibleVideo(dub.video) || dub.video.muted))
      );
    }
  });

  async function handleStartClick(videoEl, btn, subEl) {
    const act = dubCtrl.getActive();
    if (act && act.video === videoEl) {
      dubCtrl.stop();
      return;
    }
    dubCtrl.stop();

    const avoidUrl = (lastPlayedHref && lastPlayedHref !== location.href) ? lastPlayedUrl : '';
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
      setTimeout(() => { btn.textContent = DEFAULT_BTN_LABEL; }, 2500);
      return;
    }

    lastPlayedUrl = mediaUrl;
    lastPlayedHref = location.href;
    dubCtrl.start(videoEl, btn, subEl, mediaUrl, { douyinId: resolvedDouyinId });
  }

  function decorateVideo(videoEl) {
    if (videoEl.dataset.vvCnvBound) return;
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
    btn.textContent = DEFAULT_BTN_LABEL;
    btn.title = IS_DOUYIN
      ? 'ViệtVoice AI (Douyin Beta - Thủ công): Bấm để thử nhận diện & thuyết minh video này'
      : `ViệtVoice AI (${PLATFORM_NAME}): Bấm để nhận diện tiếng Trung (Whisper GPU) & thuyết minh tiếng Việt`;

    const subEl = document.createElement('div');
    subEl.className = 'vv-cnv-sub';
    subEl.hidden = true;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleStartClick(videoEl, btn, subEl);
    });

    wrap.appendChild(btn);
    wrap.appendChild(subEl);
  }

  function scan() {
    if (location.href !== lastSeenHref) {
      lastSeenHref = location.href;
      capturedMediaUrl = '';
      const act = dubCtrl.getActive();
      if (act && act.startHref !== location.href) dubCtrl.stop();
    }
    injectStyles();
    document.querySelectorAll('video').forEach(decorateVideo);
  }

  chrome.storage.local.get(DEFAULTS).then((s) => { settings = { ...DEFAULTS, ...s }; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) if (k in DEFAULTS) settings[k] = changes[k].newValue;
    if (changes.enabled && changes.enabled.newValue === false) dubCtrl.stop();
  });

  if (IS_DOUYIN) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg) return;
      if (msg.type === 'GET_STATUS') {
        const act = dubCtrl.getActive();
        if (!act) {
          sendResponse({ active: false, platform: 'douyin' });
        } else {
          sendResponse({
            active: true,
            platform: 'douyin',
            videoId: 'Douyin',
            total: act.cues.length,
            translated: act.translatedCount,
            spoken: act.lastSpoken >= 0 ? act.lastSpoken + 1 : 0,
            speaking: act.speaking,
            domain: 'Douyin · Whisper ZH'
          });
        }
      } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
        Object.assign(settings, msg.settings);
        if (settings.enabled === false) dubCtrl.stop();
        sendResponse({ ok: true });
      }
    });
  }

  W.observeSpaDom(scan, decorateVideo);
})();
