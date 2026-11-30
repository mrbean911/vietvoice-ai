/**
 * inject.js - chạy ở MAIN world, document_start.
 * Cách 3: chặn fetch / XMLHttpRequest tới /api/timedtext (do chính trình phát YouTube gọi,
 * đã kèm đủ token `pot`) rồi gửi nội dung về content.js qua window.postMessage.
 */
(() => {
  'use strict';
  if (window.__rexapfInjected) return;
  window.__rexapfInjected = true;

  const TAG = '[RexAPF]';
  const isTimedText = (u) => typeof u === 'string' && u.indexOf('/api/timedtext') !== -1;

  function emit(url, body) {
    try {
      if (!body || body.length < 10) {
        console.log(TAG, 'Bắt được timedtext nhưng nội dung rỗng:', url);
        return;
      }
      console.log(TAG, 'Đã bắt gói timedtext của trình phát (' + body.length + ' ký tự):', url);
      window.postMessage({ source: 'rexapf-inject', type: 'TIMEDTEXT', url, body }, '*');
    } catch (e) {
      console.warn(TAG, 'emit lỗi', e);
    }
  }

  // --- fetch ---
  try {
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === 'string' ? req : (req && req.url) || (req && req.href) || '';
        if (isTimedText(url)) {
          p.then((res) => {
            try {
              res.clone().text().then((t) => emit(new URL(url, location.href).href, t)).catch(() => {});
            } catch (e) { /* ignore */ }
          }).catch(() => {});
        }
      } catch (e) { /* không được làm hỏng fetch của trang */ }
      return p;
    };
  } catch (e) {
    console.warn(TAG, 'Không hook được fetch', e);
  }

  // --- XMLHttpRequest ---
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      try {
        const u = String(url);
        if (isTimedText(u)) {
          const full = new URL(u, location.href).href;
          this.addEventListener('load', function () {
            try {
              const t = this.responseType === '' || this.responseType === 'text' ? this.responseText : '';
              emit(full, t);
            } catch (e) { /* ignore */ }
          });
        }
      } catch (e) { /* ignore */ }
      return origOpen.call(this, method, url, ...rest);
    };
  } catch (e) {
    console.warn(TAG, 'Không hook được XHR', e);
  }

  console.log(TAG, 'inject.js đã sẵn sàng (hook fetch/XHR /api/timedtext)');
})();
