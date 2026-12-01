/**
 * whisper-dub.js - Lõi thuyết minh Whisper GPU + VieNeu Local dùng chung cho
 * X (Twitter), Xiaohongshu / RedNote và Douyin (KHÔNG nạp trên YouTube).
 * - Tìm cue O(1) cursor + O(log N) nhị phân
 * - Memoize phụ đề nổi (0 DOM write dư trong vòng tick)
 * - Khóa âm lượng gốc 2 lớp + dọn RAM âm thanh ngay sau khi đọc xong
 * - Event-driven observer (0 setInterval quét DOM khi nhàn rỗi)
 */
(() => {
  'use strict';
  if (window.VietVoiceWhisper) return;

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

  function b64ToBlobUrl(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
  }

  async function synthesizeText(text, settings) {
    if (!settings || settings.voice !== 'google_tts') {
      const r = await sendBg({ type: 'VIENEU_LOCAL_TTS', text });
      if (r && r.ok && r.dataUrl) return { url: r.dataUrl, isDataUrl: true, provider: 'vieneu_local' };
    }
    const g = await sendBg({ type: 'GOOGLE_TTS', text });
    if (g && g.ok && g.base64) return { url: b64ToBlobUrl(g.base64, g.mime), isDataUrl: false, provider: 'google' };
    throw new Error((g && g.message) || 'Không tạo được giọng đọc');
  }

  /** Tìm chỉ số cue tại thời điểm t: O(1) fast-path theo con trỏ + O(log N) nhị phân */
  function findCueIdx(cues, t, hintIdx = 0) {
    const len = cues.length;
    if (!len) return { cur: -1, next: 0, hint: 0 };
    if (hintIdx >= 0 && hintIdx < len) {
      const h = cues[hintIdx];
      if (t >= h.start && t <= h.end + 0.25) return { cur: hintIdx, next: hintIdx + 1, hint: hintIdx };
      const nxt = hintIdx + 1 < len ? cues[hintIdx + 1] : null;
      if (t > h.end + 0.25 && (!nxt || t < nxt.start)) return { cur: -1, next: hintIdx + 1, hint: hintIdx };
      if (nxt && t >= nxt.start && t <= nxt.end + 0.25) return { cur: hintIdx + 1, next: hintIdx + 2, hint: hintIdx + 1 };
    }
    let lo = 0, hi = len - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const cur = ans >= 0 && t <= cues[ans].end + 0.25 ? ans : -1;
    return { cur, next: ans + 1, hint: ans >= 0 ? ans : 0 };
  }

  /** Observer thuần sự kiện (0 setInterval nhàn rỗi) */
  function observeSpaDom(onScan, onVideo) {
    let scheduled = false;
    const trigger = () => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        try { onScan(); } catch (e) { /* ignore */ }
      }, 240);
    };
    const obs = new MutationObserver(trigger);
    obs.observe(document.documentElement, { childList: true, subtree: true });
    if (onVideo) {
      const handleVid = (e) => { if (e.target && e.target.tagName === 'VIDEO') onVideo(e.target); };
      document.addEventListener('play', handleVid, true);
      document.addEventListener('loadedmetadata', handleVid, true);
    }
    window.addEventListener('popstate', trigger);
    window.addEventListener('hashchange', trigger);
    onScan();
    return { trigger, obs };
  }

  function createVideoDubController(cfg) {
    let activeDub = null;

    function stop() {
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
        d.btn.textContent = cfg.defaultLabel;
      }
    }

    async function start(videoEl, btn, subEl, mediaUrl, extra) {
      if (activeDub && activeDub.video === videoEl) {
        stop();
        return;
      }
      stop();
      if (cfg.onBeforeStart) cfg.onBeforeStart();

      const dub = {
        video: videoEl,
        btn,
        subEl,
        startHref: location.href,
        startSrc: videoEl.currentSrc || videoEl.src || '',
        cues: [],
        translatedCount: 0,
        hintIdx: 0,
        lastSubKey: '',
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
        const req = { type: 'VIENEU_LOCAL_TRANSCRIBE', url: mediaUrl };
        if (cfg.language) req.language = cfg.language;
        if (cfg.referer) req.referer = cfg.referer;
        const tr = await sendBg(req);
        if (activeDub !== dub) return;
        if (!tr || !tr.ok || !Array.isArray(tr.cues) || !tr.cues.length) {
          throw new Error((tr && tr.message) || 'Không nhận diện được lời nói (kiểm tra VieNeu Local Server)');
        }

        const cues = tr.cues.map((c) => ({ start: c.start, end: c.end, text: c.text, vi: null }));
        dub.cues = cues;
        const needTrans = cfg.alwaysTranslate || !/^vi/i.test(tr.language || '');

        if (!needTrans) {
          cues.forEach((c) => { c.vi = c.text; });
          dub.translatedCount = cues.length;
        } else {
          const vidKey = cfg.makeVideoId(videoEl, mediaUrl, cues.length, extra);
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
              videoId: vidKey,
              trackKey: cfg.trackKey || 'whisper',
              cueCount: cues.length,
              items
            });
            if (activeDub !== dub) return;
            if (!r || !r.ok) throw new Error((r && r.message) || 'Lỗi dịch phụ đề AI');
            for (const [k, v] of Object.entries(r.translations || {})) {
              const c = cues[Number(k)];
              if (c && typeof v === 'string') {
                if (!c.vi) dub.translatedCount++;
                c.vi = v;
              }
            }
          };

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

        btn.classList.remove('loading');
        btn.classList.add('active');
        btn.textContent = '⏹ Dừng thuyết minh';

        const lockVol = () => {
          if (activeDub !== dub || dub.fading) return;
          const s = cfg.getSettings();
          const t = clamp(Number(s.duckPercent) / 100, 0, 1);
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
          dub.hintIdx = 0;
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
          const p = synthesizeText(c.vi, cfg.getSettings());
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
            const s = cfg.getSettings();
            const a = new Audio(info.url);
            a.preservesPitch = true;
            a.volume = clamp(Number(s.dubVolume) / 100, 0, 1);
            const baseRate = clamp(Number(s.speechRate) || 1.0, 0.8, 1.5);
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
          if (activeDub !== dub || !videoEl.isConnected || (cfg.shouldStop && cfg.shouldStop(dub))) {
            stop();
            return;
          }
          lockVol();
          const s = cfg.getSettings();
          const t = videoEl.currentTime;
          const pos = findCueIdx(dub.cues, t, dub.hintIdx);
          dub.hintIdx = pos.hint;
          const cur = pos.cur;

          if (s.showOverlay && cur >= 0 && dub.cues[cur].vi) {
            const vi = dub.cues[cur].vi;
            const sz = Math.round(clamp((videoEl.clientWidth || 480) * 0.028, 12, 26));
            const key = sz + '|' + vi;
            if (key !== dub.lastSubKey) {
              dub.lastSubKey = key;
              subEl.textContent = vi;
              subEl.style.fontSize = sz + 'px';
            }
            if (subEl.hidden) subEl.hidden = false;
          } else if (!subEl.hidden) {
            subEl.hidden = true;
            dub.lastSubKey = '';
          }

          const base = cur >= 0 ? cur : pos.next;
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
          stop();
          btn.textContent = '⚠ ' + String((err && err.message) || err).slice(0, 42);
          setTimeout(() => { btn.textContent = cfg.defaultLabel; }, 4000);
        }
      }
    }

    return {
      start,
      stop,
      getActive: () => activeDub
    };
  }

  window.VietVoiceWhisper = {
    clamp,
    sendBg,
    b64ToBlobUrl,
    synthesizeText,
    findCueIdx,
    observeSpaDom,
    createVideoDubController
  };
})();
