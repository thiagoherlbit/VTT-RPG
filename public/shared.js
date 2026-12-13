// ============================================================================
// Mesa & Grimório — Núcleo Compartilhado (API, Sync, Mídia, Navegação, Modais)
// Caminho: public/shared.js
// ============================================================================
(function () {
  'use strict';

  const STORAGE_KEY = 'mg_auth_key';
  const STORAGE_PREFS = 'mg_prefs_v2';

  const CONDITIONS = [
    { id: 'prone',     icon: '⬇️', label: 'Caído',      color: '#a89878' },
    { id: 'bleeding',  icon: '🩸', label: 'Sangrando',  color: '#d9323f' },
    { id: 'poisoned',  icon: '☠️', label: 'Envenenado', color: '#4fa36b' },
    { id: 'stunned',   icon: '💫', label: 'Atordoado',  color: '#e5b94c' },
    { id: 'focused',   icon: '🎯', label: 'Focado',     color: '#5fa4d6' },
    { id: 'burning',   icon: '🔥', label: 'Queimando',  color: '#e8793a' },
    { id: 'shielded',  icon: '🛡️', label: 'Protegido',  color: '#c9a24f' },
    { id: 'cursed',    icon: '👁️', label: 'Marcado',    color: '#a864d8' }
  ];

  // ── Preferências Locais ───────────────────────────────────────────────────
  const defaultPrefs = {
    softMode: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    sepiaArt: false,
    muted: false,
    snapGrid: true
  };

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_PREFS);
      if (!raw) return Object.assign({}, defaultPrefs);
      return Object.assign({}, defaultPrefs, JSON.parse(raw));
    } catch {
      return Object.assign({}, defaultPrefs);
    }
  }

  const prefs = loadPrefs();

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_PREFS, JSON.stringify(prefs));
    } catch {
      // ignora em modo privado restrito
    }
  }

  function applyPrefsToDom() {
    document.body.classList.toggle('soft-mode', Boolean(prefs.softMode));
    document.body.classList.toggle('sepia-art', Boolean(prefs.sepiaArt));
  }

  function setPref(name, value) {
    prefs[name] = value;
    savePrefs();
    applyPrefsToDom();
    emit('app:prefs', { name, value, prefs: Object.assign({}, prefs) });
    renderTopbar();
  }

  // ── Helpers Gerais ────────────────────────────────────────────────────────
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function formatSigned(n) {
    n = Number(n) || 0;
    return (n > 0 ? '+' : '') + n;
  }

  function attrMod(v) {
    v = Number(v) || 0;
    if (v <= 1) return v - 6;
    if (v === 2) return -4;
    if (v === 3) return -3;
    if (v <= 5) return -2;
    if (v <= 8) return -1;
    if (v <= 12) return 0;
    if (v <= 15) return 1;
    if (v <= 17) return 2;
    return v - 15;
  }

  function emit(name, detail) {
    document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
  }

  // ── Sessão & Autenticação ─────────────────────────────────────────────────
  function getKey() {
    try {
      return sessionStorage.getItem(STORAGE_KEY) ||
        localStorage.getItem(STORAGE_KEY) ||
        sessionStorage.getItem('fk') || '';
    } catch {
      return '';
    }
  }

  function setKey(key, remember) {
    const clean = String(key || '').trim();
    try {
      sessionStorage.setItem(STORAGE_KEY, clean);
      sessionStorage.setItem('fk', clean);
      if (remember) localStorage.setItem(STORAGE_KEY, clean);
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignora
    }
  }

  function clearKey() {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
      sessionStorage.removeItem('fk');
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignora
    }
  }

  // ── Toast & Status de Conexão ─────────────────────────────────────────────
  let toastTimer = null;
  function toast(msg, kind) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('err', 'ok');
    if (kind === 'err' || kind === 'ok') el.classList.add(kind);
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('on');
    }, 3200);
  }

  let connectionStatus = 'online'; // 'online' | 'reconnecting' | 'offline'
  function setConnection(status) {
    if (connectionStatus === status) return;
    connectionStatus = status;
    const dot = document.getElementById('conn-dot');
    const txt = document.getElementById('conn-txt');
    if (dot) dot.className = 'conn-dot ' + status;
    if (txt) {
      txt.textContent = status === 'online'
        ? 'Conectado'
        : status === 'reconnecting' ? 'Reconectando...' : 'Sem conexão';
    }
    emit('app:connection', { status });
  }

  // ── Cliente API ───────────────────────────────────────────────────────────
  async function api(path, method, body) {
    let response;
    try {
      response = await fetch('/api/' + path, {
        method: method || 'GET',
        headers: {
          'content-type': 'application/json',
          'x-key': getKey()
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      setConnection(navigator.onLine ? 'reconnecting' : 'offline');
      throw new Error('Falha de conexão com o servidor.');
    }

    const payload = await response.json().catch(function () { return {}; });
    if (response.status >= 500) {
      setConnection('reconnecting');
    } else if (response.ok) {
      setConnection('online');
    }
    if (!response.ok) {
      throw new Error(payload.error || 'Erro na requisição (' + response.status + ')');
    }
    return payload;
  }

  // ── Compressão e Upload de Mídia (/api/upload) ────────────────────────────
  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error('Não foi possível ler o arquivo de imagem.')); };
      reader.readAsDataURL(file);
    });
  }

  function compressImageDataUrl(dataUrl, maxDim, quality) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () {
        const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        // Usa WebP se suportado pelo navegador para reduzir ainda mais o tamanho
        let out = cv.toDataURL('image/webp', quality);
        if (!out.startsWith('data:image/webp')) {
          out = cv.toDataURL('image/jpeg', quality);
        }
        resolve(out);
      };
      img.onerror = function () { reject(new Error('Arquivo de imagem inválido ou corrompido.')); };
      img.src = dataUrl;
    });
  }

  async function uploadImage(file, options) {
    const opts = Object.assign({ maxDim: 1280, quality: 0.82 }, options || {});
    if (!file) throw new Error('Nenhum arquivo selecionado.');
    if (file.size > 12 * 1024 * 1024) {
      throw new Error('Imagem muito grande (máximo 12 MB).');
    }

    const rawUrl = await readFileAsDataUrl(file);
    let finalDataUrl;
    if (file.type === 'image/gif' && file.size < 450 * 1024) {
      finalDataUrl = rawUrl;
    } else {
      finalDataUrl = await compressImageDataUrl(rawUrl, opts.maxDim, opts.quality);
    }

    const res = await api('upload', 'POST', { dataUrl: finalDataUrl });
    return res.url;
  }

  function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ── Modal de Confirmação Próprio (Substitui confirm() nativo) ─────────────
  let pendingConfirmResolve = null;

  function closeConfirm(result) {
    const el = document.getElementById('confirm-md');
    if (el) el.classList.remove('on');
    if (pendingConfirmResolve) {
      const fn = pendingConfirmResolve;
      pendingConfirmResolve = null;
      fn(Boolean(result));
    }
  }

  function confirmModal(opts) {
    if (pendingConfirmResolve) closeConfirm(false);
    const cfg = typeof opts === 'string' ? { message: opts } : (opts || {});
    const el = document.getElementById('confirm-md');
    if (!el) return Promise.resolve(false);

    el.innerHTML =
      '<div class="box pn paper-pn confirm-box">' +
      '<h2>' + esc(cfg.title || 'Confirmar ação') + '</h2>' +
      '<p class="confirm-msg">' + esc(cfg.message || 'Tem certeza que deseja continuar?') + '</p>' +
      '<div class="confirm-actions">' +
      '<button type="button" class="bt" data-cfm="cancel">' + esc(cfg.cancelText || 'Cancelar') + '</button>' +
      '<button type="button" class="bt ' + (cfg.danger ? 'danger' : 'gold') + '" data-cfm="ok">' + esc(cfg.confirmText || 'Confirmar') + '</button>' +
      '</div>' +
      '</div>';

    requestAnimationFrame(function () {
      el.classList.add('on');
      const okBtn = el.querySelector('[data-cfm="ok"]');
      if (okBtn) okBtn.focus();
    });

    return new Promise(function (resolve) {
      pendingConfirmResolve = resolve;
    });
  }

  function showShortcutsModal() {
    const el = document.getElementById('confirm-md');
    if (!el) return;
    if (pendingConfirmResolve) closeConfirm(false);
    el.innerHTML =
      '<div class="box pn paper-pn confirm-box shortcuts-box">' +
      '<button type="button" class="bt x cl" data-cfm="cancel" aria-label="Fechar">×</button>' +
      '<h2>⌨️ Atalhos da Mesa</h2>' +
      '<dl class="shortcuts-list">' +
      '<div><dt>Roda do mouse</dt><dd>Zoom focado no cursor</dd></div>' +
      '<div><dt>Espaço + Arrastar</dt><dd>Mover a câmera (Pan) pelo mapa</dd></div>' +
      '<div><dt>Botão direito / meio</dt><dd>Arrastar a câmera do mapa</dd></div>' +
      '<div><dt>M / R / P</dt><dd>Ferramentas Mover, Régua e Ping</dd></div>' +
      '<div><dt>Alt (ao arrastar)</dt><dd>Ignorar encaixe na grade temporariamente</dd></div>' +
      '<div><dt>Ctrl + Z</dt><dd>Desfazer último traço da Névoa (Mestre)</dd></div>' +
      '<div><dt>H (token selecionado)</dt><dd>Ocultar ou revelar token (Mestre)</dd></div>' +
      '<div><dt>D</dt><dd>Abrir / fechar a mesa de dados</dd></div>' +
      '<div><dt>Esc</dt><dd>Fechar modais, popovers ou cancelar ferramenta</dd></div>' +
      '</dl>' +
      '<div class="confirm-actions"><button type="button" class="bt gold" data-cfm="ok">Entendi</button></div>' +
      '</div>';
    requestAnimationFrame(function () { el.classList.add('on'); });
  }

  document.addEventListener('click', function (e) {
    const el = document.getElementById('confirm-md');
    if (!el || !el.classList.contains('on')) return;
    if (e.target === el) {
      closeConfirm(false);
      return;
    }
    const btn = e.target.closest('[data-cfm]');
    if (btn) closeConfirm(btn.dataset.cfm === 'ok');
  });

  document.addEventListener('keydown', function (e) {
    const el = document.getElementById('confirm-md');
    if (e.key === 'Escape' && el && el.classList.contains('on')) {
      e.stopPropagation();
      closeConfirm(false);
    }
  });

  // ── Navegação Unificada & Topbar ──────────────────────────────────────────
  let currentUser = null;
  let currentView = 'sheet'; // 'sheet' | 'admin' | 'table' | 'library'

  function setUser(user) {
    currentUser = user;
    renderTopbar();
  }

  function getUser() {
    return currentUser;
  }

  function isMaster() {
    return Boolean(currentUser && currentUser.role === 'master');
  }

  function getView() {
    return currentView;
  }

  function setView(view, opts) {
    const next = view || 'sheet';
    const changed = currentView !== next;
    currentView = next;
    document.body.classList.toggle('vtt-mode', next === 'table');
    renderTopbar();
    if (changed || (opts && opts.force)) {
      emit('app:view', { view: next, previous: currentView });
    }
  }

  function renderTopbar() {
    const nv = document.getElementById('nv');
    if (!nv) return;
    if (!currentUser) {
      nv.hidden = true;
      nv.innerHTML = '';
      return;
    }
    nv.hidden = false;
    const master = isMaster();
    nv.innerHTML =
      '<div class="topbar-group">' +
      '<span class="tag">' + (master ? '👑 Mestre' : '🗡️ ' + esc(currentUser.name)) + '</span>' +
      '<button type="button" class="bt ' + (currentView === 'sheet' ? 'on' : '') + '" data-nav="sheet">' + (master ? '📜 Fichas' : '📜 Minha Ficha') + '</button>' +
      '<button type="button" class="bt ' + (currentView === 'table' ? 'on' : '') + '" data-nav="table">🗺️ Mesa</button>' +
      (master ? '<button type="button" class="bt ' + (currentView === 'library' ? 'on' : '') + '" data-nav="library">📚 Mapas &amp; NPCs</button>' : '') +
      (master ? '<button type="button" class="bt ' + (currentView === 'admin' ? 'on' : '') + '" data-nav="admin">👥 Jogadores</button>' : '') +
      '</div>' +
      '<div class="topbar-group topbar-utils">' +
      '<span class="conn-pill" title="Status de sincronização com o servidor"><span class="conn-dot ' + connectionStatus + '" id="conn-dot"></span><span id="conn-txt">' + (connectionStatus === 'online' ? 'Conectado' : connectionStatus === 'reconnecting' ? 'Reconectando...' : 'Sem conexão') + '</span></span>' +
      '<button type="button" class="bt x" data-app-act="toggle-soft" title="' + (prefs.softMode ? 'Ativar efeitos completos de atmosfera' : 'Ativar modo leve (menos animações e uso de GPU)') + '">' + (prefs.softMode ? '🌙 Leve' : '✨ Atmosfera') + '</button>' +
      '<button type="button" class="bt x" data-app-act="shortcuts" title="Atalhos de teclado">?</button>' +
      '<button type="button" class="bt x" data-app-act="logout" title="Sair da mesa">Sair</button>' +
      '</div>';
  }

  document.addEventListener('click', function (e) {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) {
      setView(navBtn.dataset.nav);
      return;
    }
    const actBtn = e.target.closest('[data-app-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.appAct;
    if (act === 'toggle-soft') {
      setPref('softMode', !prefs.softMode);
      toast(prefs.softMode ? 'Modo Atmosfera Leve ativado.' : 'Modo Atmosfera Completo ativado.');
    } else if (act === 'shortcuts') {
      showShortcutsModal();
    } else if (act === 'logout') {
      Sync.stop();
      Sync.reset();
      clearKey();
      setUser(null);
      document.body.classList.remove('vtt-mode');
      emit('app:logout');
    }
  });

  // ── Motor de Sincronização Unificado (/api/sync) ──────────────────────────
  const syncState = {
    me: null,
    versions: { map_state: 0, combat: 0, vtt_library: 0, last_ping: 0, dice_meta: 0, roster_meta: 0 },
    map: null,
    roster: [],
    combat: { phase: 'idle', round: 0, turn: 0, order: [], currentTokenId: '' },
    dice: [],
    ping: null,
    library: { maps: [], npcs: [], encounters: [] }
  };

  let syncTimer = null;
  let syncInFlight = false;
  let syncQueued = false;
  let syncSeq = 0;
  let mapLockUntil = 0;

  function pollDelayMs() {
    if (currentView === 'table') return 2500;
    if (syncState.combat && syncState.combat.phase !== 'idle') return 2800;
    return 4000;
  }

  function scheduleNextSync() {
    clearTimeout(syncTimer);
    if (!getKey() || !currentUser || document.hidden) return;
    syncTimer = setTimeout(function () {
      runSync(false);
    }, pollDelayMs());
  }

  async function runSync(forceFull) {
    if (!getKey() || !currentUser) return;
    if (syncInFlight) {
      syncQueued = true;
      return;
    }

    syncInFlight = true;
    syncQueued = false;
    const mySeq = ++syncSeq;

    const v = forceFull
      ? { map_state: 0, combat: 0, vtt_library: 0, last_ping: 0, dice_meta: 0, roster_meta: 0 }
      : syncState.versions;

    const qs = 'sync?mv=' + v.map_state +
      '&cv=' + v.combat +
      '&dv=' + v.dice_meta +
      '&pv=' + v.last_ping +
      '&rv=' + v.roster_meta +
      '&lv=' + v.vtt_library;

    try {
      const data = await api(qs, 'GET');
      if (mySeq !== syncSeq) return; // resposta antiga descartada

      if (data.me) syncState.me = data.me;
      if (data.versions) syncState.versions = Object.assign({}, syncState.versions, data.versions);

      const flags = {
        changed: Boolean(data.changed),
        mapChanged: false,
        combatChanged: false,
        diceChanged: false,
        pingChanged: false,
        rosterChanged: false,
        libraryChanged: false
      };

      if (data.map !== undefined) {
        if (Date.now() > mapLockUntil || forceFull) {
          syncState.map = data.map;
          flags.mapChanged = true;
        } else {
          // Mantém a versão local antiga para buscar de novo assim que o gesto terminar
          syncState.versions.map_state = v.map_state;
        }
      }
      if (data.roster !== undefined) {
        syncState.roster = data.roster;
        flags.rosterChanged = true;
      }
      if (data.combat !== undefined) {
        syncState.combat = data.combat;
        flags.combatChanged = true;
      }
      if (data.dice !== undefined) {
        syncState.dice = data.dice;
        flags.diceChanged = true;
      }
      if (data.ping !== undefined) {
        syncState.ping = data.ping;
        flags.pingChanged = true;
      }
      if (data.library !== undefined) {
        syncState.library = data.library;
        flags.libraryChanged = true;
      }

      if (flags.changed || forceFull) {
        emit('app:sync', Object.assign({ state: syncState }, flags));
      }
    } catch {
      // Falhas silenciosas durante polling já atualizam o status de conexão
    } finally {
      syncInFlight = false;
      if (syncQueued) {
        syncQueued = false;
        runSync(false);
      } else {
        scheduleNextSync();
      }
    }
  }

  const Sync = {
    state: syncState,
    start: function () {
      clearTimeout(syncTimer);
      runSync(false);
    },
    stop: function () {
      clearTimeout(syncTimer);
      syncTimer = null;
    },
    reset: function () {
      syncSeq++;
      syncState.me = null;
      syncState.versions = { map_state: 0, combat: 0, vtt_library: 0, last_ping: 0, dice_meta: 0, roster_meta: 0 };
      syncState.map = null;
      syncState.roster = [];
      syncState.combat = { phase: 'idle', round: 0, turn: 0, order: [], currentTokenId: '' };
      syncState.dice = [];
      syncState.ping = null;
      syncState.library = { maps: [], npcs: [], encounters: [] };
    },
    forceRefresh: function (full) {
      clearTimeout(syncTimer);
      return runSync(Boolean(full));
    },
    lockMap: function (ms) {
      mapLockUntil = Math.max(mapLockUntil, Date.now() + (Number(ms) || 1500));
    },
    unlockMap: function () {
      mapLockUntil = 0;
    }
  };

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && getKey() && currentUser) {
      Sync.forceRefresh(false);
    } else if (document.hidden) {
      Sync.stop();
    }
  });

  window.addEventListener('online', function () {
    setConnection('online');
    if (getKey() && currentUser) Sync.forceRefresh(false);
  });

  window.addEventListener('offline', function () {
    setConnection('offline');
  });

  // Aplica preferências assim que o script carrega
  applyPrefsToDom();

  window.App = {
    CONDITIONS: CONDITIONS,
    prefs: prefs,
    setPref: setPref,
    esc: esc,
    clamp: clamp,
    formatSigned: formatSigned,
    attrMod: attrMod,
    emit: emit,
    getKey: getKey,
    setKey: setKey,
    clearKey: clearKey,
    toast: toast,
    api: api,
    uploadImage: uploadImage,
    downloadJson: downloadJson,
    confirm: confirmModal,
    showShortcuts: showShortcutsModal,
    setUser: setUser,
    getUser: getUser,
    isMaster: isMaster,
    getView: getView,
    setView: setView,
    renderTopbar: renderTopbar,
    Sync: Sync
  };
})();
