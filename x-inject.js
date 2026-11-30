/**
 * x-inject.js - Chạy trong MAIN world của x.com / twitter.com ở document_start.
 * Bắt link video (.mp4 / .m3u8) từ API GraphQL của X và các request video.twimg.com
 * để gửi sang x-content.js phục vụ thuyết minh mọi video trên X bằng Whisper.
 */
(() => {
  'use strict';
  if (window.__vietvoiceXInjected) return;
  window.__vietvoiceXInjected = true;

  function post(payload) {
    try {
      window.postMessage({ source: 'VIETVOICE_X', ...payload }, '*');
    } catch (e) { /* ignore */ }
  }

  function pickBestVariant(variants) {
    if (!Array.isArray(variants) || !variants.length) return null;
    // Ưu tiên MP4 dung lượng vừa (<= 1.2Mbps) để ffmpeg tải & tách tiếng siêu nhanh, sau đó mới tới m3u8
    const mp4s = variants
      .filter((v) => v && v.url && /mp4/i.test(v.content_type || v.url))
      .sort((a, b) => (Number(a.bitrate) || 9e9) - (Number(b.bitrate) || 9e9));
    if (mp4s.length) return mp4s[0].url;
    const hls = variants.find((v) => v && v.url && /m3u8|mpegurl/i.test(v.content_type || v.url));
    return (hls && hls.url) || (variants[0] && variants[0].url) || null;
  }

  function scanJsonForVideos(obj, found) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) scanJsonForVideos(obj[i], found);
      return;
    }
    // Khối tweet legacy thường có id_str + extended_entities.media[].video_info.variants
    const tweetId = obj.id_str || obj.rest_id;
    const mediaList =
      (obj.extended_entities && obj.extended_entities.media) ||
      (obj.legacy && obj.legacy.extended_entities && obj.legacy.extended_entities.media);
    if (tweetId && Array.isArray(mediaList)) {
      for (const m of mediaList) {
        if (m && m.video_info && Array.isArray(m.video_info.variants)) {
          const url = pickBestVariant(m.video_info.variants);
          if (url) found.push({ tweetId: String(tweetId), url });
        }
      }
    }
    for (const k of Object.keys(obj)) {
      const val = obj[k];
      if (val && typeof val === 'object') scanJsonForVideos(val, found);
    }
  }

  function handleGraphqlText(text) {
    if (!text || text.indexOf('video_info') < 0) return;
    try {
      const data = JSON.parse(text);
      const found = [];
      scanJsonForVideos(data, found);
      if (found.length) post({ type: 'TWEET_VIDEOS', items: found });
    } catch (e) { /* ignore */ }
  }

  // Hook fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (/video\.twimg\.com\/.+\.(mp4|m3u8)/i.test(url)) {
        post({ type: 'MEDIA_URL', url });
      }
      const p = origFetch.apply(this, arguments);
      if (/\/i\/api\/(graphql|2)\//i.test(url)) {
        p.then((res) => {
          try {
            if (res && res.ok) res.clone().text().then(handleGraphqlText).catch(() => {});
          } catch (e) { /* ignore */ }
        }).catch(() => {});
      }
      return p;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__vvUrl = String(url || '');
    if (/video\.twimg\.com\/.+\.(mp4|m3u8)/i.test(this.__vvUrl)) {
      post({ type: 'MEDIA_URL', url: this.__vvUrl });
    }
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const u = this.__vvUrl || '';
    if (/\/i\/api\/(graphql|2)\//i.test(u)) {
      this.addEventListener('load', () => {
        try {
          if (typeof this.responseText === 'string') handleGraphqlText(this.responseText);
        } catch (e) { /* ignore */ }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
