/* options.js - Trang Cài đặt đầy đủ cho ViệtVoice AI v2.2 */
(() => {
  'use strict';

  const PROVIDERS = {
    rexapf: {
      name: 'RexAPF',
      baseUrl: 'https://rexapf.com/v1',
      keyPlaceholder: 'sk-...',
      keyUrl: 'https://rexapf.com',
      models: [
        'deepseek-v4.1-flash',
        'gpt-6-luna',
        'claude-haiku-5-5',
        'glm-5.3-flash',
        'gemini-2.5-flash'
      ]
    },
    deepseek: {
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      keyPlaceholder: 'sk-...',
      keyUrl: 'https://platform.deepseek.com/api_keys',
      models: ['deepseek-chat', 'deepseek-reasoner']
    },
    openai: {
      name: 'ChatGPT (OpenAI)',
      baseUrl: 'https://api.openai.com/v1',
      keyPlaceholder: 'sk-proj-...',
      keyUrl: 'https://platform.openai.com/api-keys',
      models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o']
    }
  };

  function detectProviderFromUrl(url) {
    const u = String(url || '').toLowerCase();
    if (u.includes('deepseek.com')) return 'deepseek';
    if (u.includes('openai.com')) return 'openai';
    return 'rexapf';
  }

  const DEFAULTS = {
    enabled: true,
    aiProvider: '',
    providerConfigs: {},
    baseUrl: 'https://rexapf.com/v1',
    apiKey: '',
    model: 'deepseek-v4.1-flash',
    cachedModels: [],
    voice: 'vieneu_local',
    vieneuLocalUrl: 'http://127.0.0.1:18765',
    vieneuLocalVoice: '',
    speechRate: 1.0,
    duckPercent: 15,
    dubVolume: 100,
    subSize: 26,
    showOverlay: true,
    subBilingual: false,
    cachePolicy: 'session'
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
    provRexapf: $('provRexapf'),
    provDeepseek: $('provDeepseek'),
    provOpenai: $('provOpenai'),
    apiCardTitle: $('apiCardTitle'),
    apiKeyLink: $('apiKeyLink'),
    baseUrl: $('baseUrl'),
    apiKey: $('apiKey'),
    toggleKey: $('toggleKey'),
    modelSelect: $('modelSelect'),
    refreshModels: $('refreshModels'),
    modelStatus: $('modelStatus'),
    testApi: $('testApi'),
    apiTestMsg: $('apiTestMsg'),

    cardLocal: $('cardLocal'),
    cardGoogle: $('cardGoogle'),
    localServerCard: $('localServerCard'),
    voiceGridCard: $('voiceGridCard'),
    vlUrl: $('vieneuLocalUrl'),
    btnStartSrv: $('btnStartSrv'),
    btnStopSrv: $('btnStopSrv'),
    btnCheckSrv: $('btnCheckSrv'),
    btnDownloadSetup: $('btnDownloadSetup'),
    btnInstallNow: $('btnInstallNow'),
    setupBanner: $('setupBanner'),
    hwWarnBanner: $('hwWarnBanner'),
    srvStatusHint: $('srvStatusHint'),
    statState: $('statState'),
    statGpu: $('statGpu'),
    statCount: $('statCount'),
    voiceCountLabel: $('voiceCountLabel'),
    filterPills: $('filterPills'),
    voiceSearch: $('voiceSearch'),
    btnReloadVoices: $('btnReloadVoices'),
    voiceGrid: $('voiceGrid'),

    advRate: $('advRate'),
    advRateVal: $('advRateVal'),
    advDuck: $('advDuck'),
    advDuckVal: $('advDuckVal'),
    advDub: $('advDub'),
    advDubVal: $('advDubVal'),
    advSize: $('advSize'),
    advSizeVal: $('advSizeVal'),
    advShowOverlay: $('advShowOverlay'),
    advBilingual: $('advBilingual'),
    cachePolicy: $('cachePolicy'),
    btnClearCache: $('btnClearCache'),
    cacheInfo: $('cacheInfo'),

    saveNote: $('saveNote'),
    btnTestSample: $('btnTestSample'),
    btnSave: $('btnSave')
  };

  let state = { ...DEFAULTS };
  let localVoices = [];
  let activeFilter = 'all';
  let pollTimer = null;
  let currentAudio = null;

  /* ---- Helpers ---- */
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

  function parseVoice(v) {
    const id = (v && v.id) || '';
    const raw = String((v && v.name) || id).replace(/^⭐\s*/, '').trim();
    const parts = raw.split(/\s*[—\-]\s*/);
    const title = (parts[0] || id).trim();
    const desc = parts.slice(1).join(' · ').trim() || 'Giọng tiếng Việt • 48kHz';
    const low = (title + ' ' + desc).toLowerCase();
    return { id, title, desc, low };
  }

  function paintRange(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const val = Number(input.value) || 0;
    const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
    input.style.background = `linear-gradient(to right, #e53935 ${pct}%, #e5e7eb ${pct}%)`;
  }

  function setNote(text, type = '') {
    els.saveNote.textContent = text;
    els.saveNote.className = 'save-note' + (type ? ' ' + type : '');
  }

  function stopSampleAudio() {
    if (currentAudio) {
      try { currentAudio.pause(); } catch (e) { /* ignore */ }
      currentAudio = null;
    }
  }

  /* ---- Sidebar Tabs ---- */
  const navBtns = Array.from(document.querySelectorAll('.nav-item'));
  const pages = {
    ai: $('tab-ai'),
    voice: $('tab-voice'),
    advanced: $('tab-advanced'),
    about: $('tab-about')
  };
  function openTab(key) {
    for (const b of navBtns) b.classList.toggle('active', b.dataset.tab === key);
    for (const [k, el] of Object.entries(pages)) el.hidden = k !== key;
    if (key === 'voice') checkServer();
    if (key === 'advanced') refreshCacheInfo();
  }
  navBtns.forEach((b) => b.addEventListener('click', () => openTab(b.dataset.tab)));

  /* ---- Models & AI Providers ---- */
  let currentProvider = 'rexapf';
  let providerConfigs = {};

  function getProviderPreset(id) {
    return PROVIDERS[id] || PROVIDERS.rexapf;
  }

  function fillModels(list, selected, providerId = currentProvider) {
    const preset = getProviderPreset(providerId);
    const base = Array.isArray(list) && list.length ? list.slice() : preset.models.slice();
    const cur = (selected || preset.models[0]).trim();
    if (cur && !base.includes(cur)) base.unshift(cur);
    els.modelSelect.textContent = '';
    for (const id of base) els.modelSelect.add(new Option(id, id));
    els.modelSelect.value = cur || base[0];
  }

  function stashCurrentProviderFields() {
    const cleanKey = (v) => String(v || '').replace(/[^\x21-\x7E]/g, '').trim();
    const prev = providerConfigs[currentProvider] || {};
    providerConfigs[currentProvider] = {
      ...prev,
      baseUrl: els.baseUrl.value.trim().replace(/\/+$/, '') || getProviderPreset(currentProvider).baseUrl,
      apiKey: cleanKey(els.apiKey.value),
      model: els.modelSelect.value.trim() || getProviderPreset(currentProvider).models[0]
    };
  }

  function selectProvider(id, { stashPrev = true } = {}) {
    if (!PROVIDERS[id]) id = 'rexapf';
    if (stashPrev) stashCurrentProviderFields();
    currentProvider = id;
    const preset = getProviderPreset(id);
    const saved = providerConfigs[id] || {};

    [els.provRexapf, els.provDeepseek, els.provOpenai].forEach((c) => {
      if (c) c.classList.toggle('active', c.dataset.provider === id);
    });
    if (els.apiCardTitle) els.apiCardTitle.textContent = 'Kết nối ' + preset.name;
    if (els.apiKeyLink) {
      els.apiKeyLink.href = preset.keyUrl;
      els.apiKeyLink.textContent = `Lấy API key ${preset.name} ↗`;
    }
    els.baseUrl.value = saved.baseUrl || preset.baseUrl;
    els.baseUrl.placeholder = preset.baseUrl;
    els.apiKey.value = saved.apiKey || '';
    els.apiKey.placeholder = preset.keyPlaceholder;
    fillModels(saved.cachedModels, saved.model || preset.models[0], id);
    els.modelStatus.textContent = Array.isArray(saved.cachedModels) && saved.cachedModels.length
      ? `Đã lưu ${saved.cachedModels.length} mô hình`
      : '';
    els.modelStatus.className = 'hint';
  }

  async function fetchModels() {
    const preset = getProviderPreset(currentProvider);
    const baseUrl = els.baseUrl.value.trim().replace(/\/+$/, '') || preset.baseUrl;
    const apiKey = els.apiKey.value.trim();
    if (!apiKey) {
      els.modelStatus.textContent = '✗ Hãy nhập API Key trước.';
      els.modelStatus.className = 'hint err';
      return;
    }
    els.refreshModels.disabled = true;
    els.modelStatus.textContent = 'Đang tải danh sách model…';
    els.modelStatus.className = 'hint';
    try {
      const r = await chrome.runtime.sendMessage({ type: 'FETCH_MODELS', baseUrl, apiKey });
      if (r && r.ok && Array.isArray(r.models)) {
        fillModels(r.models, els.modelSelect.value, currentProvider);
        providerConfigs[currentProvider] = {
          ...(providerConfigs[currentProvider] || {}),
          cachedModels: r.models
        };
        await chrome.storage.local.set({ cachedModels: r.models, providerConfigs });
        els.modelStatus.textContent = `✓ Đã tải ${r.models.length} mô hình`;
        els.modelStatus.className = 'hint ok';
      } else {
        els.modelStatus.textContent = (r && r.message) || 'Dùng danh sách model có sẵn.';
        els.modelStatus.className = 'hint';
      }
    } catch (e) {
      els.modelStatus.textContent = '✗ ' + e.message;
      els.modelStatus.className = 'hint err';
    } finally {
      els.refreshModels.disabled = false;
    }
  }

  /* ---- Voice Source & Grid ---- */
  function syncVoiceSourceUI() {
    const isLocal = state.voice !== 'google_tts';
    els.cardLocal.classList.toggle('active', isLocal);
    els.cardGoogle.classList.toggle('active', !isLocal);
    els.localServerCard.hidden = !isLocal;
    els.voiceGridCard.hidden = !isLocal;
  }

  function matchesFilter(v) {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'bắc') return v.low.includes('bắc');
    if (activeFilter === 'trung') return v.low.includes('trung');
    if (activeFilter === 'nam_mien') return /·\s*nam\b|miền nam/i.test(v.desc);
    if (activeFilter === 'nữ') return /\bnữ\b/i.test(v.desc);
    if (activeFilter === 'nam_gioi') return /^nam\b|·\s*nam\s*·/i.test(v.desc) && !/\bnữ\b/i.test(v.desc);
    return true;
  }

  function renderVoiceGrid() {
    const q = els.voiceSearch.value.trim().toLowerCase();
    const parsed = localVoices.map(parseVoice);
    els.voiceCountLabel.textContent = `${parsed.length} giọng`;

    const filtered = parsed.filter((v) => matchesFilter(v) && (!q || v.low.includes(q)));
    els.voiceGrid.textContent = '';

    if (!parsed.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-grid';
      empty.textContent = 'Bấm "▶ Bật Server" ở trên để tải danh sách 25 giọng VieNeu Local.';
      els.voiceGrid.appendChild(empty);
      return;
    }

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-grid';
      empty.textContent = 'Không tìm thấy giọng nào khớp bộ lọc hiện tại.';
      els.voiceGrid.appendChild(empty);
      return;
    }

    for (const v of filtered) {
      const card = document.createElement('div');
      card.className = 'v-card' + (state.vieneuLocalVoice === v.id ? ' active' : '');

      const av = document.createElement('div');
      av.className = 'v-avatar';
      av.style.background = colorFor(v.title);
      av.textContent = initials(v.title);

      const meta = document.createElement('div');
      meta.className = 'v-meta';
      const b = document.createElement('b');
      b.textContent = v.title;
      const sm = document.createElement('small');
      sm.textContent = v.desc;
      meta.appendChild(b);
      meta.appendChild(sm);

      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'v-play';
      play.title = 'Nghe thử giọng ' + v.title;
      play.textContent = '▶';
      play.addEventListener('click', (e) => {
        e.stopPropagation();
        playSample(v.id, play);
      });

      card.addEventListener('click', () => {
        state.vieneuLocalVoice = v.id;
        renderVoiceGrid();
        setNote(`Đã chọn giọng "${v.title}" — bấm "Lưu thay đổi" để áp dụng`);
      });

      card.appendChild(av);
      card.appendChild(meta);
      card.appendChild(play);
      els.voiceGrid.appendChild(card);
    }
  }

  async function playSample(voiceId, btnEl) {
    stopSampleAudio();
    const text = 'Xin chào, đây là giọng đọc thử tiếng Việt của ViệtVoice AI.';
    const origTxt = btnEl ? btnEl.textContent : '';
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = '…'; }
    try {
      if (state.voice === 'vieneu_local') {
        const url = els.vlUrl.value.trim().replace(/\/+$/, '') || DEFAULTS.vieneuLocalUrl;
        const r = await chrome.runtime.sendMessage({
          type: 'VIENEU_LOCAL_TTS',
          text,
          voice: voiceId != null ? voiceId : state.vieneuLocalVoice,
          url
        });
        if (r && r.ok && r.dataUrl) {
          currentAudio = new Audio(r.dataUrl);
          currentAudio.volume = Math.max(0, Math.min(1, Number(els.advDub.value) / 100));
          currentAudio.playbackRate = Number(els.advRate.value) || 1;
          await currentAudio.play();
          setNote('✓ Đang phát giọng mẫu VieNeu Local', 'ok');
          return;
        }
        setNote('✗ ' + ((r && r.message) || 'Chưa bật VieNeu Local Server'), 'err');
      } else {
        const g = await chrome.runtime.sendMessage({ type: 'GOOGLE_TTS', text });
        if (g && g.ok) {
          const bin = atob(g.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          currentAudio = new Audio(URL.createObjectURL(new Blob([bytes], { type: g.mime || 'audio/mpeg' })));
          await currentAudio.play();
          setNote('✓ Đang phát giọng mẫu Google TTS', 'ok');
        } else {
          setNote('✗ Google TTS lỗi: ' + ((g && g.message) || '?'), 'err');
        }
      }
    } catch (e) {
      setNote('✗ Lỗi phát thử: ' + e.message, 'err');
    } finally {
      if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt; }
    }
  }

  /* ---- Local Server Control ---- */
  function stopPoll() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  async function checkServer() {
    const url = els.vlUrl.value.trim().replace(/\/+$/, '') || DEFAULTS.vieneuLocalUrl;
    els.btnCheckSrv.disabled = true;
    try {
      const r = await chrome.runtime.sendMessage({ type: 'VIENEU_LOCAL_VOICES', url });
      if (r && r.ok) {
        if (els.setupBanner) els.setupBanner.hidden = true;
        els.btnStartSrv.hidden = true;
        els.btnStopSrv.hidden = false;
        localVoices = Array.isArray(r.voices) ? r.voices : [];
        renderVoiceGrid();

        if (els.hwWarnBanner) {
          els.hwWarnBanner.hidden = !r.hwWarning;
          if (r.hwWarning) els.hwWarnBanner.textContent = '⚠ ' + r.hwWarning;
        }
        if (r.ready) {
          stopPoll();
          els.statState.textContent = 'Đang chạy';
          els.statState.style.color = '#16a34a';
          const baseHw = (r.gpu || r.device || 'CPU').replace(/^NVIDIA GeForce\s+/i, '');
          els.statGpu.textContent = r.vramGb ? `${baseHw} (${r.vramGb} GB)` : baseHw.toUpperCase();
          els.statCount.textContent = `${localVoices.length} giọng`;
          els.srvStatusHint.textContent = '✓ Đã kết nối VieNeu Local Server thành công.';
          els.srvStatusHint.className = 'hint ok';
          return 'ready';
        }
        if (r.loading) {
          els.statState.textContent = 'Đang nạp GPU…';
          els.statState.style.color = '#d97706';
          els.statGpu.textContent = (r.gpu || 'GPU').replace(/^NVIDIA GeForce\s+/i, '');
          els.statCount.textContent = '—';
          els.srvStatusHint.textContent = '⏳ Server đã bật, đang nạp model lên GPU…';
          els.srvStatusHint.className = 'hint';
          return 'loading';
        }
        els.statState.textContent = 'Lỗi';
        els.statState.style.color = '#dc2626';
        els.srvStatusHint.textContent = '✗ ' + (r.error || 'Server lỗi');
        els.srvStatusHint.className = 'hint err';
        return 'error';
      }

      const nh = await chrome.runtime.sendMessage({
        type: 'VIENEU_LOCAL_CONTROL',
        action: 'status',
        url
      }).catch(() => null);
      if (nh && nh.ok && nh.running && nh.url && nh.url !== url) {
        state.vieneuLocalUrl = nh.url;
        els.vlUrl.value = nh.url;
        await chrome.storage.local.set({ vieneuLocalUrl: nh.url });
        return checkServer();
      }
      const notInstalled = !!(nh && nh.code === 'NATIVE_ERR');
      if (els.setupBanner) els.setupBanner.hidden = !notInstalled;
      els.btnStartSrv.hidden = notInstalled;
      els.btnStopSrv.hidden = true;
      els.statState.textContent = notInstalled ? 'Chưa cài' : 'Đã tắt';
      els.statState.style.color = notInstalled ? '#dc2626' : '#6b7280';
      els.statGpu.textContent = '0 MB VRAM';
      els.statCount.textContent = '—';
      els.srvStatusHint.textContent = notInstalled
        ? 'Máy này chưa cài VieNeu Local. Bấm "⬇ Tải & Cài ngay" rồi mở file vừa tải để cài tự động.'
        : 'Server đang tắt hoàn toàn. Bấm "▶ Bật Server" để khởi chạy.';
      els.srvStatusHint.className = notInstalled ? 'hint err' : 'hint';
      return notInstalled ? 'uninstalled' : 'offline';
    } finally {
      els.btnCheckSrv.disabled = false;
    }
  }

  els.btnStartSrv.addEventListener('click', async () => {
    stopPoll();
    const url = els.vlUrl.value.trim().replace(/\/+$/, '') || DEFAULTS.vieneuLocalUrl;
    els.btnStartSrv.disabled = true;
    els.srvStatusHint.textContent = '⏳ Đang khởi động VieNeu Local Server…';
    els.srvStatusHint.className = 'hint';
    try {
      const r = await chrome.runtime.sendMessage({ type: 'VIENEU_LOCAL_CONTROL', action: 'start', url });
      if (!r || !r.ok) {
        els.srvStatusHint.textContent = '✗ ' + ((r && r.message) || 'Không bật được server');
        els.srvStatusHint.className = 'hint err';
        return;
      }
      if (r.url && r.url !== els.vlUrl.value.trim()) {
        state.vieneuLocalUrl = r.url;
        els.vlUrl.value = r.url;
        await chrome.storage.local.set({ vieneuLocalUrl: r.url });
      }
      let tries = 0;
      pollTimer = setInterval(async () => {
        tries++;
        const st = await checkServer();
        if (st === 'ready' || st === 'error' || tries >= 30) stopPoll();
      }, 1500);
      await checkServer();
    } finally {
      els.btnStartSrv.disabled = false;
    }
  });

  els.btnStopSrv.addEventListener('click', async () => {
    stopPoll();
    const url = els.vlUrl.value.trim().replace(/\/+$/, '') || DEFAULTS.vieneuLocalUrl;
    els.btnStopSrv.disabled = true;
    els.srvStatusHint.textContent = '⏳ Đang tắt triệt để server…';
    try {
      const r = await chrome.runtime.sendMessage({ type: 'VIENEU_LOCAL_CONTROL', action: 'stop', url });
      if (r && r.ok) {
        await checkServer();
        setNote('✓ Đã tắt triệt để VieNeu Local Server (0 MB GPU)', 'ok');
      } else {
        els.srvStatusHint.textContent = '✗ ' + ((r && r.message) || 'Không tắt được');
        els.srvStatusHint.className = 'hint err';
      }
    } finally {
      els.btnStopSrv.disabled = false;
    }
  });

  /* ---- Cache ---- */
  function formatBytes(b) {
    if (!b || b < 1024) return `${b || 0} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function refreshCacheInfo() {
    try {
      const st = await RexDB.stats();
      els.cacheInfo.textContent = `Hiện đang lưu ${st.count} video • ~${formatBytes(st.bytes)} (âm thanh WAV tự xóa ngay sau mỗi câu đọc).`;
      els.cacheInfo.className = 'hint';
    } catch (e) {
      els.cacheInfo.textContent = 'Không đọc được bộ nhớ đệm.';
    }
  }

  /* ---- Save ---- */
  async function saveAll() {
    const cleanKey = (v) => String(v || '').replace(/[^\x21-\x7E]/g, '').trim();
    const preset = getProviderPreset(currentProvider);
    let baseUrl = els.baseUrl.value.trim().replace(/\/+$/, '') || preset.baseUrl;
    if (!/^https?:\/\/.+/i.test(baseUrl)) {
      setNote('✗ Base URL phải bắt đầu bằng http:// hoặc https://', 'err');
      return;
    }
    stashCurrentProviderFields();
    const data = {
      aiProvider: currentProvider,
      providerConfigs,
      baseUrl,
      apiKey: cleanKey(els.apiKey.value),
      model: els.modelSelect.value.trim() || preset.models[0],
      voice: state.voice === 'google_tts' ? 'google_tts' : 'vieneu_local',
      vieneuLocalUrl: els.vlUrl.value.trim().replace(/\/+$/, '') || DEFAULTS.vieneuLocalUrl,
      vieneuLocalVoice: state.vieneuLocalVoice || '',
      speechRate: Number(els.advRate.value),
      duckPercent: Number(els.advDuck.value),
      dubVolume: Number(els.advDub.value),
      subSize: Number(els.advSize.value),
      showOverlay: els.advShowOverlay.checked,
      subBilingual: els.advBilingual.checked,
      cachePolicy: els.cachePolicy.value || 'session'
    };
    Object.assign(state, data);
    els.apiKey.value = data.apiKey;
    els.baseUrl.value = data.baseUrl;
    els.vlUrl.value = data.vieneuLocalUrl;

    await chrome.storage.local.set(data);
    chrome.runtime.sendMessage({ type: 'DB_APPLY_POLICY', policy: data.cachePolicy }).then(() => refreshCacheInfo()).catch(() => {});

    // Đẩy cài đặt mới sang tất cả tab YouTube đang mở
    try {
      const tabs = await chrome.tabs.query({ url: '*://*.youtube.com/*' });
      for (const t of tabs) {
        if (t.id != null) chrome.tabs.sendMessage(t.id, { type: 'SETTINGS_UPDATED', settings: data }).catch(() => {});
      }
    } catch (e) { /* ignore */ }

    setNote('✓ Đã lưu toàn bộ thay đổi thành công!', 'ok');
  }

  /* ---- Events ---- */
  for (const c of [els.provRexapf, els.provDeepseek, els.provOpenai]) {
    if (c) {
      c.addEventListener('click', () => {
        if (c.dataset.provider === currentProvider) return;
        selectProvider(c.dataset.provider, { stashPrev: true });
        setNote(`Đã chuyển sang ${getProviderPreset(currentProvider).name} — bấm "Lưu thay đổi" để áp dụng`);
      });
    }
  }

  els.toggleKey.addEventListener('click', () => {
    const show = els.apiKey.type === 'password';
    els.apiKey.type = show ? 'text' : 'password';
    els.toggleKey.textContent = show ? 'Ẩn' : 'Hiện';
  });
  els.refreshModels.addEventListener('click', fetchModels);
  els.testApi.addEventListener('click', async () => {
    await saveAll();
    els.apiTestMsg.textContent = 'Đang kiểm tra kết nối API…';
    els.apiTestMsg.className = 'hint';
    const r = await chrome.runtime.sendMessage({ type: 'TEST_API' });
    if (r && r.ok) {
      els.apiTestMsg.textContent = `✓ Kết nối thành công (${r.ms}ms): "Hello, how are you today?" → "${r.text}"`;
      els.apiTestMsg.className = 'hint ok';
    } else {
      els.apiTestMsg.textContent = '✗ ' + ((r && r.message) || 'Lỗi kết nối API');
      els.apiTestMsg.className = 'hint err';
    }
  });

  for (const c of [els.cardLocal, els.cardGoogle]) {
    c.addEventListener('click', () => {
      state.voice = c.dataset.voice;
      syncVoiceSourceUI();
      if (state.voice === 'vieneu_local') checkServer();
      setNote('Chưa lưu — bấm "Lưu thay đổi" để áp dụng');
    });
  }

  els.filterPills.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    activeFilter = btn.dataset.filter;
    els.filterPills.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
    renderVoiceGrid();
  });
  els.voiceSearch.addEventListener('input', renderVoiceGrid);
  const triggerSetupDownload = () => {
    if (!window.VietVoiceInstaller) return;
    window.VietVoiceInstaller.downloadSetupBat();
    els.srvStatusHint.textContent = '✓ Đã tải CaiDat-VieNeu-Local.bat về Downloads — click đúp file đó để tự cài đặt & kết nối!';
    els.srvStatusHint.className = 'hint ok';
    setNote('✓ Đã tải bộ cài tự động CaiDat-VieNeu-Local.bat (gắn sẵn ID extension máy này)', 'ok');
  };
  if (els.btnDownloadSetup) els.btnDownloadSetup.addEventListener('click', triggerSetupDownload);
  if (els.btnInstallNow) els.btnInstallNow.addEventListener('click', triggerSetupDownload);

  els.btnCheckSrv.addEventListener('click', checkServer);
  els.btnReloadVoices.addEventListener('click', checkServer);

  els.advRate.addEventListener('input', () => {
    els.advRateVal.textContent = Number(els.advRate.value).toFixed(2) + '×';
    paintRange(els.advRate);
  });
  els.advDuck.addEventListener('input', () => {
    els.advDuckVal.textContent = els.advDuck.value + '%';
    paintRange(els.advDuck);
  });
  els.advDub.addEventListener('input', () => {
    els.advDubVal.textContent = els.advDub.value + '%';
    paintRange(els.advDub);
  });
  els.advSize.addEventListener('input', () => {
    els.advSizeVal.textContent = els.advSize.value + 'px';
    paintRange(els.advSize);
  });

  els.btnClearCache.addEventListener('click', async () => {
    const n = await RexDB.clear();
    els.cacheInfo.textContent = `✓ Đã xóa ${n} bản dịch trong bộ nhớ đệm.`;
    els.cacheInfo.className = 'hint ok';
  });

  els.btnTestSample.addEventListener('click', () => playSample(state.vieneuLocalVoice, els.btnTestSample));
  els.btnSave.addEventListener('click', saveAll);

  async function init() {
    const loaded = await chrome.storage.local.get(DEFAULTS);
    state = {
      ...DEFAULTS,
      ...loaded,
      voice: loaded.voice === 'google_tts' ? 'google_tts' : 'vieneu_local'
    };

    providerConfigs = (loaded.providerConfigs && typeof loaded.providerConfigs === 'object')
      ? { ...loaded.providerConfigs }
      : {};
    const activeProv = PROVIDERS[loaded.aiProvider]
      ? loaded.aiProvider
      : detectProviderFromUrl(state.baseUrl);
    if (!providerConfigs[activeProv]) {
      providerConfigs[activeProv] = {
        baseUrl: state.baseUrl,
        apiKey: state.apiKey,
        model: state.model,
        cachedModels: Array.isArray(state.cachedModels) ? state.cachedModels : []
      };
    }
    selectProvider(activeProv, { stashPrev: false });

    els.vlUrl.value = state.vieneuLocalUrl;
    syncVoiceSourceUI();

    els.advRate.value = state.speechRate;
    els.advRateVal.textContent = Number(state.speechRate).toFixed(2) + '×';
    paintRange(els.advRate);

    els.advDuck.value = state.duckPercent;
    els.advDuckVal.textContent = state.duckPercent + '%';
    paintRange(els.advDuck);

    els.advDub.value = state.dubVolume;
    els.advDubVal.textContent = state.dubVolume + '%';
    paintRange(els.advDub);

    els.advSize.value = state.subSize;
    els.advSizeVal.textContent = state.subSize + 'px';
    paintRange(els.advSize);

    els.advShowOverlay.checked = !!state.showOverlay;
    els.advBilingual.checked = !!state.subBilingual;
    els.cachePolicy.value = state.cachePolicy || 'session';

    refreshCacheInfo();
  }

  init();
})();
