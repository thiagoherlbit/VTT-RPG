// ============================================================================
// Mesa & Grimório — Mesa Virtual (VTT), Câmera, Névoa, Popover & Biblioteca
// Caminho: public/vtt-map.js
// ============================================================================
(function () {
  'use strict';

  const App = window.App;
  const $ = function (id) { return document.getElementById(id); };

  const TOKEN_COLORS = ['#2e6f95', '#9e1b1b', '#2f7d4d', '#b8862b', '#7b3fa1', '#c75c28', '#d4d0c5', '#1d1d1d'];

  // ── Estado da Mesa (VTT) ──────────────────────────────────────────────────
  let mounted = false;
  let els = {};
  let cam = { x: 0, y: 0, scale: 1 };
  let stageSize = { w: 1200, h: 760 };
  let loadedBgUrl = '__init__';
  let needsAutoFit = true;

  let activeTool = 'move'; // 'move' | 'pan' | 'ruler' | 'ping' | 'fog-reveal' | 'fog-cover' | 'fog-rect-reveal' | 'fog-rect-cover'
  let rulerShape = 'line'; // 'line' | 'circle' | 'cone'
  let fogBrushPct = 5;     // raio em % da largura do mapa
  let selectedTokId = '';
  let drawerOpen = window.innerWidth > 980;
  let drawerTab = 'scene'; // 'scene' | 'sheet' | 'spawn' | 'settings'
  let spaceDown = false;
  let lastPingId = '';

  // Gestos em andamento
  let panState = null;
  let dragTok = null;
  let measureState = null;
  let fogStroke = null;
  let fogRectState = null;
  const activePointers = new Map();
  let pinchStart = null;

  // Estado da Biblioteca
  let libTab = 'maps'; // 'maps' | 'npcs' | 'encounters'
  let libSearch = '';
  let editMapId = '';
  let editNpcId = '';
  let editEncId = '';
  let draftMap = null;
  let draftNpc = null;
  let draftEnc = null;
  let filePickCb = null;

  // ── Helpers de Estado & Geometria ─────────────────────────────────────────
  function getMap() {
    return App.Sync.state.map || {
      mapId: '',
      name: 'Mesa Principal',
      bg: '',
      grid: 24,
      gridColor: '#ffffff',
      gridOpacity: 0.16,
      gridOffsetX: 0,
      gridOffsetY: 0,
      cellMeters: 1.5,
      freeMove: true,
      npcHpMode: 'bar',
      fog: { on: false, ops: [] },
      tokens: []
    };
  }

  function getRoster() {
    return App.Sync.state.roster || [];
  }

  function getLibrary() {
    const lib = App.Sync.state.library || {};
    return {
      maps: Array.isArray(lib.maps) ? lib.maps : [],
      npcs: Array.isArray(lib.npcs) ? lib.npcs : [],
      encounters: Array.isArray(lib.encounters) ? lib.encounters : []
    };
  }

  function getCombat() {
    return App.Sync.state.combat || { phase: 'idle', round: 0, turn: 0, order: [], currentTokenId: '' };
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '#ffffff').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map(function (c) { return c + c; }).join('')
      : clean.padEnd(6, 'f').slice(0, 6);
    const num = parseInt(full, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + App.clamp(Number(alpha) || 0, 0, 1) + ')';
  }

  function clientToStagePx(clientX, clientY) {
    if (!els.viewport) return { x: 0, y: 0 };
    const rect = els.viewport.getBoundingClientRect();
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    return {
      x: (vx - cam.x) / cam.scale,
      y: (vy - cam.y) / cam.scale
    };
  }

  function stagePxToPct(px, py) {
    return {
      x: App.clamp((px / stageSize.w) * 100, 0, 100),
      y: App.clamp((py / stageSize.h) * 100, 0, 100)
    };
  }

  function pctToStagePx(xPct, yPct) {
    return {
      x: (xPct / 100) * stageSize.w,
      y: (yPct / 100) * stageSize.h
    };
  }

  function cellPxSize(map) {
    const cols = Number(map.grid) || 24;
    return stageSize.w / cols;
  }

  function snapPctToGrid(xPct, yPct, tokSize, map) {
    const cols = Number(map.grid) || 0;
    if (!cols || !App.prefs.snapGrid) return { x: xPct, y: yPct };
    const cpx = stageSize.w / cols;
    const ox = Number(map.gridOffsetX) || 0;
    const oy = Number(map.gridOffsetY) || 0;
    const half = (Number(tokSize) || 1) * 0.5;
    const raw = pctToStagePx(xPct, yPct);
    const sx = (Math.round((raw.x - ox) / cpx - half) + half) * cpx + ox;
    const sy = (Math.round((raw.y - oy) / cpx - half) + half) * cpx + oy;
    return {
      x: App.clamp((sx / stageSize.w) * 100, 1, 99),
      y: App.clamp((sy / stageSize.h) * 100, 1, 99)
    };
  }

  function distMetersBetweenPct(x1, y1, x2, y2, map) {
    const cols = Number(map.grid) || 24;
    const metersPerCell = Number(map.cellMeters) || 1.5;
    const aspect = stageSize.h / stageSize.w;
    const dx = ((x2 - x1) / 100) * cols;
    const dy = ((y2 - y1) / 100) * cols * aspect;
    return Math.hypot(dx, dy) * metersPerCell;
  }

  // ── Câmera (Transformações, Zoom no Cursor, Ajuste e Foco) ────────────────
  function applyCamera() {
    if (!els.world) return;
    els.world.style.transform =
      'translate3d(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px,0) scale(' + cam.scale.toFixed(4) + ')';
    if (els.zoomVal) {
      els.zoomVal.textContent = Math.round(cam.scale * 100) + '%';
    }
    if (selectedTokId) positionPopover();
  }

  function fitToScreen() {
    if (!els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const drawerPad = drawerOpen && window.innerWidth > 900 ? 344 : 0;
    const availW = Math.max(200, rect.width - drawerPad - 90);
    const availH = Math.max(200, rect.height - 96);
    const scale = App.clamp(Math.min(availW / stageSize.w, availH / stageSize.h), 0.18, 2.5);
    cam.scale = scale;
    cam.x = (rect.width - drawerPad - stageSize.w * scale) / 2;
    cam.y = (rect.height - stageSize.h * scale) / 2;
    applyCamera();
  }

  function zoomAtPoint(factor, clientX, clientY) {
    if (!els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    const mx = clientX !== undefined ? (clientX - rect.left) : rect.width / 2;
    const my = clientY !== undefined ? (clientY - rect.top) : rect.height / 2;
    const wx = (mx - cam.x) / cam.scale;
    const wy = (my - cam.y) / cam.scale;
    const nextScale = App.clamp(cam.scale * factor, 0.2, 4);
    cam.scale = nextScale;
    cam.x = mx - wx * nextScale;
    cam.y = my - wy * nextScale;
    applyCamera();
  }

  function focusTokenById(tokenId) {
    const map = getMap();
    const tok = (map.tokens || []).find(function (t) { return t.id === tokenId; });
    if (!tok || !els.viewport) return;
    const rect = els.viewport.getBoundingClientRect();
    const drawerPad = drawerOpen && window.innerWidth > 900 ? 344 : 0;
    const pos = pctToStagePx(tok.x, tok.y);
    if (cam.scale < 0.7) cam.scale = 1;
    cam.x = (rect.width - drawerPad) / 2 - pos.x * cam.scale;
    cam.y = rect.height / 2 - pos.y * cam.scale;
    selectedTokId = tok.id;
    applyCamera();
    renderTokensLayer();
    renderPopover();
  }

  // ── Upload de Imagem da Biblioteca (#vtt-file-pick) ───────────────────────
  function pickVttImage(opts, cb) {
    filePickCb = { opts: opts || {}, cb: cb };
    const inp = $('vtt-file-pick');
    if (!inp) return;
    inp.value = '';
    inp.click();
  }

  $('vtt-file-pick').addEventListener('change', async function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file || !filePickCb) return;
    const task = filePickCb;
    filePickCb = null;
    try {
      App.toast('Enviando imagem...');
      const url = await App.uploadImage(file, task.opts);
      task.cb(url);
      App.toast('Imagem carregada!', 'ok');
    } catch (err) {
      App.toast(err.message || 'Erro ao enviar imagem.', 'err');
    }
  });

  // ── Montagem Única do Palco VTT (Sem Reconstruir DOM a Cada Ação) ─────────
  function mountTableShell() {
    const app = $('app');
    app.className = 'wrap';
    app.innerHTML =
      '<div class="vtt-shell" id="vtt-shell">' +
      '<div class="vtt-viewport tool-move" id="vtt-viewport">' +
      '<div class="vtt-world" id="vtt-world">' +
      '<div class="vtt-stage" id="vtt-stage">' +
      '<div id="vtt-bg-slot"></div>' +
      '<div class="vtt-grid" id="vtt-grid"></div>' +
      '<div class="vtt-tokens" id="vtt-tokens"></div>' +
      '<canvas class="vtt-fog" id="vtt-fog"></canvas>' +
      '<div class="vtt-fog-rect" id="vtt-fog-rect" hidden></div>' +
      '<svg class="vtt-measure-layer" id="vtt-measure"></svg>' +
      '<div class="vtt-ruler-pill" id="vtt-ruler-pill" hidden></div>' +
      '<div class="vtt-pings" id="vtt-pings"></div>' +
      '</div>' +
      '</div>' +
      '</div>' +

      '<div class="init-strip" id="vtt-init-strip" hidden></div>' +
      '<div class="vtt-dock" id="vtt-dock"></div>' +
      '<div class="vtt-subbar" id="vtt-subbar" hidden></div>' +
      '<div class="vtt-hud-bottom" id="vtt-hud-bottom"></div>' +
      '<div class="tok-popover" id="vtt-popover" hidden></div>' +

      '<button type="button" class="bt sm vtt-drawer-toggle" id="vtt-drawer-open-btn" data-vtt-act="toggle-drawer" title="Abrir painel lateral">◀ Painel</button>' +
      '<aside class="vtt-drawer' + (drawerOpen ? '' : ' collapsed') + '" id="vtt-drawer">' +
      '<div class="drawer-head">' +
      '<div class="drawer-tabs" id="vtt-drawer-tabs"></div>' +
      '<button type="button" class="bt sm x" data-vtt-act="toggle-drawer" title="Recolher painel">▶</button>' +
      '</div>' +
      '<div class="drawer-body" id="vtt-drawer-body"></div>' +
      '</aside>' +
      '</div>';

    els = {
      shell: $('vtt-shell'),
      viewport: $('vtt-viewport'),
      world: $('vtt-world'),
      stage: $('vtt-stage'),
      bgSlot: $('vtt-bg-slot'),
      grid: $('vtt-grid'),
      tokens: $('vtt-tokens'),
      fog: $('vtt-fog'),
      fogRect: $('vtt-fog-rect'),
      measure: $('vtt-measure'),
      rulerPill: $('vtt-ruler-pill'),
      pings: $('vtt-pings'),
      initStrip: $('vtt-init-strip'),
      dock: $('vtt-dock'),
      subbar: $('vtt-subbar'),
      hudBottom: $('vtt-hud-bottom'),
      popover: $('vtt-popover'),
      drawer: $('vtt-drawer'),
      drawerOpenBtn: $('vtt-drawer-open-btn'),
      drawerTabs: $('vtt-drawer-tabs'),
      drawerBody: $('vtt-drawer-body'),
      zoomVal: null
    };

    loadedBgUrl = '__init__';
    needsAutoFit = true;
    mounted = true;

    bindViewportEvents();
    renderAllVttParts();

    if (window.PlayModule) {
      window.PlayModule.renderInitStrip(els.initStrip);
    }
  }

  function unmountTableShell() {
    mounted = false;
    els = {};
    selectedTokId = '';
    panState = null;
    dragTok = null;
    measureState = null;
    fogStroke = null;
    fogRectState = null;
    activePointers.clear();
  }

  // ── Atualizações Cirúrgicas de Cada Camada do VTT ─────────────────────────
  function renderAllVttParts() {
    if (!mounted) return;
    renderBackground();
    renderGridStyle();
    renderFogCanvas();
    renderTokensLayer();
    renderDock();
    renderSubbar();
    renderHudBottom();
    renderDrawerChrome();
    renderDrawerBody();
    renderPopover();
    updateViewportCursor();
  }

  function updateViewportCursor() {
    if (!els.viewport) return;
    els.viewport.className = 'vtt-viewport tool-' + activeTool + (panState || spaceDown ? ' panning' : '');
  }

  function renderBackground() {
    const map = getMap();
    const bg = map.bg || '';
    if (bg === loadedBgUrl) return;
    loadedBgUrl = bg;

    if (!bg) {
      stageSize = { w: 1200, h: 760 };
      els.bgSlot.innerHTML =
        '<div class="vtt-empty-bg">' +
        '<strong>' + App.esc(map.name || 'Mesa Principal') + '</strong>' +
        '<span>' + (App.isMaster() ? 'Abra "Mapas & NPCs" para ativar um mapa com imagem ou use esta grade livre.' : 'Aguardando o Mestre projetar o mapa da cena.') + '</span>' +
        '</div>';
      renderGridStyle();
      renderFogCanvas();
      renderTokensLayer();
      if (needsAutoFit) {
        needsAutoFit = false;
        requestAnimationFrame(fitToScreen);
      }
      return;
    }

    const img = document.createElement('img');
    img.className = 'vtt-bg-img';
    img.alt = map.name || 'Mapa';
    img.draggable = false;
    img.onload = function () {
      if (!mounted) return;
      stageSize = { w: img.naturalWidth || 1200, h: img.naturalHeight || 760 };
      renderGridStyle();
      renderFogCanvas();
      renderTokensLayer();
      if (needsAutoFit) {
        needsAutoFit = false;
        fitToScreen();
      }
    };
    img.src = bg;
    els.bgSlot.innerHTML = '';
    els.bgSlot.appendChild(img);
  }

  function renderGridStyle() {
    if (!els.grid) return;
    const map = getMap();
    const cols = Number(map.grid) || 0;
    if (!cols) {
      els.grid.style.display = 'none';
      return;
    }
    els.grid.style.display = 'block';
    const cpx = stageSize.w / cols;
    els.grid.style.setProperty('--cell-px', cpx.toFixed(2) + 'px');
    els.grid.style.setProperty('--grid-rgba', hexToRgba(map.gridColor || '#ffffff', map.gridOpacity ?? 0.16));
    els.grid.style.setProperty('--grid-ox', (Number(map.gridOffsetX) || 0) + 'px');
    els.grid.style.setProperty('--grid-oy', (Number(map.gridOffsetY) || 0) + 'px');
  }

  // ── Névoa de Guerra (Canvas com Traços, Retângulo e Preview em Tempo Real) ─
  function renderFogCanvas(liveStroke) {
    if (!els.fog) return;
    const map = getMap();
    const fog = map.fog || { on: false, ops: [] };
    const ctx = els.fog.getContext('2d');

    if (!fog.on) {
      els.fog.style.display = 'none';
      ctx.clearRect(0, 0, els.fog.width, els.fog.height);
      return;
    }

    els.fog.style.display = 'block';
    const maxW = 1400;
    const ratio = Math.min(1, maxW / stageSize.w);
    const cw = Math.max(1, Math.round(stageSize.w * ratio));
    const ch = Math.max(1, Math.round(stageSize.h * ratio));
    if (els.fog.width !== cw || els.fog.height !== ch) {
      els.fog.width = cw;
      els.fog.height = ch;
    }

    const fogColor = App.isMaster() ? 'rgba(6, 4, 3, 0.54)' : 'rgba(6, 4, 3, 0.985)';
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = fogColor;
    ctx.fillRect(0, 0, cw, ch);

    const drawOp = function (op) {
      if (!op) return;
      const isReveal = op.mode === 'reveal' || op.m === 'r' || op.m === 'reveal';
      ctx.globalCompositeOperation = isReveal ? 'destination-out' : 'source-over';
      ctx.fillStyle = fogColor;
      ctx.strokeStyle = fogColor;

      if (op.shape === 'rect') {
        const rx = (op.x / 100) * cw;
        const ry = (op.y / 100) * ch;
        const rw = (op.w / 100) * cw;
        const rh = (op.h / 100) * ch;
        ctx.fillRect(rx, ry, rw, rh);
        return;
      }

      if (op.shape === 'brush' && Array.isArray(op.pts) && op.pts.length) {
        const radius = Math.max(4, ((Number(op.r) || 5) / 100) * cw);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = radius * 2;
        if (op.pts.length === 1) {
          ctx.beginPath();
          ctx.arc((op.pts[0][0] / 100) * cw, (op.pts[0][1] / 100) * ch, radius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo((op.pts[0][0] / 100) * cw, (op.pts[0][1] / 100) * ch);
          for (let i = 1; i < op.pts.length; i++) {
            ctx.lineTo((op.pts[i][0] / 100) * cw, (op.pts[i][1] / 100) * ch);
          }
          ctx.stroke();
        }
        return;
      }

      // Retrocompatibilidade com pontos soltos antigos { x, y, r, m }
      if (op.x !== undefined && op.y !== undefined) {
        const radius = Math.max(4, ((Number(op.r) || 4) / 100) * cw);
        ctx.beginPath();
        ctx.arc((op.x / 100) * cw, (op.y / 100) * ch, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const ops = Array.isArray(fog.ops) ? fog.ops : [];
    for (let i = 0; i < ops.length; i++) drawOp(ops[i]);
    if (liveStroke) drawOp(liveStroke);
    ctx.globalCompositeOperation = 'source-over';
  }

  // ── Camada de Tokens ──────────────────────────────────────────────────────
  function tokenHpBarHtml(tok) {
    const master = App.isMaster();
    if (tok.kind === 'player' || (tok.kind === 'npc' && (master || tok.hp !== undefined))) {
      const mhp = Number(tok.mhp) || 0;
      const hp = Number(tok.hp) || 0;
      if (mhp <= 0) return '';
      const pct = App.clamp(Math.round((hp / mhp) * 100), 0, 100);
      const cls = pct >= 60 ? 'good' : (pct >= 30 ? 'warn' : '');
      return '<div class="tok-hp ' + cls + '" title="PV: ' + hp + '/' + mhp + '"><i style="width:' + pct + '%"></i></div>';
    }
    if (tok.kind === 'npc' && tok.hpPct !== undefined) {
      const pct = App.clamp(Number(tok.hpPct), 0, 100);
      const cls = pct >= 60 ? 'good' : (pct >= 30 ? 'warn' : '');
      return '<div class="tok-hp ' + cls + '" title="Estado: ' + App.esc(tok.hpStatus || '') + '"><i style="width:' + pct + '%"></i></div>';
    }
    return '';
  }

  function renderTokensLayer() {
    if (!els.tokens) return;
    const map = getMap();
    const combat = getCombat();
    const cpx = cellPxSize(map);
    const activeTurnId = combat.phase === 'running' ? combat.currentTokenId : '';

    let nextTurnId = '';
    if (combat.phase === 'running' && combat.order && combat.order.length > 1) {
      const curIdx = combat.order.findIndex(function (e) { return e.tokenId === activeTurnId; });
      if (curIdx >= 0) {
        for (let step = 1; step < combat.order.length; step++) {
          const cand = combat.order[(curIdx + step) % combat.order.length];
          if (cand && cand.alive) {
            nextTurnId = cand.tokenId;
            break;
          }
        }
      }
    }

    const html = (map.tokens || []).map(function (tok) {
      const sizePx = Math.max(28, Math.round(cpx * (Number(tok.size) || 1) * 0.92));
      const initials = (tok.name || '?').trim().slice(0, 2).toUpperCase();
      const isDown = tok.kind === 'npc' && (tok.alive === false || (tok.hp !== undefined && Number(tok.hp) <= 0));
      const isSel = tok.id === selectedTokId;
      const isTurn = tok.id === activeTurnId;
      const isNext = tok.id === nextTurnId && !isTurn;

      const condsHtml = (tok.conditions || []).length
        ? '<div class="tok-conds">' +
          tok.conditions.map(function (cid) {
            const c = App.CONDITIONS.find(function (x) { return x.id === cid; });
            return c ? '<span class="tok-cond" title="' + App.esc(c.label) + '">' + c.icon + '</span>' : '';
          }).join('') +
          '</div>'
        : '';

      const classes = [
        'vtt-tok',
        isSel ? 'selected' : '',
        tok.hidden ? 'is-hidden' : '',
        isDown ? 'is-down' : '',
        isTurn ? 'is-turn' : '',
        isNext ? 'is-next' : ''
      ].filter(Boolean).join(' ');

      return (
        '<div class="' + classes + '" data-tok-id="' + App.esc(tok.id) + '" style="left:' + tok.x + '%;top:' + tok.y + '%;width:' + sizePx + 'px;height:' + sizePx + 'px;--tok-col:' + App.esc(tok.color || '#2e6f95') + '">' +
        '<div class="tok-disc">' +
        (tok.avatar ? '<img src="' + App.esc(tok.avatar) + '" alt="">' : '<span class="tok-init">' + App.esc(initials) + '</span>') +
        '</div>' +
        (tok.hidden ? '<span class="tok-eye" title="Oculto para jogadores">👁️</span>' : '') +
        condsHtml +
        tokenHpBarHtml(tok) +
        '<span class="tok-label">' + App.esc(tok.name) + '</span>' +
        '</div>'
      );
    }).join('');

    els.tokens.innerHTML = html;
  }

  // ── Medição (Régua, Círculo, Cone e Arraste de Token) ─────────────────────
  function drawMeasureOverlay(x1Pct, y1Pct, x2Pct, y2Pct, shape, extraLabel) {
    if (!els.measure || !els.rulerPill) return;
    const map = getMap();
    const p1 = pctToStagePx(x1Pct, y1Pct);
    const p2 = pctToStagePx(x2Pct, y2Pct);
    const meters = distMetersBetweenPct(x1Pct, y1Pct, x2Pct, y2Pct, map);
    const cells = Math.round((meters / (Number(map.cellMeters) || 1.5)) * 10) / 10;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const radiusPx = Math.hypot(dx, dy);

    els.measure.setAttribute('viewBox', '0 0 ' + stageSize.w + ' ' + stageSize.h);
    let svgInner = '';

    if (shape === 'circle') {
      svgInner =
        '<circle cx="' + p1.x + '" cy="' + p1.y + '" r="' + radiusPx + '" fill="rgba(217,50,63,0.18)" stroke="#f6e2a8" stroke-width="2.5" stroke-dasharray="8 6"/>' +
        '<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y + '" stroke="#f6e2a8" stroke-width="2"/>' +
        '<circle cx="' + p1.x + '" cy="' + p1.y + '" r="4" fill="#f6e2a8"/>';
    } else if (shape === 'cone') {
      const angle = Math.atan2(dy, dx);
      const spread = (53 * Math.PI) / 360; // cone 53° padrão RPG
      const ax = p1.x + Math.cos(angle - spread) * radiusPx;
      const ay = p1.y + Math.sin(angle - spread) * radiusPx;
      const bx = p1.x + Math.cos(angle + spread) * radiusPx;
      const by = p1.y + Math.sin(angle + spread) * radiusPx;
      svgInner =
        '<polygon points="' + p1.x + ',' + p1.y + ' ' + ax + ',' + ay + ' ' + bx + ',' + by + '" fill="rgba(232,121,58,0.24)" stroke="#f6e2a8" stroke-width="2.5"/>' +
        '<circle cx="' + p1.x + '" cy="' + p1.y + '" r="4" fill="#f6e2a8"/>';
    } else {
      svgInner =
        '<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y + '" stroke="#000" stroke-width="5" stroke-linecap="round" opacity="0.6"/>' +
        '<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y + '" stroke="#f6e2a8" stroke-width="2.5" stroke-dasharray="8 6" stroke-linecap="round"/>' +
        '<circle cx="' + p1.x + '" cy="' + p1.y + '" r="4.5" fill="#f6e2a8"/>' +
        '<circle cx="' + p2.x + '" cy="' + p2.y + '" r="4.5" fill="#e03c49"/>';
    }

    els.measure.innerHTML = svgInner;
    els.rulerPill.hidden = false;
    els.rulerPill.style.left = x2Pct + '%';
    els.rulerPill.style.top = y2Pct + '%';
    els.rulerPill.textContent = (Math.round(meters * 10) / 10) + 'm (' + cells + ' qd)' + (extraLabel ? ' · ' + extraLabel : '');
  }

  function clearMeasureOverlay() {
    if (els.measure) els.measure.innerHTML = '';
    if (els.rulerPill) els.rulerPill.hidden = true;
  }

  // ── Ping Visual no Mapa ───────────────────────────────────────────────────
  function showPingEffect(ping) {
    if (!mounted || !els.pings || !ping || !ping.id) return;
    if (Date.now() - Number(ping.at || 0) > 9000) return;
    const node = document.createElement('div');
    node.className = 'vtt-ping';
    node.style.left = ping.x + '%';
    node.style.top = ping.y + '%';
    node.style.setProperty('--ping-col', ping.color || '#f6e2a8');
    node.innerHTML = '<span>' + App.esc(ping.who || 'Ping') + '</span>';
    els.pings.appendChild(node);
    setTimeout(function () { node.remove(); }, 4200);
  }

  async function sendPingAt(xPct, yPct) {
    const me = App.getUser();
    const localPing = {
      id: 'local_' + Date.now(),
      x: xPct,
      y: yPct,
      who: me ? me.name : 'Ping',
      color: App.isMaster() ? '#f6e2a8' : '#e03c49',
      at: Date.now()
    };
    showPingEffect(localPing);
    try {
      const res = await App.api('vtt/ping', 'POST', { x: xPct, y: yPct });
      if (res.ping) lastPingId = res.ping.id;
    } catch {
      // ignora erro de ping
    }
  }

  // ── Dock de Ferramentas, Sub-barra e HUD Inferior ─────────────────────────
  function renderDock() {
    if (!els.dock) return;
    const master = App.isMaster();
    const btn = function (tool, icon, title) {
      return '<button type="button" class="dock-btn ' + (activeTool === tool ? 'on' : '') + '" data-tool="' + tool + '" title="' + App.esc(title) + '">' + icon + '</button>';
    };

    els.dock.innerHTML =
      btn('move', '✋', 'Selecionar e Mover Tokens (M)') +
      btn('pan', '🧭', 'Arrastar Câmera / Pan (Espaço)') +
      btn('ruler', '📏', 'Régua e Áreas de Efeito (R)') +
      btn('ping', '📍', 'Ping no Mapa — chamar atenção (P)') +
      '<div class="dock-sep"></div>' +
      '<button type="button" class="dock-btn ' + (App.prefs.snapGrid ? 'on' : '') + '" data-vtt-act="toggle-snap" title="Encaixe automático na grade (Snap-to-Grid)">🧲</button>' +
      (master
        ? '<div class="dock-sep"></div>' +
          btn('fog-reveal', '🔦', 'Névoa: Pincel Revelar') +
          btn('fog-cover', '🌫️', 'Névoa: Pincel Cobrir') +
          btn('fog-rect-reveal', '⬜', 'Névoa: Retângulo Revelar Sala') +
          btn('fog-rect-cover', '⬛', 'Névoa: Retângulo Cobrir Área')
        : '');
  }

  function renderSubbar() {
    if (!els.subbar) return;
    if (activeTool === 'ruler') {
      els.subbar.hidden = false;
      els.subbar.innerHTML =
        '<span>Medição:</span>' +
        '<button type="button" class="bt sm ' + (rulerShape === 'line' ? 'gold' : '') + '" data-ruler-shape="line">Linha</button>' +
        '<button type="button" class="bt sm ' + (rulerShape === 'circle' ? 'gold' : '') + '" data-ruler-shape="circle">Círculo</button>' +
        '<button type="button" class="bt sm ' + (rulerShape === 'cone' ? 'gold' : '') + '" data-ruler-shape="cone">Cone</button>';
      return;
    }

    if (App.isMaster() && activeTool.startsWith('fog-')) {
      const map = getMap();
      const opsCount = (map.fog && map.fog.ops ? map.fog.ops.length : 0);
      els.subbar.hidden = false;
      els.subbar.innerHTML =
        (activeTool === 'fog-reveal' || activeTool === 'fog-cover'
          ? '<label style="display:flex;align-items:center;gap:6px">Pincel <input type="range" id="fog-size-range" min="1.5" max="16" step="0.5" value="' + fogBrushPct + '"></label>'
          : '<span>Arraste para marcar o retângulo</span>') +
        '<button type="button" class="bt sm" data-fog-op="undo"' + (opsCount ? '' : ' disabled') + ' title="Desfazer último traço (Ctrl+Z)">↩️ Desfazer</button>' +
        '<button type="button" class="bt sm" data-fog-op="cover_all">🌑 Cobrir Tudo</button>' +
        '<button type="button" class="bt sm" data-fog-op="reveal_all">☀️ Revelar Tudo</button>';
      return;
    }

    els.subbar.hidden = true;
    els.subbar.innerHTML = '';
  }

  function renderHudBottom() {
    if (!els.hudBottom) return;
    const map = getMap();
    els.hudBottom.innerHTML =
      '<span class="scene-badge" title="' + App.esc(map.name) + '">🗺️ ' + App.esc(map.name || 'Mesa') + '</span>' +
      '<button type="button" class="bt sm x" data-vtt-act="zoom-out" title="Diminuir zoom">−</button>' +
      '<span class="zoom-val" id="vtt-zoom-val">' + Math.round(cam.scale * 100) + '%</span>' +
      '<button type="button" class="bt sm x" data-vtt-act="zoom-in" title="Aumentar zoom">+</button>' +
      '<button type="button" class="bt sm x" data-vtt-act="fit-screen" title="Centralizar e ajustar mapa à tela">⛶</button>';
    els.zoomVal = $('vtt-zoom-val');
  }

  // ── Gaveta Lateral Recolhível ─────────────────────────────────────────────
  function renderDrawerChrome() {
    if (!els.drawer || !els.drawerTabs) return;
    els.drawer.classList.toggle('collapsed', !drawerOpen);
    if (els.drawerOpenBtn) els.drawerOpenBtn.hidden = drawerOpen;

    const master = App.isMaster();
    if (!master && (drawerTab === 'spawn' || drawerTab === 'settings')) {
      drawerTab = 'scene';
    }

    const tabs = [
      { id: 'scene', label: '🎭 Cena' },
      { id: 'sheet', label: '📜 Ficha' }
    ];
    if (master) {
      tabs.push({ id: 'spawn', label: '➕ Invocar' });
      tabs.push({ id: 'settings', label: '⚙️ Mesa' });
    }

    els.drawerTabs.innerHTML = tabs.map(function (t) {
      return '<button type="button" class="bt ' + (drawerTab === t.id ? 'on' : '') + '" data-drawer-tab="' + t.id + '">' + t.label + '</button>';
    }).join('');
  }

  function renderDrawerBody() {
    if (!els.drawerBody) return;
    const map = getMap();
    const master = App.isMaster();

    if (drawerTab === 'sheet') {
      if (window.SheetModule) {
        window.SheetModule.renderMiniSheet(els.drawerBody);
      }
      return;
    }

    if (drawerTab === 'scene') {
      const tokens = map.tokens || [];
      const tokRows = tokens.length
        ? tokens.map(function (t) {
            const sub = t.kind === 'player'
              ? 'PV ' + (t.hp ?? 0) + '/' + (t.mhp ?? 0) + ' · CA ' + (t.ac ?? 10)
              : (master
                  ? 'PV ' + (t.hp ?? 0) + '/' + (t.mhp ?? 0) + ' · CA ' + (t.ac ?? 12) + (t.hidden ? ' · 👁️ Oculto' : '')
                  : (t.hp !== undefined ? 'PV ' + t.hp + '/' + t.mhp : (t.hpStatus || 'Inimigo')));
            return (
              '<div class="tok-list-row' + (t.id === selectedTokId ? ' selected' : '') + '" data-select-tok="' + App.esc(t.id) + '">' +
              '<div class="tok-mini-av" style="--tok-col:' + App.esc(t.color || '#2e6f95') + '">' +
              (t.avatar ? '<img src="' + App.esc(t.avatar) + '" alt="">' : App.esc((t.name || '?').slice(0, 2).toUpperCase())) +
              '</div>' +
              '<div class="tok-list-info">' +
              '<strong>' + App.esc(t.name) + '</strong>' +
              '<small>' + App.esc(sub) + '</small>' +
              '</div>' +
              (master && t.kind === 'npc'
                ? '<button type="button" class="bt sm x" data-quick-hp="' + App.esc(t.id) + ':-1" title="-1 PV">−1</button>' +
                  '<button type="button" class="bt sm x" data-quick-hp="' + App.esc(t.id) + ':1" title="+1 PV">+1</button>'
                : '') +
              '</div>'
            );
          }).join('')
        : '<p class="mu" style="margin:0;font-size:.86rem">Nenhum token posicionado na mesa.</p>';

      els.drawerBody.innerHTML =
        '<div class="drawer-sec">' +
        '<h3>📍 Tokens em Cena <small>(' + tokens.length + ')</small></h3>' +
        tokRows +
        (master && tokens.some(function (t) { return t.kind === 'npc'; })
          ? '<button type="button" class="bt sm danger" data-vtt-act="clear-npcs">Limpar Todos os NPCs</button>'
          : '') +
        '</div>' +
        '<div class="drawer-sec">' +
        '<h3>ℹ️ Regras da Cena</h3>' +
        '<div style="font:.8rem var(--tp);color:var(--mu)">' +
        'Escala: 1 quadrado = ' + (map.cellMeters || 1.5) + 'm<br>' +
        'Movimento fora de combate: <strong style="color:#f6e2a8">' + (map.freeMove !== false ? 'Liberado' : 'Travado pelo Mestre') + '</strong>' +
        '</div>' +
        '</div>';
      return;
    }

    if (drawerTab === 'spawn' && master) {
      const roster = getRoster();
      const lib = getLibrary();
      const onBoardPlayers = new Set((map.tokens || []).filter(function (t) { return t.kind === 'player'; }).map(function (t) { return t.owner; }));

      const playersHtml = roster.length
        ? roster.map(function (p) {
            const onBoard = onBoardPlayers.has(p.id);
            return (
              '<div class="tok-list-row">' +
              '<div class="tok-mini-av" style="--tok-col:#2e6f95">' +
              (p.avatar ? '<img src="' + App.esc(p.avatar) + '" alt="">' : App.esc((p.charName || '?').slice(0, 2).toUpperCase())) +
              '</div>' +
              '<div class="tok-list-info"><strong>' + App.esc(p.charName) + '</strong><small>PV ' + p.hp + '/' + p.mhp + ' · CA ' + p.ac + '</small></div>' +
              '<button type="button" class="bt sm ' + (onBoard ? 'danger' : 'gold') + '" data-toggle-player="' + App.esc(p.id) + ':' + (onBoard ? 'remove' : 'put') + '">' + (onBoard ? 'Retirar' : 'Colocar') + '</button>' +
              '</div>'
            );
          }).join('')
        : '<p class="mu" style="margin:0;font-size:.85rem">Nenhum jogador cadastrado.</p>';

      const npcsHtml = lib.npcs.length
        ? lib.npcs.map(function (n) {
            return (
              '<div class="tok-list-row">' +
              '<div class="tok-mini-av" style="--tok-col:' + App.esc(n.color || '#9e1b1b') + '">' +
              (n.avatar ? '<img src="' + App.esc(n.avatar) + '" alt="">' : App.esc((n.name || '?').slice(0, 2).toUpperCase())) +
              '</div>' +
              '<div class="tok-list-info"><strong>' + App.esc(n.name) + '</strong><small>PV ' + (n.hp ?? 15) + ' · CA ' + (n.ac ?? 12) + '</small></div>' +
              '<button type="button" class="bt sm gold" data-spawn-npc="' + App.esc(n.id) + '" title="Invocar visível">+</button>' +
              '<button type="button" class="bt sm" data-spawn-npc-hidden="' + App.esc(n.id) + '" title="Invocar oculto dos jogadores">👁️</button>' +
              '</div>'
            );
          }).join('')
        : '<p class="mu" style="margin:0;font-size:.85rem">Cadastre inimigos na aba <strong>Mapas &amp; NPCs</strong>.</p>';

      const encsHtml = lib.encounters.length
        ? '<div class="drawer-sec"><h3>⚔️ Encontros Prontos</h3>' +
          lib.encounters.map(function (enc) {
            return (
              '<div class="tok-list-row">' +
              '<div class="tok-list-info"><strong>' + App.esc(enc.name) + '</strong><small>' + (enc.items ? enc.items.length : 0) + ' tipos de NPC</small></div>' +
              '<button type="button" class="bt sm gold" data-launch-enc="' + App.esc(enc.id) + '">Lançar</button>' +
              '</div>'
            );
          }).join('') +
          '</div>'
        : '';

      els.drawerBody.innerHTML =
        '<div class="drawer-sec"><h3>🗡️ Jogadores</h3>' + playersHtml + '</div>' +
        '<div class="drawer-sec"><h3>👹 Bestiário <button type="button" class="bt sm" data-nav="library">Gerenciar</button></h3>' + npcsHtml + '</div>' +
        encsHtml;
      return;
    }

    if (drawerTab === 'settings' && master) {
      els.drawerBody.innerHTML =
        '<div class="drawer-sec">' +
        '<h3>📐 Calibração do Grid</h3>' +
        '<div class="vtt-form-grid">' +
        '<div><label class="lab">Colunas (0 = sem grid)</label><input type="number" min="0" max="120" id="cfg-grid" value="' + (map.grid ?? 24) + '"></div>' +
        '<div><label class="lab">Metros / quadrado</label><input type="number" step="0.5" min="0.5" max="50" id="cfg-meters" value="' + (map.cellMeters ?? 1.5) + '"></div>' +
        '<div><label class="lab">Desloc. X (px)</label><input type="number" min="-200" max="200" id="cfg-ox" value="' + (map.gridOffsetX ?? 0) + '"></div>' +
        '<div><label class="lab">Desloc. Y (px)</label><input type="number" min="-200" max="200" id="cfg-oy" value="' + (map.gridOffsetY ?? 0) + '"></div>' +
        '<div><label class="lab">Cor do Grid</label><input type="color" id="cfg-gcol" value="' + App.esc(map.gridColor || '#ffffff') + '" style="height:34px;padding:2px"></div>' +
        '<div><label class="lab">Opacidade (' + Math.round((map.gridOpacity ?? 0.16) * 100) + '%)</label><input type="range" min="0" max="1" step="0.02" id="cfg-gop" value="' + (map.gridOpacity ?? 0.16) + '" style="padding:0;background:none"></div>' +
        '</div>' +
        '</div>' +

        '<div class="drawer-sec">' +
        '<h3>🛡️ Controle dos Jogadores</h3>' +
        '<label class="vtt-check"><input type="checkbox" id="cfg-freemove"' + (map.freeMove !== false ? ' checked' : '') + '> Permitir movimento livre fora de combate</label>' +
        '<div>' +
        '<label class="lab">Vida dos NPCs visível aos jogadores</label>' +
        '<select id="cfg-npchp">' +
        '<option value="hidden"' + (map.npcHpMode === 'hidden' ? ' selected' : '') + '>Oculto (sem barra nem número)</option>' +
        '<option value="bar"' + ((map.npcHpMode || 'bar') === 'bar' ? ' selected' : '') + '>Apenas Barra &amp; Estado (Ileso/Ferido/Crítico)</option>' +
        '<option value="exact"' + (map.npcHpMode === 'exact' ? ' selected' : '') + '>Número Exato (PV / Máx)</option>' +
        '</select>' +
        '</div>' +
        '<button type="button" class="bt gold" data-vtt-act="save-settings">Salvar Ajustes da Mesa</button>' +
        '</div>';
    }
  }

  // ── Popover Contextual do Token ───────────────────────────────────────────
  function renderPopover() {
    if (!els.popover) return;
    const map = getMap();
    const tok = (map.tokens || []).find(function (t) { return t.id === selectedTokId; });
    if (!tok) {
      els.popover.hidden = true;
      els.popover.innerHTML = '';
      return;
    }

    const master = App.isMaster();
    const condSet = new Set(tok.conditions || []);

    if (!master) {
      // Jogadores veem cartão informativo rápido do token clicado
      const statusTxt = tok.kind === 'player'
        ? 'PV ' + (tok.hp ?? 0) + '/' + (tok.mhp ?? 0) + ' · CA ' + (tok.ac ?? 10)
        : (tok.hp !== undefined ? 'PV ' + tok.hp + '/' + tok.mhp : (tok.hpStatus ? 'Estado: ' + tok.hpStatus : 'Criatura em cena'));
      const condLabels = (tok.conditions || []).map(function (id) {
        const c = App.CONDITIONS.find(function (x) { return x.id === id; });
        return c ? c.icon + ' ' + c.label : '';
      }).filter(Boolean).join(' · ');

      els.popover.hidden = false;
      els.popover.innerHTML =
        '<div class="pop-head"><strong>' + App.esc(tok.name) + '</strong><button type="button" class="bt sm x" data-pop-act="close">×</button></div>' +
        '<div style="font:.84rem var(--tp);color:#f3e2be">' + App.esc(statusTxt) + '</div>' +
        (condLabels ? '<div style="font-size:.82rem;color:var(--mu)">' + App.esc(condLabels) + '</div>' : '');
      positionPopover();
      return;
    }

    // Mestre vê painel completo de edição rápida
    els.popover.hidden = false;
    els.popover.innerHTML =
      '<div class="pop-head">' +
      '<strong>' + App.esc(tok.name) + (tok.hidden ? ' 👁️' : '') + '</strong>' +
      '<button type="button" class="bt sm x" data-pop-act="close">×</button>' +
      '</div>' +

      (tok.kind === 'npc'
        ? '<div class="pop-hp-row">' +
          '<button type="button" class="bt sm" data-pop-hp="-5">-5</button>' +
          '<button type="button" class="bt sm" data-pop-hp="-1">-1</button>' +
          '<input type="number" id="pop-hp-val" value="' + (tok.hp ?? 0) + '" title="Vida atual">' +
          '<span class="mu">/</span>' +
          '<input type="number" id="pop-mhp-val" min="1" value="' + (tok.mhp ?? 1) + '" title="Vida máxima">' +
          '<button type="button" class="bt sm" data-pop-hp="1">+1</button>' +
          '<button type="button" class="bt sm" data-pop-hp="5">+5</button>' +
          '</div>' +
          '<div style="font:.76rem var(--tp);color:var(--mu)">CA ' + (tok.ac ?? 12) + ' · Mov ' + (tok.speed ?? 9) + 'm · Init ' + App.formatSigned(tok.initBonus || 0) + (tok.note ? ' · ' + App.esc(tok.note) : '') + '</div>'
        : '<div style="font:.8rem var(--tp);color:var(--mu)">Jogador · PV ' + (tok.hp ?? 0) + '/' + (tok.mhp ?? 0) + ' · CA ' + (tok.ac ?? 10) + ' · Mov ' + (tok.speed ?? 9) + 'm</div>') +

      '<div class="pop-cond-grid">' +
      App.CONDITIONS.map(function (c) {
        return '<button type="button" class="pop-cond-btn' + (condSet.has(c.id) ? ' on' : '') + '" data-pop-cond="' + c.id + '" title="' + App.esc(c.label) + '"><span>' + c.icon + '</span><span>' + App.esc(c.label.slice(0, 7)) + '</span></button>';
      }).join('') +
      '</div>' +

      '<div class="pop-row">' +
      '<span style="font:.76rem var(--tp);color:var(--mu)">Tam:</span>' +
      [1, 2, 3, 4].map(function (sz) {
        return '<button type="button" class="bt sm ' + ((Number(tok.size) || 1) === sz ? 'gold' : '') + '" data-pop-size="' + sz + '">' + sz + '×' + sz + '</button>';
      }).join('') +
      '</div>' +

      '<div class="pop-colors">' +
      TOKEN_COLORS.map(function (col) {
        return '<button type="button" class="pop-swatch' + (tok.color === col ? ' on' : '') + '" style="background:' + col + '" data-pop-col="' + col + '" title="Cor do anel"></button>';
      }).join('') +
      '</div>' +

      '<div class="pop-row" style="justify-content:space-between;padding-top:4px;border-top:1px dashed rgba(208,170,112,.25)">' +
      '<button type="button" class="bt sm" data-pop-act="toggle-hidden" title="Atalho: H">' + (tok.hidden ? '☀️ Revelar' : '👁️ Ocultar') + '</button>' +
      (tok.kind === 'npc' ? '<button type="button" class="bt sm" data-pop-act="duplicate">📋 Duplicar</button>' : '') +
      '<button type="button" class="bt sm danger" data-pop-act="remove">🗑️</button>' +
      '</div>';

    positionPopover();
  }

  function positionPopover() {
    if (!els.popover || els.popover.hidden || !els.viewport || window.innerWidth <= 760) return;
    const map = getMap();
    const tok = (map.tokens || []).find(function (t) { return t.id === selectedTokId; });
    if (!tok) return;
    const pos = pctToStagePx(tok.x, tok.y);
    const sx = cam.x + pos.x * cam.scale;
    const sy = cam.y + pos.y * cam.scale;
    const rect = els.viewport.getBoundingClientRect();
    const popW = 296;
    const popH = els.popover.offsetHeight || 280;
    const maxRight = rect.width - (drawerOpen ? 356 : 16) - popW;
    const left = App.clamp(sx + 34, 68, Math.max(68, maxRight));
    const top = App.clamp(sy - popH / 2, 64, Math.max(64, rect.height - popH - 18));
    els.popover.style.left = Math.round(left) + 'px';
    els.popover.style.top = Math.round(top) + 'px';
  }

  // ── Permissão de Arraste de Token ─────────────────────────────────────────
  function canUserMoveToken(tok) {
    if (!tok) return { ok: false };
    if (App.isMaster()) return { ok: true, remaining: Infinity };
    const me = App.getUser();
    if (!me || tok.owner !== me.id) {
      return { ok: false, reason: 'Você só pode mover seu próprio personagem.' };
    }
    const map = getMap();
    const combat = getCombat();
    if (combat.phase === 'idle') {
      if (map.freeMove === false) {
        return { ok: false, reason: 'O Mestre travou o movimento fora de combate.' };
      }
      return { ok: true, remaining: Infinity };
    }
    if (combat.phase === 'rolling') {
      return { ok: false, reason: 'Aguarde todos rolarem a iniciativa.' };
    }
    const cur = window.PlayModule ? window.PlayModule.getCurrentTurnEntry() : null;
    if (!cur || cur.tokenId !== tok.id) {
      return { ok: false, reason: 'Aguarde o seu turno para se mover.' };
    }
    const rem = Math.max(0, cur.limit - cur.moved);
    if (rem <= 0.1) {
      return { ok: false, reason: 'Seu deslocamento neste turno acabou.' };
    }
    return { ok: true, remaining: rem };
  }

  // ── Eventos do Viewport (Pan, Zoom, Pinch, Arraste, Régua, Ping, Névoa) ───
  function bindViewportEvents() {
    const vp = els.viewport;
    if (!vp) return;

    vp.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    // Zoom suave no cursor
    vp.addEventListener('wheel', function (e) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAtPoint(factor, e.clientX, e.clientY);
    }, { passive: false });

    vp.addEventListener('pointerdown', function (e) {
      if (!mounted) return;
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Gesto de pinça (2 dedos no celular/tablet)
      if (activePointers.size === 2) {
        dragTok = null;
        panState = null;
        fogStroke = null;
        fogRectState = null;
        const pts = Array.from(activePointers.values());
        pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          camX: cam.x,
          camY: cam.y,
          scale: cam.scale
        };
        return;
      }

      // Pan com botão direito, botão do meio, tecla Espaço ou ferramenta Pan
      if (e.button === 1 || e.button === 2 || spaceDown || activeTool === 'pan') {
        vp.setPointerCapture(e.pointerId);
        panState = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y };
        updateViewportCursor();
        return;
      }

      if (e.button !== 0) return;

      const stagePt = clientToStagePx(e.clientX, e.clientY);
      const pctPt = stagePxToPct(stagePt.x, stagePt.y);

      // Ferramenta Ping
      if (activeTool === 'ping') {
        sendPingAt(pctPt.x, pctPt.y);
        return;
      }

      // Ferramenta Régua / Áreas
      if (activeTool === 'ruler') {
        vp.setPointerCapture(e.pointerId);
        measureState = { pointerId: e.pointerId, sx: pctPt.x, sy: pctPt.y };
        drawMeasureOverlay(pctPt.x, pctPt.y, pctPt.x, pctPt.y, rulerShape);
        return;
      }

      // Ferramentas de Névoa (Mestre)
      if (App.isMaster() && (activeTool === 'fog-reveal' || activeTool === 'fog-cover')) {
        vp.setPointerCapture(e.pointerId);
        App.Sync.lockMap(8000);
        const map = getMap();
        map.fog = map.fog || { on: true, ops: [] };
        map.fog.on = true;
        fogStroke = {
          pointerId: e.pointerId,
          stroke: {
            shape: 'brush',
            mode: activeTool === 'fog-reveal' ? 'reveal' : 'cover',
            r: fogBrushPct,
            pts: [[Number(pctPt.x.toFixed(2)), Number(pctPt.y.toFixed(2))]]
          }
        };
        renderFogCanvas(fogStroke.stroke);
        return;
      }

      if (App.isMaster() && (activeTool === 'fog-rect-reveal' || activeTool === 'fog-rect-cover')) {
        vp.setPointerCapture(e.pointerId);
        App.Sync.lockMap(8000);
        fogRectState = {
          pointerId: e.pointerId,
          mode: activeTool === 'fog-rect-reveal' ? 'reveal' : 'cover',
          sx: pctPt.x,
          sy: pctPt.y,
          cx: pctPt.x,
          cy: pctPt.y
        };
        els.fogRect.hidden = false;
        els.fogRect.classList.toggle('cover', fogRectState.mode === 'cover');
        updateFogRectPreview();
        return;
      }

      // Ferramenta Mover / Selecionar Token
      const tokEl = e.target.closest('.vtt-tok');
      if (tokEl) {
        const map = getMap();
        const tok = (map.tokens || []).find(function (t) { return t.id === tokEl.dataset.tokId; });
        if (!tok) return;

        vp.setPointerCapture(e.pointerId);
        const perm = canUserMoveToken(tok);
        dragTok = {
          pointerId: e.pointerId,
          tok: tok,
          el: tokEl,
          canMove: perm.ok,
          denyReason: perm.reason || '',
          remaining: perm.remaining,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origX: tok.x,
          origY: tok.y,
          curX: tok.x,
          curY: tok.y,
          moved: false
        };
        return;
      }

      // Clique no fundo vazio: desmarca token e permite arrastar o mapa
      if (selectedTokId) {
        selectedTokId = '';
        renderTokensLayer();
        renderPopover();
        if (drawerTab === 'scene') renderDrawerBody();
      }
      vp.setPointerCapture(e.pointerId);
      panState = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y };
      updateViewportCursor();
    });

    vp.addEventListener('pointermove', function (e) {
      if (!mounted) return;
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // Pinch zoom/pan
      if (pinchStart && activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = vp.getBoundingClientRect();
        const wx = (pinchStart.midX - rect.left - pinchStart.camX) / pinchStart.scale;
        const wy = (pinchStart.midY - rect.top - pinchStart.camY) / pinchStart.scale;
        const nextScale = App.clamp(pinchStart.scale * (dist / Math.max(10, pinchStart.dist)), 0.2, 4);
        cam.scale = nextScale;
        cam.x = (midX - rect.left) - wx * nextScale;
        cam.y = (midY - rect.top) - wy * nextScale;
        applyCamera();
        return;
      }

      if (panState && panState.pointerId === e.pointerId) {
        cam.x = panState.cx + (e.clientX - panState.sx);
        cam.y = panState.cy + (e.clientY - panState.sy);
        applyCamera();
        return;
      }

      const stagePt = clientToStagePx(e.clientX, e.clientY);
      const pctPt = stagePxToPct(stagePt.x, stagePt.y);

      if (measureState && measureState.pointerId === e.pointerId) {
        drawMeasureOverlay(measureState.sx, measureState.sy, pctPt.x, pctPt.y, rulerShape);
        return;
      }

      if (fogStroke && fogStroke.pointerId === e.pointerId) {
        const pts = fogStroke.stroke.pts;
        const last = pts[pts.length - 1];
        if (Math.hypot(pctPt.x - last[0], pctPt.y - last[1]) >= 0.7) {
          pts.push([Number(pctPt.x.toFixed(2)), Number(pctPt.y.toFixed(2))]);
          renderFogCanvas(fogStroke.stroke);
        }
        return;
      }

      if (fogRectState && fogRectState.pointerId === e.pointerId) {
        fogRectState.cx = pctPt.x;
        fogRectState.cy = pctPt.y;
        updateFogRectPreview();
        return;
      }

      if (dragTok && dragTok.pointerId === e.pointerId) {
        const moveDist = Math.hypot(e.clientX - dragTok.startClientX, e.clientY - dragTok.startClientY);
        if (!dragTok.moved && moveDist < 5) return;

        if (!dragTok.canMove) {
          if (!dragTok.warned) {
            dragTok.warned = true;
            if (dragTok.denyReason) App.toast(dragTok.denyReason, 'err');
          }
          return;
        }

        if (!dragTok.moved) {
          dragTok.moved = true;
          App.Sync.lockMap(8000);
          dragTok.el.classList.add('dragging');
          if (els.popover) els.popover.hidden = true;
        }

        const map = getMap();
        const target = e.altKey
          ? { x: App.clamp(pctPt.x, 1, 99), y: App.clamp(pctPt.y, 1, 99) }
          : snapPctToGrid(pctPt.x, pctPt.y, dragTok.tok.size, map);

        dragTok.curX = target.x;
        dragTok.curY = target.y;
        dragTok.el.style.left = target.x + '%';
        dragTok.el.style.top = target.y + '%';

        const meters = distMetersBetweenPct(dragTok.origX, dragTok.origY, target.x, target.y, map);
        let extra = '';
        if (Number.isFinite(dragTok.remaining)) {
          const left = Math.round((dragTok.remaining - meters) * 10) / 10;
          extra = left >= 0 ? 'resta ' + left + 'm' : 'EXCEDE LIMITE!';
        }
        drawMeasureOverlay(dragTok.origX, dragTok.origY, target.x, target.y, 'line', extra);
      }
    });

    const endPointer = async function (e) {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStart = null;

      if (panState && panState.pointerId === e.pointerId) {
        panState = null;
        updateViewportCursor();
        return;
      }

      if (measureState && measureState.pointerId === e.pointerId) {
        measureState = null;
        clearMeasureOverlay();
        return;
      }

      if (fogStroke && fogStroke.pointerId === e.pointerId) {
        const stroke = fogStroke.stroke;
        fogStroke = null;
        const map = getMap();
        map.fog = map.fog || { on: true, ops: [] };
        map.fog.on = true;
        map.fog.ops.push(stroke);
        renderFogCanvas();
        renderSubbar();
        try {
          await App.api('vtt/fog', 'POST', { stroke: stroke });
          App.Sync.unlockMap();
          App.Sync.forceRefresh(false);
        } catch (err) {
          App.Sync.unlockMap();
          App.toast(err.message || 'Erro ao salvar névoa.', 'err');
        }
        return;
      }

      if (fogRectState && fogRectState.pointerId === e.pointerId) {
        const st = fogRectState;
        fogRectState = null;
        els.fogRect.hidden = true;
        const x = Math.min(st.sx, st.cx);
        const y = Math.min(st.sy, st.cy);
        const w = Math.abs(st.cx - st.sx);
        const h = Math.abs(st.cy - st.sy);
        if (w >= 0.6 && h >= 0.6) {
          const stroke = {
            shape: 'rect',
            mode: st.mode,
            x: Number(x.toFixed(2)),
            y: Number(y.toFixed(2)),
            w: Number(w.toFixed(2)),
            h: Number(h.toFixed(2))
          };
          const map = getMap();
          map.fog = map.fog || { on: true, ops: [] };
          map.fog.on = true;
          map.fog.ops.push(stroke);
          renderFogCanvas();
          renderSubbar();
          try {
            await App.api('vtt/fog', 'POST', { stroke: stroke });
            App.Sync.unlockMap();
            App.Sync.forceRefresh(false);
          } catch (err) {
            App.Sync.unlockMap();
            App.toast(err.message || 'Erro ao salvar névoa.', 'err');
          }
        } else {
          App.Sync.unlockMap();
        }
        return;
      }

      if (dragTok && dragTok.pointerId === e.pointerId) {
        const d = dragTok;
        dragTok = null;
        clearMeasureOverlay();
        d.el.classList.remove('dragging');

        if (!d.moved) {
          // Clique simples: abre popover do token
          selectedTokId = selectedTokId === d.tok.id ? '' : d.tok.id;
          renderTokensLayer();
          renderPopover();
          if (drawerTab === 'scene') renderDrawerBody();
          return;
        }

        const map = getMap();
        const meters = distMetersBetweenPct(d.origX, d.origY, d.curX, d.curY, map);
        if (Number.isFinite(d.remaining) && meters > d.remaining + 0.25) {
          d.el.style.left = d.origX + '%';
          d.el.style.top = d.origY + '%';
          App.Sync.unlockMap();
          App.toast('Distância excede o movimento restante do seu turno.', 'err');
          return;
        }

        d.tok.x = Number(d.curX.toFixed(2));
        d.tok.y = Number(d.curY.toFixed(2));
        try {
          await App.api('vtt/move', 'POST', {
            id: d.tok.id,
            x: d.tok.x,
            y: d.tok.y,
            aspect: stageSize.h / stageSize.w
          });
          App.Sync.unlockMap();
          App.Sync.forceRefresh(false);
        } catch (err) {
          d.tok.x = d.origX;
          d.tok.y = d.origY;
          d.el.style.left = d.origX + '%';
          d.el.style.top = d.origY + '%';
          App.Sync.unlockMap();
          App.toast(err.message || 'Movimento bloqueado pelo servidor.', 'err');
        }
      }
    };

    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);
  }

  function updateFogRectPreview() {
    if (!fogRectState || !els.fogRect) return;
    const x = Math.min(fogRectState.sx, fogRectState.cx);
    const y = Math.min(fogRectState.sy, fogRectState.cy);
    const w = Math.abs(fogRectState.cx - fogRectState.sx);
    const h = Math.abs(fogRectState.cy - fogRectState.sy);
    els.fogRect.style.left = x + '%';
    els.fogRect.style.top = y + '%';
    els.fogRect.style.width = w + '%';
    els.fogRect.style.height = h + '%';
  }

  // ── Ações da Mesa na API ──────────────────────────────────────────────────
  async function sendTableOp(payload) {
    try {
      const res = await App.api('vtt/table', 'POST', payload);
      if (res.map) {
        App.Sync.state.map = res.map;
        renderAllVttParts();
      }
      App.Sync.forceRefresh(false);
    } catch (err) {
      App.toast(err.message || 'Erro ao atualizar a mesa.', 'err');
    }
  }

  async function sendFogOp(op) {
    try {
      await App.api('vtt/fog', 'POST', { op: op });
      await App.Sync.forceRefresh(false);
    } catch (err) {
      App.toast(err.message || 'Erro ao alterar névoa.', 'err');
    }
  }

  // ── Biblioteca de Mapas, NPCs & Encontros (Mestre) ────────────────────────
  function blankMap() {
    return {
      id: 'map_' + Date.now().toString(36),
      name: '',
      bg: '',
      grid: 24,
      gridColor: '#ffffff',
      gridOpacity: 0.16,
      gridOffsetX: 0,
      gridOffsetY: 0,
      cellMeters: 1.5,
      fogOn: false
    };
  }

  function blankNpc() {
    return {
      id: 'npc_' + Date.now().toString(36),
      name: '',
      avatar: '',
      hp: 15,
      ac: 12,
      speed: 9,
      initBonus: 0,
      size: 1,
      color: '#9e1b1b',
      note: ''
    };
  }

  function blankEncounter() {
    return {
      id: 'enc_' + Date.now().toString(36),
      name: '',
      mapId: '',
      items: [] // [{ npcId, qty }]
    };
  }

  async function saveLibraryPatch(patch, successMsg) {
    try {
      const res = await App.api('vtt/library', 'POST', patch);
      if (res.library) App.Sync.state.library = res.library;
      if (successMsg) App.toast(successMsg, 'ok');
      renderLibraryView();
    } catch (err) {
      App.toast(err.message || 'Erro ao salvar biblioteca.', 'err');
    }
  }

  function renderLibraryView() {
    if (!App.isMaster()) {
      App.setView('table');
      return;
    }
    const app = $('app');
    app.className = 'wrap single';
    const lib = getLibrary();
    const q = libSearch.trim().toLowerCase();

    let bodyHtml = '';

    if (libTab === 'maps') {
      const filtered = lib.maps.filter(function (m) {
        return !q || (m.name || '').toLowerCase().includes(q);
      });
      const formHtml = draftMap
        ? '<section class="pn paper-pn">' +
          '<h2>' + (editMapId ? '✏️ Editar Mapa' : '🗺️ Novo Mapa') + '</h2>' +
          '<div class="vtt-form-grid">' +
          '<div class="vtt-form-full"><label class="lab">Nome da Cena</label><input id="lib-map-name" value="' + App.esc(draftMap.name) + '" placeholder="Ex: Taverna do Corvo"></div>' +
          '<div class="vtt-form-full" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<button type="button" class="bt sm gold" data-lib-act="pick-map-img">🖼️ ' + (draftMap.bg ? 'Trocar Imagem' : 'Enviar Imagem do Mapa') + '</button>' +
          (draftMap.bg ? '<span class="mu" style="font-size:.82rem">Imagem anexada ✓</span>' : '<span class="mu" style="font-size:.82rem">Opcional — pode usar grade vazia</span>') +
          '</div>' +
          '<div><label class="lab">Colunas da Grade</label><input type="number" min="0" max="120" id="lib-map-grid" value="' + (draftMap.grid ?? 24) + '"></div>' +
          '<div><label class="lab">Metros por Quadrado</label><input type="number" step="0.5" min="0.5" max="50" id="lib-map-meters" value="' + (draftMap.cellMeters ?? 1.5) + '"></div>' +
          '<label class="vtt-check vtt-form-full"><input type="checkbox" id="lib-map-fog"' + (draftMap.fogOn ? ' checked' : '') + '> Iniciar cena coberta por Névoa de Guerra</label>' +
          '</div>' +
          '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">' +
          '<button type="button" class="bt sm" data-lib-act="cancel-draft">Cancelar</button>' +
          '<button type="button" class="bt sm gold" data-lib-act="save-map">Salvar Mapa</button>' +
          '</div>' +
          '</section>'
        : '';

      const cardsHtml = filtered.length
        ? '<div class="lib-grid">' +
          filtered.map(function (m) {
            return (
              '<article class="lib-card">' +
              '<div class="lib-thumb">' + (m.bg ? '<img src="' + App.esc(m.bg) + '" alt="">' : '<span>Grade Livre</span>') + '</div>' +
              '<h3 class="lib-card-title">' + App.esc(m.name || 'Sem Nome') + '</h3>' +
              '<div class="lib-card-meta">Grade ' + (m.grid || 0) + ' col · ' + (m.cellMeters || 1.5) + 'm/qd' + (m.fogOn ? ' · 🌫️ Névoa' : '') + '</div>' +
              '<div class="lib-card-acts">' +
              '<button type="button" class="bt sm gold" data-lib-activate="' + App.esc(m.id) + '">▶ Projetar na Mesa</button>' +
              '<button type="button" class="bt sm" data-lib-edit-map="' + App.esc(m.id) + '">Editar</button>' +
              '<button type="button" class="bt sm danger" data-lib-del-map="' + App.esc(m.id) + '">×</button>' +
              '</div>' +
              '</article>'
            );
          }).join('') +
          '</div>'
        : '<p class="mu">Nenhum mapa encontrado. Clique em "+ Novo Mapa" para criar sua primeira cena.</p>';

      bodyHtml = formHtml + cardsHtml;
    }

    if (libTab === 'npcs') {
      const filtered = lib.npcs.filter(function (n) {
        return !q || (n.name || '').toLowerCase().includes(q) || (n.note || '').toLowerCase().includes(q);
      });
      const formHtml = draftNpc
        ? '<section class="pn paper-pn">' +
          '<h2>' + (editNpcId ? '✏️ Editar NPC' : '👹 Novo NPC / Inimigo') + '</h2>' +
          '<div class="vtt-form-grid">' +
          '<div class="vtt-form-full"><label class="lab">Nome</label><input id="lib-npc-name" value="' + App.esc(draftNpc.name) + '" placeholder="Ex: Goblin Arqueiro"></div>' +
          '<div><label class="lab">Vida (PV)</label><input type="number" min="1" id="lib-npc-hp" value="' + (draftNpc.hp ?? 15) + '"></div>' +
          '<div><label class="lab">Defesa (CA)</label><input type="number" id="lib-npc-ac" value="' + (draftNpc.ac ?? 12) + '"></div>' +
          '<div><label class="lab">Movimento (m)</label><input type="number" step="0.5" min="1" id="lib-npc-speed" value="' + (draftNpc.speed ?? 9) + '"></div>' +
          '<div><label class="lab">Bônus de Iniciativa</label><input type="number" id="lib-npc-init" value="' + (draftNpc.initBonus ?? 0) + '"></div>' +
          '<div><label class="lab">Tamanho (quadrados)</label><select id="lib-npc-size">' +
          [1, 2, 3, 4].map(function (sz) { return '<option value="' + sz + '"' + ((Number(draftNpc.size) || 1) === sz ? ' selected' : '') + '>' + sz + '×' + sz + '</option>'; }).join('') +
          '</select></div>' +
          '<div><label class="lab">Cor do Token</label><input type="color" id="lib-npc-color" value="' + App.esc(draftNpc.color || '#9e1b1b') + '" style="height:34px;padding:2px"></div>' +
          '<div class="vtt-form-full"><label class="lab">Notas Rápidas (Mestre)</label><input id="lib-npc-note" value="' + App.esc(draftNpc.note || '') + '" placeholder="Ex: Arco +4 (1d6+2), vulnerável a fogo"></div>' +
          '<div class="vtt-form-full" style="display:flex;gap:10px;align-items:center">' +
          '<button type="button" class="bt sm gold" data-lib-act="pick-npc-img">🖼️ ' + (draftNpc.avatar ? 'Trocar Retrato' : 'Enviar Retrato') + '</button>' +
          (draftNpc.avatar ? '<span class="mu" style="font-size:.82rem">Retrato anexado ✓</span>' : '') +
          '</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">' +
          '<button type="button" class="bt sm" data-lib-act="cancel-draft">Cancelar</button>' +
          '<button type="button" class="bt sm gold" data-lib-act="save-npc">Salvar NPC</button>' +
          '</div>' +
          '</section>'
        : '';

      const cardsHtml = filtered.length
        ? '<div class="lib-grid">' +
          filtered.map(function (n) {
            return (
              '<article class="lib-card">' +
              '<div style="display:flex;gap:10px;align-items:center">' +
              '<div class="tok-mini-av" style="width:48px;height:48px;--tok-col:' + App.esc(n.color || '#9e1b1b') + '">' +
              (n.avatar ? '<img src="' + App.esc(n.avatar) + '" alt="">' : App.esc((n.name || '?').slice(0, 2).toUpperCase())) +
              '</div>' +
              '<div style="min-width:0;flex:1">' +
              '<h3 class="lib-card-title">' + App.esc(n.name) + '</h3>' +
              '<div class="lib-card-meta">PV ' + (n.hp ?? 15) + ' · CA ' + (n.ac ?? 12) + ' · Mov ' + (n.speed ?? 9) + 'm · Init ' + App.formatSigned(n.initBonus || 0) + '</div>' +
              '</div>' +
              '</div>' +
              (n.note ? '<div style="font-size:.84rem;color:var(--mu)">' + App.esc(n.note) + '</div>' : '') +
              '<div class="lib-card-acts">' +
              '<button type="button" class="bt sm gold" data-lib-spawn="' + App.esc(n.id) + '">+ Invocar</button>' +
              '<button type="button" class="bt sm" data-lib-edit-npc="' + App.esc(n.id) + '">Editar</button>' +
              '<button type="button" class="bt sm" data-lib-dup-npc="' + App.esc(n.id) + '" title="Duplicar ficha de NPC">Duplicar</button>' +
              '<button type="button" class="bt sm danger" data-lib-del-npc="' + App.esc(n.id) + '">×</button>' +
              '</div>' +
              '</article>'
            );
          }).join('') +
          '</div>'
        : '<p class="mu">Nenhum NPC cadastrado. Crie inimigos e aliados para invocá-los na mesa com 1 clique.</p>';

      bodyHtml = formHtml + cardsHtml;
    }

    if (libTab === 'encounters') {
      const filtered = lib.encounters.filter(function (en) {
        return !q || (en.name || '').toLowerCase().includes(q);
      });

      const formHtml = draftEnc
        ? '<section class="pn paper-pn">' +
          '<h2>' + (editEncId ? '✏️ Editar Encontro' : '⚔️ Novo Encontro') + '</h2>' +
          '<div class="vtt-form-grid">' +
          '<div><label class="lab">Nome do Encontro</label><input id="lib-enc-name" value="' + App.esc(draftEnc.name) + '" placeholder="Ex: Emboscada na Ponte"></div>' +
          '<div><label class="lab">Mapa Vinculado (Opcional)</label><select id="lib-enc-map">' +
          '<option value="">— Manter mapa atual —</option>' +
          lib.maps.map(function (m) {
            return '<option value="' + App.esc(m.id) + '"' + (draftEnc.mapId === m.id ? ' selected' : '') + '>' + App.esc(m.name) + '</option>';
          }).join('') +
          '</select></div>' +
          '</div>' +
          '<div style="margin-top:12px">' +
          '<label class="lab">Inimigos neste Encontro</label>' +
          (lib.npcs.length
            ? '<div style="display:flex;gap:6px;margin-bottom:8px"><select id="lib-enc-npc-pick">' +
              lib.npcs.map(function (n) { return '<option value="' + App.esc(n.id) + '">' + App.esc(n.name) + ' (PV ' + n.hp + ')</option>'; }).join('') +
              '</select><input type="number" id="lib-enc-npc-qty" min="1" max="12" value="1" style="width:4.2rem"><button type="button" class="bt sm gold" data-lib-act="enc-add-npc">+ Adicionar</button></div>'
            : '<p class="mu">Cadastre NPCs primeiro na aba Bestiário.</p>') +
          (draftEnc.items.length
            ? draftEnc.items.map(function (it, idx) {
                const npc = lib.npcs.find(function (n) { return n.id === it.npcId; });
                return '<div class="adm-row" style="padding:6px 4px"><span><strong>' + it.qty + '×</strong> ' + App.esc(npc ? npc.name : 'NPC removido') + '</span><button type="button" class="bt sm x" data-enc-rem-idx="' + idx + '">×</button></div>';
              }).join('')
            : '<p class="mu" style="margin:4px 0">Nenhum inimigo adicionado ainda.</p>') +
          '</div>' +
          '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">' +
          '<button type="button" class="bt sm" data-lib-act="cancel-draft">Cancelar</button>' +
          '<button type="button" class="bt sm gold" data-lib-act="save-enc">Salvar Encontro</button>' +
          '</div>' +
          '</section>'
        : '';

      const cardsHtml = filtered.length
        ? '<div class="lib-grid">' +
          filtered.map(function (enc) {
            const linkedMap = lib.maps.find(function (m) { return m.id === enc.mapId; });
            const summary = (enc.items || []).map(function (it) {
              const npc = lib.npcs.find(function (n) { return n.id === it.npcId; });
              return it.qty + '× ' + (npc ? npc.name : '?');
            }).join(', ');
            return (
              '<article class="lib-card">' +
              '<h3 class="lib-card-title">' + App.esc(enc.name) + '</h3>' +
              '<div class="lib-card-meta">' + (linkedMap ? '🗺️ ' + App.esc(linkedMap.name) : 'Qualquer mapa') + '</div>' +
              '<div style="font-size:.86rem;color:var(--mu)">' + App.esc(summary || 'Sem NPCs') + '</div>' +
              '<div class="lib-card-acts">' +
              '<button type="button" class="bt sm gold" data-launch-enc="' + App.esc(enc.id) + '">⚔️ Lançar na Mesa</button>' +
              '<button type="button" class="bt sm" data-launch-enc-hidden="' + App.esc(enc.id) + '" title="Lançar todos ocultos">👁️ Oculto</button>' +
              '<button type="button" class="bt sm" data-lib-edit-enc="' + App.esc(enc.id) + '">Editar</button>' +
              '<button type="button" class="bt sm danger" data-lib-del-enc="' + App.esc(enc.id) + '">×</button>' +
              '</div>' +
              '</article>'
            );
          }).join('') +
          '</div>'
        : '<p class="mu">Monte grupos prontos de inimigos (ex: "Emboscada na Estrada") para lançar na mesa com 1 clique.</p>';

      bodyHtml = formHtml + cardsHtml;
    }

    app.innerHTML =
      '<div class="lib-shell">' +
      '<section class="pn">' +
      '<div class="lib-head">' +
      '<div class="drawer-tabs">' +
      '<button type="button" class="bt ' + (libTab === 'maps' ? 'on' : '') + '" data-lib-tab="maps">🗺️ Mapas (' + lib.maps.length + ')</button>' +
      '<button type="button" class="bt ' + (libTab === 'npcs' ? 'on' : '') + '" data-lib-tab="npcs">👹 Bestiário (' + lib.npcs.length + ')</button>' +
      '<button type="button" class="bt ' + (libTab === 'encounters' ? 'on' : '') + '" data-lib-tab="encounters">⚔️ Encontros (' + lib.encounters.length + ')</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
      '<input class="lib-search" id="lib-search-inp" value="' + App.esc(libSearch) + '" placeholder="🔍 Buscar por nome...">' +
      '<button type="button" class="bt gold sm" data-lib-act="new-entry">+ Novo</button>' +
      '</div>' +
      '</div>' +
      '</section>' +
      bodyHtml +
      '</div>';
  }

  async function launchEncounterById(encId, spawnHidden) {
    const lib = getLibrary();
    const enc = lib.encounters.find(function (e) { return e.id === encId; });
    if (!enc) return;

    if (enc.mapId) {
      const m = lib.maps.find(function (x) { return x.id === enc.mapId; });
      if (m) {
        await App.api('vtt/table', 'POST', { op: 'activate_map', map: m, keepTokens: false, keepFog: false });
      }
    }

    const pack = (enc.items || []).map(function (it) {
      const npc = lib.npcs.find(function (n) { return n.id === it.npcId; });
      return npc ? { npc: npc, qty: it.qty } : null;
    }).filter(Boolean);

    if (pack.length) {
      await App.api('vtt/table', 'POST', { op: 'load_encounter', npcs: pack, hidden: Boolean(spawnHidden) });
    }
    App.toast('Encontro "' + enc.name + '" lançado na mesa!', 'ok');
    await App.Sync.forceRefresh(false);
    if (App.getView() !== 'table') App.setView('table');
  }

  // ── Delegação Global de Eventos (VTT + Biblioteca) ────────────────────────
  document.addEventListener('input', function (e) {
    const t = e.target;
    if (t.id === 'fog-size-range') {
      fogBrushPct = Number(t.value) || 5;
    } else if (t.id === 'lib-search-inp') {
      libSearch = t.value;
      renderLibraryView();
      const restored = $('lib-search-inp');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(libSearch.length, libSearch.length);
      }
    } else if (t.id === 'cfg-gop' && els.grid) {
      const map = getMap();
      map.gridOpacity = Number(t.value);
      renderGridStyle();
    }
  });

  document.addEventListener('change', function (e) {
    const t = e.target;
    if ((t.id === 'pop-hp-val' || t.id === 'pop-mhp-val') && selectedTokId && App.isMaster()) {
      const hpEl = $('pop-hp-val');
      const mhpEl = $('pop-mhp-val');
      sendTableOp({
        op: 'update_token',
        id: selectedTokId,
        hp: hpEl ? Number(hpEl.value) : undefined,
        mhp: mhpEl ? Number(mhpEl.value) : undefined
      });
    }
  });

  document.addEventListener('click', async function (e) {
    // ── Controles do VTT ──
    const toolBtn = e.target.closest('[data-tool]');
    if (toolBtn) {
      activeTool = toolBtn.dataset.tool;
      renderDock();
      renderSubbar();
      updateViewportCursor();
      return;
    }

    const rShapeBtn = e.target.closest('[data-ruler-shape]');
    if (rShapeBtn) {
      rulerShape = rShapeBtn.dataset.rulerShape;
      renderSubbar();
      return;
    }

    const fogBtn = e.target.closest('[data-fog-op]');
    if (fogBtn) {
      const op = fogBtn.dataset.fogOp;
      if (op === 'cover_all' || op === 'reveal_all') {
        const ok = await App.confirm({
          title: op === 'cover_all' ? 'Cobrir Todo o Mapa' : 'Revelar Todo o Mapa',
          message: op === 'cover_all'
            ? 'Isso cobrirá toda a cena com Névoa de Guerra novamente.'
            : 'Isso removerá toda a Névoa de Guerra visível aos jogadores.',
          confirmText: 'Confirmar'
        });
        if (!ok) return;
      }
      sendFogOp(op);
      return;
    }

    const dTab = e.target.closest('[data-drawer-tab]');
    if (dTab) {
      drawerTab = dTab.dataset.drawerTab;
      renderDrawerChrome();
      renderDrawerBody();
      return;
    }

    const selTokRow = e.target.closest('[data-select-tok]');
    if (selTokRow && !e.target.closest('button')) {
      focusTokenById(selTokRow.dataset.selectTok);
      renderDrawerBody();
      return;
    }

    const qhp = e.target.closest('[data-quick-hp]');
    if (qhp) {
      const parts = qhp.dataset.quickHp.split(':');
      sendTableOp({ op: 'update_token', id: parts[0], hpDelta: Number(parts[1]) || 0 });
      return;
    }

    const togPl = e.target.closest('[data-toggle-player]');
    if (togPl) {
      const parts = togPl.dataset.togglePlayer.split(':');
      sendTableOp({ op: parts[1] === 'remove' ? 'remove_player' : 'put_player', playerId: parts[0] });
      return;
    }

    const spNpc = e.target.closest('[data-spawn-npc]');
    if (spNpc) {
      const npc = getLibrary().npcs.find(function (n) { return n.id === spNpc.dataset.spawnNpc; });
      if (npc) sendTableOp({ op: 'spawn_npc', npc: npc, hidden: false });
      return;
    }

    const spNpcHid = e.target.closest('[data-spawn-npc-hidden]');
    if (spNpcHid) {
      const npc = getLibrary().npcs.find(function (n) { return n.id === spNpcHid.dataset.spawnNpcHidden; });
      if (npc) sendTableOp({ op: 'spawn_npc', npc: npc, hidden: true });
      return;
    }

    const launchEnc = e.target.closest('[data-launch-enc]');
    if (launchEnc) {
      launchEncounterById(launchEnc.dataset.launchEnc, false);
      return;
    }

    const launchEncHid = e.target.closest('[data-launch-enc-hidden]');
    if (launchEncHid) {
      launchEncounterById(launchEncHid.dataset.launchEncHidden, true);
      return;
    }

    // Popover do token
    const popHp = e.target.closest('[data-pop-hp]');
    if (popHp && selectedTokId) {
      sendTableOp({ op: 'update_token', id: selectedTokId, hpDelta: Number(popHp.dataset.popHp) || 0 });
      return;
    }

    const popCond = e.target.closest('[data-pop-cond]');
    if (popCond && selectedTokId) {
      const tok = (getMap().tokens || []).find(function (t) { return t.id === selectedTokId; });
      if (!tok) return;
      const cid = popCond.dataset.popCond;
      const list = Array.isArray(tok.conditions) ? tok.conditions.slice() : [];
      const idx = list.indexOf(cid);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(cid);
      sendTableOp({ op: 'update_token', id: selectedTokId, conditions: list });
      return;
    }

    const popSize = e.target.closest('[data-pop-size]');
    if (popSize && selectedTokId) {
      sendTableOp({ op: 'update_token', id: selectedTokId, size: Number(popSize.dataset.popSize) || 1 });
      return;
    }

    const popCol = e.target.closest('[data-pop-col]');
    if (popCol && selectedTokId) {
      sendTableOp({ op: 'update_token', id: selectedTokId, color: popCol.dataset.popCol });
      return;
    }

    const popAct = e.target.closest('[data-pop-act]');
    if (popAct) {
      const act = popAct.dataset.popAct;
      if (act === 'close') {
        selectedTokId = '';
        renderTokensLayer();
        renderPopover();
      } else if (act === 'toggle-hidden' && selectedTokId) {
        const tok = (getMap().tokens || []).find(function (t) { return t.id === selectedTokId; });
        if (tok) sendTableOp({ op: 'update_token', id: selectedTokId, hidden: !tok.hidden });
      } else if (act === 'duplicate' && selectedTokId) {
        sendTableOp({ op: 'duplicate_token', id: selectedTokId });
      } else if (act === 'remove' && selectedTokId) {
        const ok = await App.confirm({
          title: 'Remover Token',
          message: 'Retirar este token da mesa?',
          confirmText: 'Remover',
          danger: true
        });
        if (!ok) return;
        const idToRemove = selectedTokId;
        selectedTokId = '';
        sendTableOp({ op: 'remove_token', id: idToRemove });
      }
      return;
    }

    // Ações gerais do VTT
    const vttAct = e.target.closest('[data-vtt-act]');
    if (vttAct) {
      const act = vttAct.dataset.vttAct;
      if (act === 'toggle-drawer') {
        drawerOpen = !drawerOpen;
        renderDrawerChrome();
        positionPopover();
      } else if (act === 'toggle-snap') {
        App.setPref('snapGrid', !App.prefs.snapGrid);
        renderDock();
        App.toast(App.prefs.snapGrid ? 'Encaixe na grade ativado.' : 'Movimento livre (sem grade).');
      } else if (act === 'zoom-in') {
        zoomAtPoint(1.22);
      } else if (act === 'zoom-out') {
        zoomAtPoint(1 / 1.22);
      } else if (act === 'fit-screen') {
        fitToScreen();
      } else if (act === 'clear-npcs') {
        const ok = await App.confirm({
          title: 'Limpar NPCs',
          message: 'Remover todos os inimigos e NPCs da mesa atual (mantendo os jogadores)?',
          confirmText: 'Limpar',
          danger: true
        });
        if (ok) sendTableOp({ op: 'clear_npcs' });
      } else if (act === 'save-settings') {
        sendTableOp({
          op: 'update_map_settings',
          grid: Number($('cfg-grid').value) || 0,
          cellMeters: Number($('cfg-meters').value) || 1.5,
          gridOffsetX: Number($('cfg-ox').value) || 0,
          gridOffsetY: Number($('cfg-oy').value) || 0,
          gridColor: $('cfg-gcol').value || '#ffffff',
          gridOpacity: Number($('cfg-gop').value),
          freeMove: Boolean($('cfg-freemove').checked),
          npcHpMode: $('cfg-npchp').value
        });
        App.toast('Ajustes da mesa salvos!', 'ok');
      }
      return;
    }

    // ── Controles da Biblioteca ──
    const libTabBtn = e.target.closest('[data-lib-tab]');
    if (libTabBtn) {
      libTab = libTabBtn.dataset.libTab;
      draftMap = null;
      draftNpc = null;
      draftEnc = null;
      editMapId = '';
      editNpcId = '';
      editEncId = '';
      renderLibraryView();
      return;
    }

    const libAct = e.target.closest('[data-lib-act]');
    if (libAct) {
      const act = libAct.dataset.libAct;
      const lib = getLibrary();

      if (act === 'new-entry') {
        editMapId = '';
        editNpcId = '';
        editEncId = '';
        if (libTab === 'maps') draftMap = blankMap();
        else if (libTab === 'npcs') draftNpc = blankNpc();
        else draftEnc = blankEncounter();
        renderLibraryView();
      } else if (act === 'cancel-draft') {
        draftMap = null;
        draftNpc = null;
        draftEnc = null;
        editMapId = '';
        editNpcId = '';
        editEncId = '';
        renderLibraryView();
      } else if (act === 'pick-map-img' && draftMap) {
        pickVttImage({ maxDim: 2200, quality: 0.84 }, function (url) {
          draftMap.bg = url;
          renderLibraryView();
        });
      } else if (act === 'pick-npc-img' && draftNpc) {
        pickVttImage({ maxDim: 512, quality: 0.85 }, function (url) {
          draftNpc.avatar = url;
          renderLibraryView();
        });
      } else if (act === 'save-map' && draftMap) {
        draftMap.name = ($('lib-map-name').value || '').trim() || 'Mapa sem nome';
        draftMap.grid = Number($('lib-map-grid').value) || 0;
        draftMap.cellMeters = Number($('lib-map-meters').value) || 1.5;
        draftMap.fogOn = Boolean($('lib-map-fog').checked);
        const list = lib.maps.slice();
        const idx = list.findIndex(function (x) { return x.id === draftMap.id; });
        if (idx >= 0) list[idx] = draftMap;
        else list.push(draftMap);
        draftMap = null;
        editMapId = '';
        saveLibraryPatch({ maps: list }, 'Mapa salvo na biblioteca!');
      } else if (act === 'save-npc' && draftNpc) {
        draftNpc.name = ($('lib-npc-name').value || '').trim() || 'NPC sem nome';
        draftNpc.hp = Math.max(1, Number($('lib-npc-hp').value) || 15);
        draftNpc.ac = Number($('lib-npc-ac').value) || 12;
        draftNpc.speed = Math.max(1, Number($('lib-npc-speed').value) || 9);
        draftNpc.initBonus = Number($('lib-npc-init').value) || 0;
        draftNpc.size = Number($('lib-npc-size').value) || 1;
        draftNpc.color = $('lib-npc-color').value || '#9e1b1b';
        draftNpc.note = ($('lib-npc-note').value || '').trim();
        const list = lib.npcs.slice();
        const idx = list.findIndex(function (x) { return x.id === draftNpc.id; });
        if (idx >= 0) list[idx] = draftNpc;
        else list.push(draftNpc);
        draftNpc = null;
        editNpcId = '';
        saveLibraryPatch({ npcs: list }, 'NPC salvo no bestiário!');
      } else if (act === 'enc-add-npc' && draftEnc) {
        const pick = $('lib-enc-npc-pick');
        const qtyEl = $('lib-enc-npc-qty');
        if (pick && pick.value) {
          draftEnc.name = ($('lib-enc-name').value || '').trim();
          draftEnc.mapId = ($('lib-enc-map').value || '');
          draftEnc.items.push({ npcId: pick.value, qty: App.clamp(Number(qtyEl.value) || 1, 1, 12) });
          renderLibraryView();
        }
      } else if (act === 'save-enc' && draftEnc) {
        draftEnc.name = ($('lib-enc-name').value || '').trim() || 'Encontro sem nome';
        draftEnc.mapId = ($('lib-enc-map').value || '');
        const list = lib.encounters.slice();
        const idx = list.findIndex(function (x) { return x.id === draftEnc.id; });
        if (idx >= 0) list[idx] = draftEnc;
        else list.push(draftEnc);
        draftEnc = null;
        editEncId = '';
        saveLibraryPatch({ encounters: list }, 'Encontro salvo!');
      }
      return;
    }

    const encRem = e.target.closest('[data-enc-rem-idx]');
    if (encRem && draftEnc) {
      draftEnc.items.splice(Number(encRem.dataset.encRemIdx), 1);
      renderLibraryView();
      return;
    }

    const actMapBtn = e.target.closest('[data-lib-activate]');
    if (actMapBtn) {
      const m = getLibrary().maps.find(function (x) { return x.id === actMapBtn.dataset.libActivate; });
      if (!m) return;
      const ok = await App.confirm({
        title: 'Projetar Mapa na Mesa',
        message: 'Ativar "' + m.name + '" como cena atual? Os tokens dos jogadores serão mantidos e os NPCs da cena anterior serão removidos.',
        confirmText: 'Projetar'
      });
      if (!ok) return;
      await sendTableOp({ op: 'activate_map', map: m, keepTokens: false, keepFog: false });
      needsAutoFit = true;
      App.toast('Mapa "' + m.name + '" projetado na mesa!', 'ok');
      App.setView('table');
      return;
    }

    const editMapBtn = e.target.closest('[data-lib-edit-map]');
    if (editMapBtn) {
      const m = getLibrary().maps.find(function (x) { return x.id === editMapBtn.dataset.libEditMap; });
      if (m) {
        editMapId = m.id;
        draftMap = Object.assign({}, m);
        renderLibraryView();
      }
      return;
    }

    const delMapBtn = e.target.closest('[data-lib-del-map]');
    if (delMapBtn) {
      const ok = await App.confirm({ title: 'Excluir Mapa', message: 'Remover este mapa da biblioteca?', confirmText: 'Excluir', danger: true });
      if (!ok) return;
      const next = getLibrary().maps.filter(function (x) { return x.id !== delMapBtn.dataset.libDelMap; });
      saveLibraryPatch({ maps: next }, 'Mapa removido.');
      return;
    }

    const libSpawnBtn = e.target.closest('[data-lib-spawn]');
    if (libSpawnBtn) {
      const npc = getLibrary().npcs.find(function (x) { return x.id === libSpawnBtn.dataset.libSpawn; });
      if (npc) {
        await sendTableOp({ op: 'spawn_npc', npc: npc, hidden: false });
        App.toast(npc.name + ' invocado na mesa!', 'ok');
      }
      return;
    }

    const editNpcBtn = e.target.closest('[data-lib-edit-npc]');
    if (editNpcBtn) {
      const n = getLibrary().npcs.find(function (x) { return x.id === editNpcBtn.dataset.libEditNpc; });
      if (n) {
        editNpcId = n.id;
        draftNpc = Object.assign({}, n);
        renderLibraryView();
      }
      return;
    }

    const dupNpcBtn = e.target.closest('[data-lib-dup-npc]');
    if (dupNpcBtn) {
      const lib = getLibrary();
      const src = lib.npcs.find(function (x) { return x.id === dupNpcBtn.dataset.libDupNpc; });
      if (src) {
        const copy = Object.assign({}, src, {
          id: 'npc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4),
          name: src.name + ' (Cópia)'
        });
        saveLibraryPatch({ npcs: lib.npcs.concat([copy]) }, 'NPC duplicado!');
      }
      return;
    }

    const delNpcBtn = e.target.closest('[data-lib-del-npc]');
    if (delNpcBtn) {
      const ok = await App.confirm({ title: 'Excluir NPC', message: 'Remover este NPC do bestiário?', confirmText: 'Excluir', danger: true });
      if (!ok) return;
      const next = getLibrary().npcs.filter(function (x) { return x.id !== delNpcBtn.dataset.libDelNpc; });
      saveLibraryPatch({ npcs: next }, 'NPC removido.');
      return;
    }

    const editEncBtn = e.target.closest('[data-lib-edit-enc]');
    if (editEncBtn) {
      const en = getLibrary().encounters.find(function (x) { return x.id === editEncBtn.dataset.libEditEnc; });
      if (en) {
        editEncId = en.id;
        draftEnc = { id: en.id, name: en.name, mapId: en.mapId || '', items: (en.items || []).map(function (i) { return Object.assign({}, i); }) };
        renderLibraryView();
      }
      return;
    }

    const delEncBtn = e.target.closest('[data-lib-del-enc]');
    if (delEncBtn) {
      const ok = await App.confirm({ title: 'Excluir Encontro', message: 'Remover este encontro da biblioteca?', confirmText: 'Excluir', danger: true });
      if (!ok) return;
      const next = getLibrary().encounters.filter(function (x) { return x.id !== delEncBtn.dataset.libDelEnc; });
      saveLibraryPatch({ encounters: next }, 'Encontro removido.');
    }
  });

  // ── Atalhos de Teclado da Mesa ────────────────────────────────────────────
  document.addEventListener('keydown', function (e) {
    if (!mounted || App.getView() !== 'table') return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space' && !spaceDown) {
      e.preventDefault();
      spaceDown = true;
      updateViewportCursor();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && App.isMaster()) {
      e.preventDefault();
      sendFogOp('undo');
      return;
    }

    if (e.key === 'Escape') {
      if (selectedTokId) {
        selectedTokId = '';
        renderTokensLayer();
        renderPopover();
      } else if (activeTool !== 'move') {
        activeTool = 'move';
        renderDock();
        renderSubbar();
        updateViewportCursor();
      }
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 'm') {
      activeTool = 'move';
      renderDock();
      renderSubbar();
      updateViewportCursor();
    } else if (k === 'r') {
      activeTool = 'ruler';
      renderDock();
      renderSubbar();
      updateViewportCursor();
    } else if (k === 'p') {
      activeTool = 'ping';
      renderDock();
      renderSubbar();
      updateViewportCursor();
    } else if (k === 'h' && selectedTokId && App.isMaster()) {
      const tok = (getMap().tokens || []).find(function (t) { return t.id === selectedTokId; });
      if (tok) sendTableOp({ op: 'update_token', id: selectedTokId, hidden: !tok.hidden });
    }
  });

  document.addEventListener('keyup', function (e) {
    if (e.code === 'Space' && spaceDown) {
      spaceDown = false;
      updateViewportCursor();
    }
  });

  // ── Eventos Globais (Navegação, Sync e Foco de Token) ─────────────────────
  document.addEventListener('app:view', function (e) {
    const view = e.detail.view;
    if (view === 'table') {
      mountTableShell();
      App.Sync.forceRefresh(false);
    } else {
      if (mounted) unmountTableShell();
      if (view === 'library') {
        renderLibraryView();
        App.Sync.forceRefresh(false);
      }
    }
  });

  document.addEventListener('app:sync', function (e) {
    const d = e.detail || {};

    if (mounted && App.getView() === 'table') {
      if (d.mapChanged || d.combatChanged || d.rosterChanged) {
        renderBackground();
        renderGridStyle();
        renderFogCanvas();
        renderTokensLayer();
        renderHudBottom();
        if (drawerTab === 'scene' || drawerTab === 'spawn') renderDrawerBody();
        if (selectedTokId) renderPopover();
      }
      if (d.pingChanged && d.state.ping && d.state.ping.id !== lastPingId) {
        lastPingId = d.state.ping.id;
        showPingEffect(d.state.ping);
      }
    }

    if (App.getView() === 'library' && d.libraryChanged && !draftMap && !draftNpc && !draftEnc) {
      renderLibraryView();
    }
  });

  document.addEventListener('vtt:focus-token', function (e) {
    if (!mounted || App.getView() !== 'table') return;
    if (e.detail && e.detail.tokenId) focusTokenById(e.detail.tokenId);
  });

  document.addEventListener('app:logout', function () {
    unmountTableShell();
    lastPingId = '';
  });
})();
