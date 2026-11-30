/**
 * x-content.js - Chạy trên X (x.com / twitter.com).
 * 1) Dịch bài đăng / bình luận / thread bằng AI (RexAPF, DeepSeek, ChatGPT) + Đọc bằng VieNeu Local / Google TTS.
 * 2) Thuyết minh MỌI video trên X (kể cả không có CC) bằng Faster-Whisper (GPU) + VieNeu Local + phụ đề nổi.
 */
(() => {
  'use strict';
  if (window.__vietvoiceXLoaded) return;
  window.__vietvoiceXLoaded = true;

  const DEFAULTS = {
    enabled: true,
    voice: 'vieneu_local',
    vieneuLocalUrl: 'http://127.0.0.1:18765',
    vieneuLocalVoice: '',
    speechRate: 1.0,
    duckPercent: 15,
    dubVolume: 100,
    showOverlay: true,
    subSize: 22
  };

  let settings = { ...DEFAULTS };
  const tweetVideos = new Map(); // tweetId -> mp4/m3u8 url
  let lastMediaUrl = '';
  const textCache = new Map(); // rawText -> translatedText
  let postAudio = null;
  let postSpeakBtn = null;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

  function looksVietnamese(text) {
    const s = String(text || '').trim();
    if (!s) return true;
    const matches = s.match(new RegExp(VI_DIACRITICS_RE.source, 'gi'));
    return !!(matches && matches.length >= 2);
  }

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

  // Nhận URL video từ x-inject.js (MAIN world)
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.source !== 'VIETVOICE_X') return;
    if (d.type === 'TWEET_VIDEOS' && Array.isArray(d.items)) {
      for (const it of d.items) {
        if (it && it.tweetId && it.url) {
          tweetVideos.set(String(it.tweetId), String(it.url));
          if (tweetVideos.size > 300) {
            const firstKey = tweetVideos.keys().next().value;
            tweetVideos.delete(firstKey);
          }
        }
      }
    } else if (d.type === 'MEDIA_URL' && d.url) {
      lastMediaUrl = String(d.url);
    }
  });

  /* ---- CSS giao diện trên X ---- */
  function injectStyles() {
    if (document.getElementById('vv-x-style')) return;
    const st = document.createElement('style');
    st.id = 'vv-x-style';
    st.textContent = `
      .vv-x-bar {
        display: inline-flex; align-items: center; gap: 6px; margin-top: 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .vv-x-btn {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 3px 9px; border-radius: 999px; border: 1px solid rgba(229,57,53,.35);
        background: rgba(229,57,53,.08); color: #e53935; font-size: 12px; font-weight: 600;
        cursor: pointer; transition: background .15s, border-color .15s;
      }
      .vv-x-btn:hover:not(:disabled) { background: rgba(229,57,53,.16); border-color: #e53935; }
      .vv-x-btn:disabled { opacity: .6; cursor: wait; }
      .vv-x-btn.active { background: #e53935; color: #fff; border-color: #e53935; }
      .vv-x-trans {
        margin-top: 6px; padding: 9px 12px; border-radius: 10px;
        border-left: 3px solid #e53935; background: rgba(229,57,53,.06);
        font-size: 14px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;
      }
      .vv-x-trans.err { color: #d32f2f; font-size: 12.5px; }
      .vv-x-vdub-btn {
        position: absolute; top: 10px; right: 10px; z-index: 40;
        display: inline-flex; align-items: center; gap: 5px;
        padding: 6px 11px; border-radius: 999px; border: 1px solid rgba(255,255,255,.25);
        background: rgba(17,24,39,.82); backdrop-filter: blur(6px);
        color: #fff; font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.35); transition: all .15s;
      }
      .vv-x-vdub-btn:hover { background: #e53935; border-color: #e53935; }
      .vv-x-vdub-btn.active { background: #e53935; border-color: #ff8a80; }
      .vv-x-vdub-btn.loading { background: rgba(229,57,53,.9); cursor: wait; }
      .vv-x-vsub {
        position: absolute; left: 50%; bottom: 44px; transform: translateX(-50%); z-index: 39;
        width: max-content; max-width: 92%; padding: 4px 10px; border-radius: 7px; text-align: center;
        background: rgba(12,12,12,.76); color: #fff; font: 600 14px/1.3 "Segoe UI", Roboto, sans-serif;
        text-shadow: 0 1px 2px rgba(0,0,0,.9); pointer-events: none;
        box-shadow: 0 2px 10px rgba(0,0,0,.35); white-space: normal; word-break: break-word;
      }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---- TTS helper (VieNeu Local -> dự phòng Google TTS) ---- */
  function b64ToBlobUrl(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
  }

  async function synthesizeText(text) {
    if (settings.voice !== 'google_tts') {
      const r = await sendBg({ type: 'VIENEU_LOCAL_TTS', text });
      if (r && r.ok && r.dataUrl) {
        return { url: r.dataUrl, isDataUrl: true, provider: 'vieneu_local' };
      }
    }
    const g = await sendBg({ type: 'GOOGLE_TTS', text });
    if (g && g.ok && g.base64) {
      return { url: b64ToBlobUrl(g.base64, g.mime), isDataUrl: false, provider: 'google' };
    }
    throw new Error((g && g.message) || 'Không tạo được giọng đọc');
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

  /* ================================================================ */
  /* 1) DỊCH & ĐỌC BÀI ĐĂNG / BÌNH LUẬN TRÊN X                        */
  /* ================================================================ */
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
      const r = await sendBg({ type: 'TRANSLATE_TEXT', text: cur });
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
        const vi = await ensureTranslated();
        box.classList.remove('err');
        box.textContent = vi;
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
      if (postSpeakBtn === btnSpeak) {
        stopPostAudio();
        return;
      }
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
        const info = await synthesizeText(vi);
        const a = new Audio(info.url);
        a.volume = clamp(Number(settings.dubVolume) / 100, 0, 1);
        a.playbackRate = clamp(Number(settings.speechRate) || 1.0, 0.8, 1.5);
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

  /* ================================================================ */
  /* 2) THUYẾT MINH MỌI VIDEO TRÊN X BẰNG WHISPER + VIENEU LOCAL      */
  /* ================================================================ */
  let activeDub = null; // chỉ thuyết minh 1 video X tại một thời điểm

  function findTweetIdForVideo(videoEl) {
    const art = videoEl.closest('article[data-testid="tweet"]');
    if (art) {
      const links = art.querySelectorAll('a[href*="/status/"]');
      for (const a of links) {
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
    if (lastMediaUrl) return lastMediaUrl;
    return null;
  }

  function stopActiveVideoDub() {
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
      d.btn.textContent = '🎙 Thuyết minh';
    }
  }

  async function startVideoDub(videoEl, btn, subEl) {
    if (activeDub && activeDub.video === videoEl) {
      stopActiveVideoDub();
      return;
    }
    stopActiveVideoDub();
    stopPostAudio();

    const mediaUrl = resolveVideoUrl(videoEl);
    if (!mediaUrl) {
      btn.textContent = '⚠ Hãy bấm Play video trước';
      setTimeout(() => { btn.textContent = '🎙 Thuyết minh'; }, 2500);
      return;
    }

    const dub = {
      video: videoEl,
      btn,
      subEl,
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
      // Bước 1: Whisper trên RTX 3060 nhận diện giọng nói từ video X
      const tr = await sendBg({ type: 'VIENEU_LOCAL_TRANSCRIBE', url: mediaUrl });
      if (activeDub !== dub) return;
      if (!tr || !tr.ok || !Array.isArray(tr.cues) || !tr.cues.length) {
        throw new Error((tr && tr.message) || 'Không nhận diện được lời nói (hãy chắc chắn đã bật VieNeu Local Server)');
      }

      const cues = tr.cues.map((c) => ({ start: c.start, end: c.end, text: c.text, vi: null }));
      const needTrans = !/^vi/i.test(tr.language || '');

      if (!needTrans) {
        cues.forEach((c) => { c.vi = c.text; });
      } else {
        const translateSlice = async (off, size) => {
          const slice = cues.slice(off, off + size);
          const items = slice.map((c, j) => {
            const idx = off + j;
            const nxt = cues[idx + 1];
            const d = Math.round(((nxt ? nxt.start : c.end + 1) - c.start) * 10) / 10;
            return { i: idx, t: c.text, d };
          });
          const r = await sendBg({
            type: 'TRANSLATE_BATCH',
            videoId: 'x_' + (findTweetIdForVideo(videoEl) || Date.now()),
            trackKey: 'whisper',
            cueCount: cues.length,
            items
          });
          if (activeDub !== dub) return;
          if (!r || !r.ok) throw new Error((r && r.message) || 'Lỗi dịch phụ đề AI');
          for (const [k, v] of Object.entries(r.translations || {})) {
            if (cues[Number(k)] && typeof v === 'string') cues[Number(k)].vi = v;
          }
        };

        // Lô mở đầu siêu nhanh 5 câu để vào tiếng ngay lập tức (~1s), phần còn lại dịch ngầm song song
        btn.textContent = `⏳ Đang dịch nhanh… (0/${cues.length})`;
        await translateSlice(0, 5);
        if (activeDub !== dub) return;
        if (cues.length > 5) {
          (async () => {
            for (let off = 5; off < cues.length; off += 20) {
              if (activeDub !== dub) return;
              try { await translateSlice(off, 20); } catch (e) { /* tiếp tục lô sau */ }
            }
          })();
        }
      }

      dub.cues = cues;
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
        // Dọn ngay RAM âm thanh câu đã đọc xong
        for (const [i, p] of dub.tts) {
          if (i <= idx) {
            dub.tts.delete(i);
            p.then((info) => { if (info && !info.isDataUrl) URL.revokeObjectURL(info.url); }).catch(() => {});
          }
        }
      };

      dub.timer = setInterval(() => {
        if (activeDub !== dub || !videoEl.isConnected) {
          stopActiveVideoDub();
          return;
        }
        lockVol();
        const t = videoEl.currentTime;
        let cur = -1;
        for (let i = 0; i < dub.cues.length; i++) {
          if (t >= dub.cues[i].start && t <= dub.cues[i].end + 0.25) { cur = i; break; }
        }
        if (settings.showOverlay && cur >= 0 && dub.cues[cur].vi) {
          // Tự co giãn cỡ chữ cân đối theo chiều rộng thực tế của khung video X (feed ~14-15px, fullscreen ~22-26px)
          const vw = videoEl.clientWidth || 480;
          const autoSize = Math.round(clamp(vw * 0.028, 12, 26));
          subEl.textContent = dub.cues[cur].vi;
          subEl.style.fontSize = autoSize + 'px';
          subEl.hidden = false;
        } else {
          subEl.hidden = true;
        }
        // Prefetch 2 câu kế tiếp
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
        stopActiveVideoDub();
        btn.textContent = '⚠ ' + String((err && err.message) || err).slice(0, 42);
        setTimeout(() => { btn.textContent = '🎙 Thuyết minh'; }, 4000);
      }
    }
  }

  function decorateVideo(videoEl) {
    if (videoEl.dataset.vvBound) return;
    const wrap = videoEl.closest('[data-testid="videoPlayer"]') || videoEl.parentElement;
    if (!wrap) return;
    videoEl.dataset.vvBound = '1';

    const stylePos = getComputedStyle(wrap).position;
    if (stylePos === 'static') wrap.style.position = 'relative';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vv-x-vdub-btn';
    btn.textContent = '🎙 Thuyết minh';
    btn.title = 'ViệtVoice AI: Nhận diện lời nói (Whisper GPU), dịch & thuyết minh tiếng Việt';

    const subEl = document.createElement('div');
    subEl.className = 'vv-x-vsub';
    subEl.hidden = true;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeDub && activeDub.video === videoEl) {
        videoEl.dataset.vvUserStopped = '1';
        stopActiveVideoDub();
      } else {
        delete videoEl.dataset.vvUserStopped;
        startVideoDub(videoEl, btn, subEl);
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
    return r.width >= 240 && r.height >= 140 && r.bottom > 60 && r.top < window.innerHeight - 60;
  }

  function maybeAutoStartVideo(videoEl) {
    if (!settings.enabled || !videoEl || videoEl.dataset.vvUserStopped === '1') return;
    if (activeDub && activeDub.video === videoEl) return;
    if (videoEl.paused || videoEl.ended || !isVisibleVideo(videoEl)) return;
    // Trên bảng tin X, video cuộn ngang thường tự phát ở chế độ muted -> chỉ tự bật khi có tiếng hoặc đang ở trang chi tiết /status/
    if (videoEl.muted && !/\/status\/\d+/i.test(location.pathname)) return;
    clearTimeout(autoStartTimer);
    autoStartTimer = setTimeout(() => {
      if (!settings.enabled || !videoEl.isConnected || videoEl.paused || videoEl.ended) return;
      if (videoEl.dataset.vvUserStopped === '1') return;
      if (activeDub && activeDub.video === videoEl) return;
      if (!isVisibleVideo(videoEl)) return;
      if (videoEl.__vvDubBtn && videoEl.__vvSubEl) {
        startVideoDub(videoEl, videoEl.__vvDubBtn, videoEl.__vvSubEl);
      }
    }, 650);
  }

  function scanPage() {
    injectStyles();
    document.querySelectorAll('[data-testid="tweetText"]').forEach(decorateTweetText);
    document.querySelectorAll('video').forEach(decorateVideo);
  }

  chrome.storage.local.get(DEFAULTS).then((s) => {
    settings = { ...DEFAULTS, ...s };
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) {
      if (k in DEFAULTS) settings[k] = changes[k].newValue;
    }
  });

  // Phản hồi trạng thái cho popup ViệtVoice AI khi người dùng đang mở tab X
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'GET_STATUS') {
      if (!activeDub) {
        sendResponse({ active: false, platform: 'x' });
      } else {
        const total = activeDub.cues.length;
        const translated = activeDub.cues.filter((c) => c.vi).length;
        sendResponse({
          active: true,
          platform: 'x',
          videoId: 'X Video',
          total,
          translated,
          spoken: activeDub.lastSpoken >= 0 ? activeDub.lastSpoken + 1 : 0,
          speaking: activeDub.speaking,
          domain: 'X · Whisper GPU'
        });
      }
    } else if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      Object.assign(settings, msg.settings);
      if (settings.enabled === false) stopActiveVideoDub();
      sendResponse({ ok: true });
    }
  });

  // Dùng Throttle (không bị đói timer khi DOM video cập nhật liên tục) + bắt sự kiện play ở capture phase
  let scanScheduled = false;
  const scheduleScan = () => {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      scanPage();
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
  setInterval(scanPage, 1200);
  scanPage();
})();
