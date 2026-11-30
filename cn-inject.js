/**
 * cn-inject.js - Chạy trong MAIN world ở document_start trên Xiaohongshu/RedNote và Douyin.
 * Bắt link video thực (.mp4, .m3u8, xhscdn/douyinvod stream) từ:
 *   1) __INITIAL_STATE__ / API JSON (masterUrl của XHS/RedNote, play_addr.url_list của Douyin)
 *   2) Hook fetch & XMLHttpRequest
 *   3) performance.getEntriesByType('resource')
 */
(() => {
  'use strict';
  if (window.__vietvoiceCnInjected) return;
  window.__vietvoiceCnInjected = true;

  const HOST = location.hostname.toLowerCase();
  const IS_DOUYIN = /(^|\.)douyin\.com$/.test(HOST);
  const IS_XHS = /(^|\.)(xiaohongshu|rednote)\.com$/.test(HOST);
  if (!IS_DOUYIN && !IS_XHS) return;

  const xhsByNoteId = new Map();
  const douyinById = new Map();
  const recentDouyinAudioUrls = []; // ưu tiên số 1: luồng audio_mp4 (nhẹ gấp 15 lần, 100% có tiếng)
  const recentDouyinVideoUrls = []; // dự phòng: luồng video_mp4 gộp

  function pushUnique(arr, url, maxLen = 10) {
    const base = url.split('?')[0];
    const idx = arr.findIndex((u) => u.split('?')[0] === base);
    if (idx >= 0) arr.splice(idx, 1);
    arr.push(url);
    if (arr.length > maxLen) arr.shift();
  }

  function isDouyinAudioUrl(url, ct = '') {
    return /^audio\//i.test(ct) || /mime_type=audio/i.test(url);
  }

  function recordDouyinMediaUrl(url, ct = '') {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (isDouyinAudioUrl(url, ct)) {
      pushUnique(recentDouyinAudioUrls, url);
      post({ type: 'MEDIA_URL', url, kind: 'douyin-audio' });
    } else {
      pushUnique(recentDouyinVideoUrls, url);
      if (!recentDouyinAudioUrls.length) post({ type: 'MEDIA_URL', url, kind: 'douyin-video' });
    }
  }

  function isDouyinVideoUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    if (/\.(jpg|jpeg|png|webp|gif|svg|js|css|woff2?|ico)(\?|$)/i.test(url)) return false;
    return /(\/video\/tos\/|mime_type=(video|audio)|douyinvod\.com|toutiaovod\.com|bytevcloudcdn\.com|zjcdn\.com|zjbyte\.net|snssdk\.com\/aweme\/v1\/play)/i.test(url);
  }

  function post(payload) {
    try {
      window.postMessage({ source: 'VIETVOICE_CN_MEDIA', ...payload }, '*');
    } catch (e) { /* ignore */ }
  }

  function currentXhsNoteId() {
    const m = /\/(?:explore|discovery\/item)\/([a-z0-9]+)/i.exec(location.pathname);
    return m ? m[1] : null;
  }

  function currentDouyinId() {
    const m = /\/video\/(\d+)/i.exec(location.pathname) || /[?&]modal_id=(\d+)/i.exec(location.search);
    return m ? m[1] : null;
  }

  /* ---- Xiaohongshu / RedNote ---- */
  function pickXhsStreamUrl(videoObj) {
    if (!videoObj || typeof videoObj !== 'object') return null;
    const stream = (videoObj.media && videoObj.media.stream) || videoObj.stream;
    if (stream && typeof stream === 'object') {
      for (const codec of ['h264', 'h265', 'av1']) {
        const list = stream[codec];
        if (Array.isArray(list) && list.length) {
          const item = list[0];
          if (item && typeof item.masterUrl === 'string' && /^https?:\/\//i.test(item.masterUrl)) return item.masterUrl;
          if (item && Array.isArray(item.backupUrls) && item.backupUrls[0]) return item.backupUrls[0];
        }
      }
    }
    if (typeof videoObj.masterUrl === 'string' && /^https?:\/\//i.test(videoObj.masterUrl)) return videoObj.masterUrl;
    return null;
  }

  function scanXhsJson(obj, out, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) scanXhsJson(obj[i], out, depth + 1);
      return;
    }
    const nid = obj.noteId || obj.id || (obj.note && (obj.note.noteId || obj.note.id));
    if (obj.video) {
      const u = pickXhsStreamUrl(obj.video);
      if (u) {
        if (nid) xhsByNoteId.set(String(nid), u);
        out.push(u);
      }
    }
    if (typeof obj.masterUrl === 'string' && /^https?:\/\//i.test(obj.masterUrl)) {
      out.push(obj.masterUrl);
    }
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v && typeof v === 'object') scanXhsJson(v, out, depth + 1);
    }
  }

  /* ---- Douyin ---- */
  function pickDouyinUrl(videoObj) {
    if (!videoObj || typeof videoObj !== 'object') return null;
    const addrs = [videoObj.play_addr, videoObj.play_addr_h264, videoObj.download_addr];
    for (const a of addrs) {
      if (a && Array.isArray(a.url_list)) {
        const u = a.url_list.find((x) => typeof x === 'string' && /^https?:\/\//i.test(x));
        if (u) return u;
      }
    }
    if (Array.isArray(videoObj.bit_rate) && videoObj.bit_rate.length) {
      for (const br of videoObj.bit_rate) {
        const list = br && br.play_addr && br.play_addr.url_list;
        if (Array.isArray(list) && list[0] && /^https?:\/\//i.test(list[0])) return list[0];
      }
    }
    return null;
  }

  function scanDouyinJson(obj, out, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 12) return;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) scanDouyinJson(obj[i], out, depth + 1);
      return;
    }
    const aid = obj.aweme_id || obj.awemeId;
    if (aid && obj.video) {
      const u = pickDouyinUrl(obj.video);
      if (u) {
        const id = String(aid);
        douyinById.set(id, u);
        out.push({ id, url: u });
      }
    }
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v && typeof v === 'object') scanDouyinJson(v, out, depth + 1);
    }
  }

  /** Quét dữ liệu SSR có sẵn trong trang Douyin (window._ROUTER_DATA / RENDER_DATA) */
  function scanDouyinPageGlobals() {
    if (!IS_DOUYIN) return;
    const items = [];
    try {
      if (window._ROUTER_DATA) scanDouyinJson(window._ROUTER_DATA, items);
    } catch (e) { /* ignore */ }
    try {
      const rd = document.getElementById('RENDER_DATA');
      if (rd && rd.textContent) {
        scanDouyinJson(JSON.parse(decodeURIComponent(rd.textContent)), items);
      }
    } catch (e) { /* ignore */ }
    if (items.length) post({ type: 'DOUYIN_MAP', items });
  }

  /* ---- Quét lịch sử mạng performance.getEntriesByType('resource') ---- */
  function scanPerformanceResources() {
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const u = entries[i] && entries[i].name;
        if (!u || !/^https?:\/\//i.test(u)) continue;
        if (IS_XHS && /(sns-video|xhscdn\.com\/stream|xhscdn\.com\/.+\.(mp4|m3u8))/i.test(u)) {
          post({ type: 'MEDIA_URL', url: u, kind: 'xhs-perf' });
          return true;
        }
        if (IS_DOUYIN && isDouyinVideoUrl(u)) {
          recordDouyinMediaUrl(u);
          return true;
        }
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function emitXhsMap() {
    if (!xhsByNoteId.size) return;
    const items = [];
    for (const [id, url] of xhsByNoteId) items.push({ id, url });
    post({ type: 'XHS_MAP', items: items.slice(-200) });
  }

  function checkInitialGlobals() {
    if (IS_XHS) {
      const curId = currentXhsNoteId();
      if (curId && xhsByNoteId.has(curId)) {
        emitXhsMap();
        post({ type: 'MEDIA_URL', url: xhsByNoteId.get(curId), kind: 'xhs-map' });
        return;
      }
      if (window.__INITIAL_STATE__) {
        const urls = [];
        scanXhsJson(window.__INITIAL_STATE__, urls);
        emitXhsMap();
        if (curId && xhsByNoteId.has(curId)) {
          post({ type: 'MEDIA_URL', url: xhsByNoteId.get(curId), kind: 'xhs-state-id' });
          return;
        }
        if (urls.length) {
          post({ type: 'MEDIA_URL', url: urls[0], kind: 'xhs-initial' });
          return;
        }
      }
    }
    if (IS_DOUYIN) {
      scanDouyinPageGlobals();
      const curId = currentDouyinId();
      if (curId && douyinById.has(curId)) {
        post({ type: 'MEDIA_URL', url: douyinById.get(curId), kind: 'douyin-map' });
        return;
      }
    }
    scanPerformanceResources();
  }

  function inspectResponseText(url, text) {
    if (!text) return;
    if (IS_XHS && (text.indexOf('masterUrl') >= 0 || text.indexOf('sns-video') >= 0)) {
      try {
        const urls = [];
        scanXhsJson(JSON.parse(text), urls);
        emitXhsMap();
        const curId = currentXhsNoteId();
        const chosen = (curId && xhsByNoteId.get(curId)) || urls[0];
        if (chosen) post({ type: 'MEDIA_URL', url: chosen, kind: 'xhs-json' });
      } catch (e) { /* ignore */ }
    } else if (IS_DOUYIN && text.indexOf('play_addr') >= 0) {
      try {
        const items = [];
        scanDouyinJson(JSON.parse(text), items);
        if (items.length) {
          post({ type: 'DOUYIN_MAP', items });
          const curId = currentDouyinId();
          if (curId && douyinById.has(curId)) {
            post({ type: 'MEDIA_URL', url: douyinById.get(curId), kind: 'douyin-json' });
          }
        }
      } catch (e) { /* ignore */ }
    }
  }

  function inspectRequestUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (IS_XHS && /(sns-video|xhscdn\.com\/stream|xhscdn\.com\/.+\.(mp4|m3u8))/i.test(url)) {
      post({ type: 'MEDIA_URL', url, kind: 'xhs-net' });
    } else if (IS_DOUYIN && isDouyinVideoUrl(url)) {
      recordDouyinMediaUrl(url);
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      inspectRequestUrl(url);
      const p = origFetch.apply(this, arguments);
      const wantJson =
        (IS_XHS && /\/api\/sns\/web\//i.test(url)) ||
        (IS_DOUYIN && /\/aweme\/v1\//i.test(url));
      p.then((res) => {
        try {
          if (!res || !res.ok) return;
          const ct = (res.headers && res.headers.get('content-type')) || '';
          // Bắt trực tiếp mọi luồng video/audio thật trên Douyin theo Content-Type (ưu tiên audio/*)
          if (IS_DOUYIN && /^(video|audio)\//i.test(ct)) {
            recordDouyinMediaUrl(res.url || url, ct);
            return;
          }
          if (wantJson) {
            res.clone().text().then((t) => inspectResponseText(url, t)).catch(() => {});
          }
        } catch (e) { /* ignore */ }
      }).catch(() => {});
      return p;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__vvCnUrl = String(url || '');
    inspectRequestUrl(this.__vvCnUrl);
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const u = this.__vvCnUrl || '';
    const wantJson =
      (IS_XHS && /\/api\/sns\/web\//i.test(u)) ||
      (IS_DOUYIN && /\/aweme\/v1\//i.test(u));
    this.addEventListener('load', () => {
      try {
        const ct = this.getResponseHeader && (this.getResponseHeader('content-type') || '');
        if (IS_DOUYIN && /^(video|audio)\//i.test(ct)) {
          recordDouyinMediaUrl(this.responseURL || u, ct);
          return;
        }
        if (wantJson && typeof this.responseText === 'string') inspectResponseText(u, this.responseText);
      } catch (e) { /* ignore */ }
    });
    return origSend.apply(this, arguments);
  };

  /* ---- Douyin: lấy chính xác awemeId/URL của video đang phát trên màn hình từ React Fiber & DOM ---- */
  function findActiveDouyinFromReact(avoidUrl) {
    try {
      scanDouyinPageGlobals();
      const curId = currentDouyinId();
      // 0) Nếu URL hiện tại có modal_id / /video/<id> và đã có trong douyinById -> chính xác 100%!
      if (curId && douyinById.has(curId)) {
        return { url: douyinById.get(curId), id: curId, kind: 'douyin-url-id' };
      }

      const vids = Array.from(document.querySelectorAll('video'));
      const active =
        vids.find((v) => {
          const r = v.getBoundingClientRect();
          return !v.paused && !v.muted && r.width >= 240 && r.bottom > 80 && r.top < window.innerHeight - 80;
        }) ||
        vids.find((v) => {
          const r = v.getBoundingClientRect();
          return !v.paused && r.width >= 240 && r.bottom > 80 && r.top < window.innerHeight - 80;
        });
      if (!active) return null;

      // 1) Kiểm tra trực tiếp src không phải blob
      if (/^https?:\/\//i.test(active.currentSrc || active.src || '')) {
        return { url: active.currentSrc || active.src, id: curId || null, kind: 'douyin-direct' };
      }

      // 2) Quét ngược lên tối đa 18 cấp cha: kiểm tra attribute DOM + React Fiber/Props
      let node = active;
      for (let step = 0; step < 18 && node && node !== document.body; step++) {
        const attrId = node.getAttribute && (node.getAttribute('data-e2e-vid') || node.getAttribute('data-aweme-id'));
        if (attrId && /^\d{10,}$/.test(attrId) && douyinById.has(attrId)) {
          return { url: douyinById.get(attrId), id: attrId, kind: 'douyin-attr' };
        }
        const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
        if (fiberKey) {
          let f = node[fiberKey];
          for (let d = 0; d < 14 && f; d++) {
            const props = f.memoizedProps || f.pendingProps || f;
            const info =
              (props && (props.awemeInfo || props.aweme || props.item || props.data || props.videoInfo)) || null;
            if (info && typeof info === 'object') {
              const id = info.awemeId || info.aweme_id || info.id;
              if (id && douyinById.has(String(id))) {
                return { url: douyinById.get(String(id)), id: String(id), kind: 'douyin-fiber-map' };
              }
              const vObj = info.video || info;
              const u = pickDouyinUrl(vObj) || (typeof info.playApi === 'string' && /^https?:\/\//i.test(info.playApi) ? info.playApi : null);
              if (u) return { url: u, id: id ? String(id) : (curId || null), kind: 'douyin-fiber-url' };
              if (typeof props.url === 'string' && /^https?:\/\//i.test(props.url)) {
                return { url: props.url, id: id ? String(id) : (curId || null), kind: 'douyin-props-url' };
              }
            }
            if (props && typeof props.awemeId === 'string' && douyinById.has(props.awemeId)) {
              return { url: douyinById.get(props.awemeId), id: props.awemeId, kind: 'douyin-props-id' };
            }
            f = f.return;
          }
        }
        node = node.parentElement;
      }

      // 3) Fallback an toàn: ƯU TIÊN TUYỆT ĐỐI luồng audio_mp4 (nhẹ, 100% có tiếng), sau đó mới tới video_mp4, luôn né avoidUrl
      const avoidBase = avoidUrl ? String(avoidUrl).split('?')[0] : '';
      for (let i = recentDouyinAudioUrls.length - 1; i >= 0; i--) {
        const u = recentDouyinAudioUrls[i];
        if (avoidBase && u.split('?')[0] === avoidBase) continue;
        return { url: u, id: curId || null, kind: 'douyin-recent-audio' };
      }
      const entries = performance.getEntriesByType('resource') || [];
      // Quét performance ưu tiên audio_mp4 trước
      for (let i = entries.length - 1; i >= 0; i--) {
        const u = entries[i] && entries[i].name;
        if (isDouyinVideoUrl(u) && isDouyinAudioUrl(u)) {
          if (avoidBase && u.split('?')[0] === avoidBase) continue;
          return { url: u, id: curId || null, kind: 'douyin-perf-audio' };
        }
      }
      for (let i = recentDouyinVideoUrls.length - 1; i >= 0; i--) {
        const u = recentDouyinVideoUrls[i];
        if (avoidBase && u.split('?')[0] === avoidBase) continue;
        return { url: u, id: curId || null, kind: 'douyin-recent-video' };
      }
      for (let i = entries.length - 1; i >= 0; i--) {
        const u = entries[i] && entries[i].name;
        if (isDouyinVideoUrl(u)) {
          if (avoidBase && u.split('?')[0] === avoidBase) continue;
          return { url: u, id: curId || null, kind: 'douyin-perf-fallback' };
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  window.addEventListener('message', (ev) => {
    if (!ev.data || ev.data.source !== 'VIETVOICE_CN_REQ') return;
    if (ev.data.type === 'RESCAN') {
      checkInitialGlobals();
    } else if (ev.data.type === 'FIND_DOUYIN_ACTIVE' && IS_DOUYIN) {
      const hit = findActiveDouyinFromReact(ev.data.avoidUrl || '');
      post({ type: 'DOUYIN_ACTIVE_RESULT', reqId: ev.data.reqId, hit: hit || null });
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkInitialGlobals, { once: true });
  } else {
    checkInitialGlobals();
  }
  setTimeout(checkInitialGlobals, 1200);
})();
