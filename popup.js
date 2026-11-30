/* popup.js - ViệtVoice AI v2.2 (Popup điều khiển nhanh tối giản) */
(() => {
  'use strict';

  const DEFAULTS = {
    enabled: true,
    voice: 'vieneu_local',
    vieneuLocalUrl: 'http://127.0.0.1:18765',
    vieneuLocalVoice: '',
    speechRate: 1.0,
    duckPercent: 15,
    dubVolume: 100,
    showOverlay: true
  };

  const AVATAR_COLORS = [
    'linear-gradient(135deg,#f43f5e,#e53935)',
    'linear-gradient(135deg,#6366f1,#4f46e5)',
    'linear-gradient(135deg,#ec4899,#db2777)',
    'linear-gradient(135deg,#0ea5e9,#0284c7)',
    'linear-gradient(135deg,#f59e0b,#d97706)',
    'linear-gradient(135deg,#8b5cf6,#7c3aed)'
  ];

  const $ = (id) => document.getElementById(id);
  const els = {
    enabled: $('enabled'),
    statusDot: $('statusDot'),
    statusTitle: $('statusTitle'),
    voicePill: $('voicePill'),
    progressBar: $('progressBar'),
    statusLeft: $('statusLeft'),
    statusRight: $('statusRight'),
    statusErr: $('statusErr'),
    segVieneu: $('segVieneu'),
    segGoogle: $('segGoogle'),
    localWrap: $('localWrap'),
    voiceAvatar: $('voiceAvatar'),
    voiceName: $('voiceName'),
    voiceDesc: $('voiceDesc'),
    vlVoice: $('vieneuLocalVoice'),
    srvDot: $('srvDot'),
    srvText: $('srvText'),
    btnStart: $('btnStartServer'),
    btnStop: $('btnStopServer'),
    btnInstall: $('btnInstallServer'),
    installHint: $('installHint'),
    hwWarnHint: $('hwWarnHint'),
    audioPanel: $('audioPanel'),
    panelToggle: $('panelToggle'),
    speechRate: $('speechRate'),
    rateVal: $('rateVal'),
    duckPercent: $('duckPercent'),
    duckVal: $('duckVal'),
    dubVolume: $('dubVolume'),
    dubVal: $('dubVal'),
    showOverlay: $('showOverlay'),
    btnReload: $('btnReloadSubs'),
    btnSettings: $('btnOpenSettings')
  };

  let state = { ...DEFAULTS };
  let localVoices = [];
  let pollTimer = null;

  function initials(name) {
    const clean = String(name || 'VN').replace(/[⭐•—\-]/g, ' ').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (!parts.length) return 'VN';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function colorFor(name) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
  }

  function parseVoiceLabel(v) {
    const id = (v && v.id) || '';
    const raw = String((v && v.name) || id).replace(/^⭐\s*/, '').trim();
    const parts = raw.split(/\s*[—\-]\s*/);
    const title = (parts[0] || id || 'Mặc định').trim();
    const desc = parts.slice(1).join(' · ').trim() || 'Giọng tiếng Việt • 48kHz';
    return { id, title, desc };
  }

  function paintRange(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const val = Number(input.value) || 0;
    const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
    input.style.background = `linear-gradient(to right, #e53935 ${pct}%, #e5e7eb ${pct}%)`;
  }

  async function activeSupportedTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (
        tab &&
        tab.id != null &&
        /^https?:\/\/([^/]+\.)?(youtube\.com|x\.com|twitter\.com|zhihu\.com|xiaohongshu\.com|rednote\.com|douyin\.com)\//i.test(tab.url || '')
      ) {
        return tab;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  async function patchSettings(patch) {
    Object.assign(state, patch);
    await chrome.storage.local.set(patch);
    const tab = await activeSupportedTab();
    if (tab) {
      chrome.tabs.sendMessage(tab.id, { type: 'SETTINGS_UPDATED', settings: patch }).catch(() => {});
    }
  }

  function renderVoiceUI() {
    const isLocal = state.voice !== 'google_tts';
    els.segVieneu.classList.toggle('active', isLocal);
    els.segGoogle.classList.toggle('active', !isLocal);
    els.localWrap.hidden = !isLocal;

    if (!isLocal) {
      els.voicePill.textContent = '✦ Google TTS';
      return;
    }

    const found = localVoices.find((v) => v.id === state.vieneuLocalVoice);
    const info = found
      ? parseVoiceLabel(found)
      : {
          title: state.vieneuLocalVoice || 'Mặc định của server',
          desc: localVoices.length ? `${localVoices.length} giọng VieNeu • 48kHz` : 'VieNeu Local • GPU'
        };
    els.voiceAvatar.textContent = initials(info.title);
    els.voiceAvatar.style.background = colorFor(info.title);
    els.voiceName.textContent = info.title;
    els.voiceDesc.textContent = info.desc;
    els.voicePill.textContent = '✦ VieNeu · ' + info.title;
  }

  function fillLocalVoices(list) {
    localVoices = Array.isArray(list) ? list : [];
    els.vlVoice.textContent = '';
    els.vlVoice.add(new Option('Mặc định của server', ''));
    for (const v of localVoices) {
      if (v && v.id) {
        const info = parseVoiceLabel(v);
        els.vlVoice.add(new Option(`${info.title} (${info.desc})`, v.id));
      }
    }
    if (state.vieneuLocalVoice && !localVoices.some((v) => v.id === state.vieneuLocalVoice)) {
      els.vlVoice.add(new Option(state.vieneuLocalVoice, state.vieneuLocalVoice));
    }
    els.vlVoice.value = state.vieneuLocalVoice || '';
    renderVoiceUI();
  }

  function setServerUI(mode, text) {
    const running = mode === 'ready' || mode === 'loading';
    const needInstall = mode === 'uninstalled';
    els.btnStart.hidden = running || needInstall;
    els.btnStop.hidden = !running;
    if (els.btnInstall) els.btnInstall.hidden = !needInstall;
    if (els.installHint) els.installHint.hidden = !needInstall;
    els.srvDot.className = 'dot' + (mode === 'ready' ? ' ok' : mode === 'loading' ? ' live' : '');
    els.srvText.textContent = text;
  }

  function stopPoll() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  async function checkServer() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'VIENEU_LOCAL_VOICES', url: state.vieneuLocalUrl });
      if (r && r.ok) {
        fillLocalVoices(r.voices || []);
        if (els.hwWarnHint) {
          els.hwWarnHint.hidden = !r.hwWarning;
          if (r.hwWarning) els.hwWarnHint.textContent = '⚠ ' + r.hwWarning;
        }
        if (r.ready) {
          stopPoll();
          const baseHw = (r.gpu || r.device || 'CPU').replace(/^NVIDIA GeForce\s+/i, '');
          const hw = r.vramGb ? `${baseHw} (${r.vramGb}GB)` : baseHw.toUpperCase();
          setServerUI('ready', `${hw} • ${(r.voices || []).length} giọng`);
          return 'ready';
        }
        if (r.loading) {
          setServerUI('loading', 'Đang nạp model lên GPU…');
          return 'loading';
        }
        setServerUI('offline', r.error ? 'Lỗi: ' + r.error : 'Server chưa sẵn sàng');
        return 'error';
      }
      // Kiểm tra xem Native Host đã được cài trên máy này chưa
      const nh = await chrome.runtime.sendMessage({
        type: 'VIENEU_LOCAL_CONTROL',
        action: 'status',
        url: state.vieneuLocalUrl
      }).catch(() => null);
      if (nh && nh.ok && nh.running && nh.url && nh.url !== state.vieneuLocalUrl) {
        state.vieneuLocalUrl = nh.url;
        await patchSettings({ vieneuLocalUrl: nh.url });
        return checkServer();
      }
      if (nh && nh.code === 'NATIVE_ERR') {
        setServerUI('uninstalled', 'Chưa cài VieNeu Local trên máy');
        return 'uninstalled';
      }
      setServerUI('offline', 'Server đang tắt (0 MB GPU)');
      return 'offline';
    } catch (e) {
      setServerUI('offline', 'Server đang tắt (0 MB GPU)');
      return 'offline';
    }
  }

  async function refreshVideoStatus() {
    const tab = await activeSupportedTab();
    els.statusErr.hidden = true;
    if (!tab) {
      els.statusDot.className = 'dot';
      els.statusTitle.textContent = state.enabled ? 'Chờ YouTube / X / Douyin / XHS' : 'Đang tắt';
      els.progressBar.style.width = '0%';
      els.statusLeft.textContent = 'Mở YouTube, X, Douyin, RedNote hoặc Zhihu';
      els.statusRight.textContent = 'Sẵn sàng';
      return;
    }
    const urlStr = tab.url || '';
    const isX = /^https?:\/\/([^/]+\.)?(x\.com|twitter\.com)\//i.test(urlStr);
    const isDouyin = /^https?:\/\/([^/]+\.)?douyin\.com\//i.test(urlStr);
    const isZhihu = /^https?:\/\/([^/]+\.)?zhihu\.com\//i.test(urlStr);
    const isXhs = /^https?:\/\/([^/]+\.)?(xiaohongshu|rednote)\.com\//i.test(urlStr);
    const isArticleSite = isZhihu || isXhs;
    try {
      const st = await chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' });
      if (!state.enabled && !isX && !isDouyin && !isArticleSite) {
        els.statusDot.className = 'dot';
        els.statusTitle.textContent = 'Thuyết minh đang tắt';
        els.progressBar.style.width = '0%';
        els.statusLeft.textContent = 'Bật công tắc góc trên để bắt đầu';
        els.statusRight.textContent = '';
        return;
      }
      if (isArticleSite) {
        const siteLabel = isZhihu ? 'Zhihu' : 'RedNote / XHS';
        els.statusDot.className = 'dot ok';
        els.statusTitle.textContent = st && st.speaking ? `Đang đọc bài ${siteLabel}` : `Đang hoạt động trên ${siteLabel}`;
        els.progressBar.style.width = '100%';
        els.statusLeft.textContent = isXhs ? 'Bấm ✦ Dịch bài hoặc 🎙 trên video' : 'Bấm ✦ Dịch bài hoặc 🔊 Đọc trên trang';
        els.statusRight.textContent = `${siteLabel} · AI`;
        return;
      }
      if (isDouyin && (!st || !st.active)) {
        els.statusDot.className = 'dot ok';
        els.statusTitle.textContent = 'Douyin (Thử nghiệm Beta)';
        els.progressBar.style.width = '0%';
        els.statusLeft.textContent = 'Chế độ thủ công: bấm 🎙 trên video để thử';
        els.statusRight.textContent = 'Beta · Whisper ZH';
        return;
      }
      if (st && st.awaiting) {
        els.statusDot.className = 'dot live';
        els.statusTitle.textContent = 'Chờ phụ đề CC…';
        els.progressBar.style.width = '12%';
        els.statusLeft.textContent = 'Hãy bật nút CC trên trình phát';
        els.statusRight.textContent = 'Tự động bắt phụ đề';
        return;
      }
      if (!st || !st.active) {
        els.statusDot.className = isX ? 'dot ok' : 'dot';
        els.statusTitle.textContent = isX ? 'Đang hoạt động trên X' : 'Đang tìm phụ đề…';
        els.progressBar.style.width = '0%';
        els.statusLeft.textContent = isX
          ? 'Bấm ✦ Dịch dưới bài hoặc 🎙 trên video'
          : 'Chưa có phụ đề cho video này';
        els.statusRight.textContent = isX ? 'X · Whisper GPU' : '';
        return;
      }
      const total = st.total || 0;
      const trans = st.translated || 0;
      const spoken = st.spoken || 0;
      const pct = total ? Math.round((trans / total) * 100) : 0;
      els.progressBar.style.width = pct + '%';

      if (trans < total && !st.halted) {
        els.statusDot.className = 'dot live';
        els.statusTitle.textContent = `Đang dịch… (${trans}/${total})`;
      } else {
        els.statusDot.className = 'dot ok';
        els.statusTitle.textContent = st.speaking ? `Đang thuyết minh (${trans}/${total})` : `Sẵn sàng (${trans}/${total})`;
      }
      els.statusLeft.textContent = `Đã đọc ${spoken} · Đã dịch ${trans}/${total} câu`;
      els.statusRight.textContent = st.domain || (st.termCount ? `${st.termCount} thuật ngữ` : 'Tự động');

      const errs = [st.errTrans, st.errTts].filter(Boolean);
      if (errs.length) {
        els.statusErr.textContent = '⚠ ' + errs[0];
        els.statusErr.hidden = false;
      }
    } catch (e) {
      els.statusDot.className = 'dot';
      els.statusTitle.textContent = isX ? 'Hãy tải lại trang X' : 'Hãy tải lại trang YouTube';
      els.progressBar.style.width = '0%';
      els.statusLeft.textContent = 'Nhấn Ctrl + F5 để kích hoạt tiện ích';
      els.statusRight.textContent = '';
    }
  }

  /* ---- Events ---- */
  els.enabled.addEventListener('change', async () => {
    await patchSettings({ enabled: els.enabled.checked });
    setTimeout(refreshVideoStatus, 400);
  });

  for (const btn of [els.segVieneu, els.segGoogle]) {
    btn.addEventListener('click', async () => {
      const voice = btn.dataset.voice;
      if (voice === state.voice) return;
      await patchSettings({ voice });
      renderVoiceUI();
      if (voice === 'vieneu_local') checkServer();
    });
  }

  els.vlVoice.addEventListener('change', async () => {
    await patchSettings({ vieneuLocalVoice: els.vlVoice.value || '' });
    renderVoiceUI();
  });

  els.btnStart.addEventListener('click', async () => {
    stopPoll();
    els.btnStart.disabled = true;
    setServerUI('loading', 'Đang khởi động server…');
    try {
      const r = await chrome.runtime.sendMessage({
        type: 'VIENEU_LOCAL_CONTROL',
        action: 'start',
        url: state.vieneuLocalUrl
      });
      if (!r || !r.ok) {
        if (r && r.code === 'NATIVE_ERR') {
          setServerUI('uninstalled', 'Chưa cài VieNeu Local trên máy');
        } else {
          setServerUI('offline', (r && r.message) || 'Không bật được server');
        }
        return;
      }
      if (r.url && r.url !== state.vieneuLocalUrl) {
        await patchSettings({ vieneuLocalUrl: r.url });
      }
      let tries = 0;
      pollTimer = setInterval(async () => {
        tries++;
        const st = await checkServer();
        if (st === 'ready' || st === 'error' || tries >= 30) stopPoll();
      }, 1500);
    } finally {
      els.btnStart.disabled = false;
    }
  });

  els.btnStop.addEventListener('click', async () => {
    stopPoll();
    els.btnStop.disabled = true;
    setServerUI('loading', 'Đang tắt server…');
    try {
      const r = await chrome.runtime.sendMessage({
        type: 'VIENEU_LOCAL_CONTROL',
        action: 'stop',
        url: state.vieneuLocalUrl
      });
      if (r && r.ok) setServerUI('offline', 'Đã tắt (0 MB GPU)');
      else setServerUI('ready', (r && r.message) || 'Không tắt được');
    } finally {
      els.btnStop.disabled = false;
    }
  });

  if (els.btnInstall) {
    els.btnInstall.addEventListener('click', () => {
      if (window.VietVoiceInstaller) {
        window.VietVoiceInstaller.downloadSetupBat();
        els.srvText.textContent = 'Đã tải CaiDat-VieNeu-Local.bat!';
        if (els.installHint) {
          els.installHint.innerHTML = '✓ Đã tải <b>CaiDat-VieNeu-Local.bat</b> về thư mục Downloads. Hãy <b>click đúp file đó</b> để tự động cài đặt &amp; kết nối!';
        }
      }
    });
  }

  els.panelToggle.addEventListener('click', () => {
    els.audioPanel.classList.toggle('collapsed');
  });

  els.speechRate.addEventListener('input', () => {
    const v = Number(els.speechRate.value);
    els.rateVal.textContent = v.toFixed(2) + '×';
    paintRange(els.speechRate);
  });
  els.speechRate.addEventListener('change', () => {
    patchSettings({ speechRate: Number(els.speechRate.value) });
  });

  els.duckPercent.addEventListener('input', () => {
    els.duckVal.textContent = els.duckPercent.value + '%';
    paintRange(els.duckPercent);
  });
  els.duckPercent.addEventListener('change', () => {
    patchSettings({ duckPercent: Number(els.duckPercent.value) });
  });

  els.dubVolume.addEventListener('input', () => {
    els.dubVal.textContent = els.dubVolume.value + '%';
    paintRange(els.dubVolume);
  });
  els.dubVolume.addEventListener('change', () => {
    patchSettings({ dubVolume: Number(els.dubVolume.value) });
  });

  els.showOverlay.addEventListener('change', () => {
    patchSettings({ showOverlay: els.showOverlay.checked });
  });

  els.btnReload.addEventListener('click', async () => {
    const tab = await activeSupportedTab();
    if (!tab) return;
    els.btnReload.textContent = '↻ Đang tải lại…';
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'RELOAD_SUBS' });
    } catch (e) { /* ignore */ }
    setTimeout(() => {
      els.btnReload.textContent = '↻ Tải lại phụ đề';
      refreshVideoStatus();
    }, 800);
  });

  els.btnSettings.addEventListener('click', () => {
    if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
    else window.open(chrome.runtime.getURL('options.html'));
  });

  async function init() {
    const loaded = await chrome.storage.local.get(DEFAULTS);
    state = {
      ...DEFAULTS,
      ...loaded,
      voice: loaded.voice === 'google_tts' ? 'google_tts' : 'vieneu_local'
    };
    els.enabled.checked = !!state.enabled;
    els.speechRate.value = state.speechRate;
    els.rateVal.textContent = Number(state.speechRate).toFixed(2) + '×';
    paintRange(els.speechRate);

    els.duckPercent.value = state.duckPercent;
    els.duckVal.textContent = state.duckPercent + '%';
    paintRange(els.duckPercent);

    els.dubVolume.value = state.dubVolume;
    els.dubVal.textContent = state.dubVolume + '%';
    paintRange(els.dubVolume);

    els.showOverlay.checked = !!state.showOverlay;
    renderVoiceUI();
    refreshVideoStatus();
    if (state.voice === 'vieneu_local') checkServer();
    setInterval(refreshVideoStatus, 2500);
  }

  init();
})();
