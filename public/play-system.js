// ============================================================================
// Mesa & Grimório — Sistema de Dados, Combate, Iniciativa & Áudio
// Caminho: public/play-system.js
// ============================================================================
(function () {
  'use strict';

  const App = window.App;
  const DICE_SIDES = [4, 6, 8, 10, 12, 20, 100];

  // ── Estado Local ──────────────────────────────────────────────────────────
  let panelOpen = false;
  let activeTab = 'dice'; // 'dice' | 'combat'
  let selSides = 20;
  let selQty = 1;
  let selMod = 0;
  let selMode = ''; // '' | 'adv' | 'dis'
  let selHidden = false;
  let customExpr = '';
  let customLabel = '';
  let lastRollReq = null;
  let lastSeenDiceId = '';
  let lastTurnKey = '';
  let stripContainer = null;
  let rollPopTimer = null;
  let busy = false;

  // ── Sintetizador de Som Leve (Web Audio API — sem arquivos externos) ──────
  let audioCtx = null;

  function getAudio() {
    if (App.prefs.muted) return null;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playTone(freq, dur, type, vol, delay) {
    const ctx = getAudio();
    if (!ctx) return;
    const now = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(vol || 0.08, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function playDiceSound(entry) {
    if (App.prefs.muted) return;
    // Pequeno som de rolagem
    playTone(190, 0.05, 'square', 0.03, 0);
    playTone(250, 0.05, 'square', 0.03, 0.05);
    playTone(215, 0.06, 'triangle', 0.04, 0.11);

    if (entry && entry.sides === 20 && Array.isArray(entry.kept) && entry.kept.length === 1) {
      if (entry.kept[0] === 20) {
        playTone(523.25, 0.16, 'triangle', 0.09, 0.18);
        playTone(659.25, 0.18, 'triangle', 0.09, 0.28);
        playTone(783.99, 0.28, 'triangle', 0.1, 0.39);
        return;
      }
      if (entry.kept[0] === 1) {
        playTone(220, 0.18, 'sawtooth', 0.06, 0.18);
        playTone(155, 0.28, 'sawtooth', 0.07, 0.34);
        return;
      }
    }
    playTone(340, 0.12, 'triangle', 0.06, 0.18);
  }

  function playTurnChime() {
    if (App.prefs.muted) return;
    playTone(440, 0.14, 'sine', 0.07, 0);
    playTone(587.33, 0.22, 'sine', 0.08, 0.12);
  }

  // ── Acesso ao Estado Sincronizado ─────────────────────────────────────────
  function getCombat() {
    return App.Sync.state.combat || { phase: 'idle', round: 0, turn: 0, order: [], currentTokenId: '' };
  }

  function getDiceLog() {
    return App.Sync.state.dice || [];
  }

  function getMapTokens() {
    const m = App.Sync.state.map;
    return (m && Array.isArray(m.tokens)) ? m.tokens : [];
  }

  function myPendingInitEntries() {
    const c = getCombat();
    const me = App.getUser();
    if (!me || c.phase !== 'rolling') return [];
    return (c.order || []).filter(function (e) {
      return e.init === null && e.alive && (App.isMaster() || e.owner === me.id);
    });
  }

  function currentTurnEntry() {
    const c = getCombat();
    if (c.phase !== 'running') return null;
    if (c.currentTokenId) {
      return (c.order || []).find(function (e) { return e.tokenId === c.currentTokenId; }) || null;
    }
    return (c.order || [])[c.turn] || null;
  }

  function isMyTurnNow() {
    const me = App.getUser();
    const cur = currentTurnEntry();
    if (!me || !cur) return false;
    return App.isMaster() ? cur.kind === 'npc' : cur.owner === me.id;
  }

  function getCurrentExpr() {
    if (customExpr.trim()) return customExpr.trim();
    const base = selQty + 'd' + selSides;
    if (!selMod) return base;
    return base + (selMod > 0 ? '+' : '') + selMod;
  }

  // ── Contêineres Fixos do Play System (FAB + Painel) ───────────────────────
  let fabEl = null;
  let panelEl = null;
  let rollPopEl = null;

  function ensureShell() {
    if (!fabEl) {
      fabEl = document.createElement('div');
      fabEl.className = 'play-fab';
      fabEl.id = 'play-fab';
      document.body.appendChild(fabEl);
    }
    if (!panelEl) {
      panelEl = document.createElement('section');
      panelEl.className = 'play-panel';
      panelEl.id = 'play-panel';
      panelEl.setAttribute('aria-label', 'Painel de Dados e Combate');
      document.body.appendChild(panelEl);
    }
  }

  function hideAll() {
    panelOpen = false;
    if (fabEl) fabEl.hidden = true;
    if (panelEl) panelEl.classList.remove('on');
    if (rollPopEl) {
      rollPopEl.remove();
      rollPopEl = null;
    }
  }

  function renderFab() {
    ensureShell();
    if (!App.getUser()) {
      hideAll();
      return;
    }
    fabEl.hidden = false;

    const c = getCombat();
    const pendingMine = myPendingInitEntries();
    const myTurn = isMyTurnNow();
    const needAlert = (c.phase === 'rolling' && pendingMine.length > 0) || (c.phase === 'running' && myTurn);

    let combatLabel = '⚔️ Combate';
    if (c.phase === 'rolling') {
      combatLabel = pendingMine.length ? '⚔️ Rolar Iniciativa!' : '⚔️ Iniciativa...';
    } else if (c.phase === 'running') {
      const cur = currentTurnEntry();
      combatLabel = myTurn
        ? '⚔️ SEU TURNO!'
        : '⚔️ R' + c.round + (cur ? ' · ' + cur.name.slice(0, 12) : '');
    }

    fabEl.innerHTML =
      '<button type="button" class="bt ' + (panelOpen && activeTab === 'dice' ? 'gold' : '') + '" data-play-open="dice" title="Abrir Mesa de Dados (Atalho: D)">🎲 Dados</button>' +
      '<button type="button" class="bt ' + (needAlert ? 'alert' : (panelOpen && activeTab === 'combat' ? 'gold' : '')) + '" data-play-open="combat" title="Abrir Painel de Combate">' + App.esc(combatLabel) + '</button>';
  }

  // ── Renderização do Painel (Aba Dados / Aba Combate) ──────────────────────
  function formatEntryRolls(entry) {
    if (!entry.rolls || !entry.rolls.length) return '';
    const raw = entry.rolls.join(', ');
    if (entry.mode === 'adv') return '[' + raw + '] (Vantagem → ' + entry.kept[0] + ')';
    if (entry.mode === 'dis') return '[' + raw + '] (Desvantagem → ' + entry.kept[0] + ')';
    return '[' + raw + ']' + (entry.modifier ? ' ' + App.formatSigned(entry.modifier) : '');
  }

  function critClass(entry) {
    if (!entry || entry.sides !== 20 || !entry.kept || entry.kept.length !== 1) return '';
    if (entry.kept[0] === 20) return 'crit';
    if (entry.kept[0] === 1) return 'fumble';
    return '';
  }

  function renderDiceTabHtml() {
    const log = getDiceLog();
    const latestRoll = [].concat(log).reverse().find(function (x) { return x.kind !== 'event'; }) || null;
    const canAdv = !customExpr.trim() && selQty === 1 && selSides === 20;

    let bannerHtml = '';
    if (latestRoll) {
      const cc = critClass(latestRoll);
      bannerHtml =
        '<div class="dice-result-banner">' +
        '<div style="min-width:0">' +
        '<div style="font-size:.82rem;color:var(--mu)">' +
        App.esc(latestRoll.who) + (latestRoll.hidden ? ' · 👁️ Oculta' : '') +
        (latestRoll.label ? ' — <strong style="color:#f6e2a8">' + App.esc(latestRoll.label) + '</strong>' : '') +
        '</div>' +
        '<div style="font:.78rem var(--tp);color:var(--mu)">' + App.esc(latestRoll.expr) + ' ' + App.esc(formatEntryRolls(latestRoll)) + '</div>' +
        '</div>' +
        '<div class="dice-result-total ' + cc + '">' + latestRoll.total + '</div>' +
        '</div>';
    }

    const logItemsHtml = log.length
      ? [].concat(log).reverse().map(function (entry) {
          if (entry.kind === 'event') {
            return '<div class="log-item event-item"><span>📜 ' + App.esc(entry.label) + '</span></div>';
          }
          const cc = critClass(entry);
          return (
            '<div class="log-item' + (entry.hidden ? ' hidden-roll' : '') + '">' +
            '<div style="min-width:0;flex:1">' +
            '<div><strong>' + App.esc(entry.who) + '</strong>' +
            (entry.label ? ' <span class="mu">· ' + App.esc(entry.label) + '</span>' : '') +
            (entry.hidden ? ' <span style="color:#c893eb;font-size:.75rem">👁️ Oculta</span>' : '') +
            '</div>' +
            '<div style="font:.74rem var(--tp);color:var(--mu)">' + App.esc(entry.expr) + ' ' + App.esc(formatEntryRolls(entry)) + '</div>' +
            '</div>' +
            '<button type="button" class="bt sm x" data-repeat-expr="' + App.esc(entry.expr) + '" data-repeat-label="' + App.esc(entry.label) + '" title="Repetir esta rolagem">↻</button>' +
            '<span class="log-total ' + cc + '">' + entry.total + '</span>' +
            '</div>'
          );
        }).join('')
      : '<p class="mu" style="margin:6px 0;text-align:center">Nenhuma rolagem registrada ainda.</p>';

    return (
      bannerHtml +
      '<div class="dice-grid">' +
      DICE_SIDES.map(function (s) {
        return '<button type="button" class="dice-btn ' + (!customExpr.trim() && selSides === s ? 'on' : '') + '" data-dice-side="' + s + '">d' + s + '</button>';
      }).join('') +
      '<button type="button" class="dice-btn" data-play-act="reset-dice" title="Limpar filtros">↺</button>' +
      '</div>' +

      '<div class="vtt-form-grid">' +
      '<div><label class="lab">Quantidade</label><input type="number" min="1" max="20" id="dice-qty" value="' + selQty + '"></div>' +
      '<div><label class="lab">Modificador</label><input type="number" min="-99" max="99" id="dice-mod" value="' + selMod + '"></div>' +
      '</div>' +

      '<div class="dice-expr-row">' +
      '<input id="dice-custom" value="' + App.esc(customExpr) + '" placeholder="Ou fórmula livre: 2d6+1d4+3">' +
      '<input id="dice-label" value="' + App.esc(customLabel) + '" placeholder="Rótulo (ex: Espada)" style="max-width:44%">' +
      '</div>' +

      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px">' +
      '<div style="display:flex;gap:4px">' +
      '<button type="button" class="bt sm ' + (selMode === 'adv' ? 'gold' : '') + '" data-dice-mode="adv"' + (canAdv ? '' : ' disabled title="Disponível para 1d20"') + '>Vantagem</button>' +
      '<button type="button" class="bt sm ' + (selMode === 'dis' ? 'danger' : '') + '" data-dice-mode="dis"' + (canAdv ? '' : ' disabled title="Disponível para 1d20"') + '>Desvant.</button>' +
      '</div>' +
      (App.isMaster()
        ? '<label class="vtt-check"><input type="checkbox" id="dice-hidden"' + (selHidden ? ' checked' : '') + '> 👁️ Oculta</label>'
        : '') +
      '</div>' +

      '<div style="display:flex;gap:6px">' +
      '<button type="button" class="bt gold" style="flex:1" data-play-act="roll-now">🎲 Rolar ' + App.esc(getCurrentExpr()) + '</button>' +
      (lastRollReq ? '<button type="button" class="bt sm" data-play-act="repeat-last" title="Repetir última rolagem">↻ Repetir</button>' : '') +
      '</div>' +

      '<div class="drawer-sec" style="padding:8px">' +
      '<h3>📜 Histórico da Mesa <small>(' + log.length + ')</small></h3>' +
      '<div class="dice-log">' + logItemsHtml + '</div>' +
      '</div>'
    );
  }

  function renderCombatTabHtml() {
    const c = getCombat();
    const master = App.isMaster();
    const me = App.getUser();
    const cur = currentTurnEntry();
    const tokens = getMapTokens();

    let headerHtml = '';
    if (c.phase === 'idle') {
      headerHtml =
        '<div class="drawer-sec" style="text-align:center">' +
        '<strong>Nenhum combate em andamento</strong>' +
        '<p class="mu" style="margin:0;font-size:.86rem">' +
        (master
          ? 'Posicione os jogadores e inimigos na Mesa e clique abaixo para pedir iniciativa.'
          : 'Aguardando o Mestre iniciar o combate. Fora de combate você pode explorar livremente se o Mestre permitir.') +
        '</p>' +
        (master ? '<button type="button" class="bt gold" data-combat-op="start">⚔️ Iniciar Combate</button>' : '') +
        '</div>';
    } else if (c.phase === 'rolling') {
      headerHtml =
        '<div class="drawer-sec">' +
        '<h3>🎲 Rolagem de Iniciativa</h3>' +
        '<p class="mu" style="margin:0;font-size:.84rem">Cada participante deve rolar sua iniciativa para definir a ordem dos turnos.</p>' +
        (master
          ? '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            '<button type="button" class="bt sm gold" data-combat-op="roll_pending">🎲 Rolar Todos Pendentes</button>' +
            '<button type="button" class="bt sm danger" data-combat-op="stop">🛑 Cancelar</button>' +
            '</div>'
          : '') +
        '</div>';
    } else {
      const canEndTurn = cur && (master || (me && cur.owner === me.id));
      const rem = cur ? Math.max(0, Math.round((cur.limit - cur.moved) * 10) / 10) : 0;
      headerHtml =
        '<div class="drawer-sec">' +
        '<h3>⚔️ Rodada ' + c.round + (cur ? ' · ' + App.esc(cur.name) : '') + '</h3>' +
        (cur ? '<div style="font:.82rem var(--tp);color:var(--mu)">Movimento restante: <strong style="color:#f6e2a8">' + rem + 'm</strong> / ' + cur.limit + 'm</div>' : '') +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
        (master ? '<button type="button" class="bt sm" data-combat-op="prev_turn" title="Voltar turno">◀</button>' : '') +
        (canEndTurn ? '<button type="button" class="bt sm gold" style="flex:1" data-combat-op="end_turn">✅ Encerrar Turno ▶</button>' : '') +
        (master ? '<button type="button" class="bt sm danger" data-combat-op="stop">🛑 Encerrar</button>' : '') +
        '</div>' +
        '</div>';
    }

    const orderHtml = (c.order || []).length
      ? '<div style="display:grid;gap:6px">' +
        c.order.map(function (entry) {
          const isCur = c.phase === 'running' && cur && cur.tokenId === entry.tokenId;
          const canRollMine = c.phase === 'rolling' && entry.init === null && entry.alive && (master || (me && entry.owner === me.id));
          const rem = Math.max(0, Math.round((entry.limit - entry.moved) * 10) / 10);
          return (
            '<div class="combat-row' + (isCur ? ' active' : '') + (!entry.alive ? ' dead' : '') + '">' +
            '<button type="button" class="init-av" data-focus-tok="' + App.esc(entry.tokenId) + '" title="Centralizar câmera neste token">' +
            (entry.avatar ? '<img src="' + App.esc(entry.avatar) + '" alt="">' : App.esc((entry.name || '?').slice(0, 2).toUpperCase())) +
            '</button>' +
            '<div style="flex:1;min-width:0">' +
            '<div style="font-size:.88rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><strong>' + App.esc(entry.name) + '</strong>' + (entry.hidden ? ' 👁️' : '') + '</div>' +
            '<div style="font:.73rem var(--tp);color:var(--mu)">' +
            (!entry.alive ? 'Caído' : (isCur ? 'Mov: ' + rem + '/' + entry.limit + 'm' : 'Mod ' + App.formatSigned(entry.mod))) +
            '</div>' +
            '</div>' +
            (canRollMine
              ? '<button type="button" class="bt sm gold" data-roll-init="' + App.esc(entry.tokenId) + '">🎲 Rolar</button>'
              : (master
                  ? '<input type="number" class="combat-init-input" data-edit-init="' + App.esc(entry.tokenId) + '" value="' + (entry.init === null ? '' : entry.init) + '" placeholder="—" title="Editar iniciativa">'
                  : '<span class="init-score" style="min-width:1.8rem;text-align:right">' + (entry.init === null ? '—' : entry.init) + '</span>')) +
            (master ? '<button type="button" class="bt sm x" data-rem-comb="' + App.esc(entry.tokenId) + '" title="Remover do combate">×</button>' : '') +
            '</div>'
          );
        }).join('') +
        '</div>'
      : '';

    // Reforços (tokens na mesa que ainda não estão na iniciativa)
    let reinforceHtml = '';
    if (master && c.phase !== 'idle') {
      const inCombatIds = new Set((c.order || []).map(function (e) { return e.tokenId; }));
      const available = tokens.filter(function (t) {
        return !inCombatIds.has(t.id) && (t.kind !== 'npc' || Number(t.hp) > 0);
      });
      if (available.length) {
        reinforceHtml =
          '<div class="drawer-sec">' +
          '<h3>➕ Adicionar Reforço</h3>' +
          '<div style="display:flex;gap:6px">' +
          '<select id="combat-add-tok" style="flex:1">' +
          available.map(function (t) {
            return '<option value="' + App.esc(t.id) + '">' + App.esc(t.name) + (t.hidden ? ' (Oculto)' : '') + '</option>';
          }).join('') +
          '</select>' +
          '<button type="button" class="bt sm gold" data-play-act="add-reinforce">+ Entrar</button>' +
          '</div>' +
          '</div>';
      }
    }

    return headerHtml + orderHtml + reinforceHtml;
  }

  function renderPanel() {
    ensureShell();
    if (!App.getUser()) {
      hideAll();
      return;
    }

    panelEl.classList.toggle('on', panelOpen);
    if (!panelOpen) return;

    panelEl.innerHTML =
      '<div class="play-head">' +
      '<div class="drawer-tabs">' +
      '<button type="button" class="bt ' + (activeTab === 'dice' ? 'on' : '') + '" data-play-tab="dice">🎲 Dados</button>' +
      '<button type="button" class="bt ' + (activeTab === 'combat' ? 'on' : '') + '" data-play-tab="combat">⚔️ Combate</button>' +
      '</div>' +
      '<div style="display:flex;gap:4px">' +
      '<button type="button" class="bt sm x" data-play-act="toggle-mute" title="' + (App.prefs.muted ? 'Ativar sons' : 'Silenciar sons') + '">' + (App.prefs.muted ? '🔇' : '🔊') + '</button>' +
      '<button type="button" class="bt sm x" data-play-act="close" title="Fechar">×</button>' +
      '</div>' +
      '</div>' +
      '<div class="play-body">' +
      (activeTab === 'dice' ? renderDiceTabHtml() : renderCombatTabHtml()) +
      '</div>';
  }

  // ── Faixa Compacta de Iniciativa no Topo do VTT ───────────────────────────
  function renderInitStrip(container) {
    if (container) stripContainer = container;
    const el = stripContainer;
    if (!el) return;

    const c = getCombat();
    if (!App.getUser() || c.phase === 'idle' || !(c.order || []).length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }

    el.hidden = false;
    const master = App.isMaster();
    const me = App.getUser();
    const cur = currentTurnEntry();
    const pendingMine = myPendingInitEntries();
    const canEnd = c.phase === 'running' && cur && (master || (me && cur.owner === me.id));

    const cardsHtml = c.order.map(function (entry) {
      const isCur = c.phase === 'running' && cur && cur.tokenId === entry.tokenId;
      return (
        '<button type="button" class="init-card' + (isCur ? ' active' : '') + (!entry.alive ? ' dead' : '') + '" data-focus-tok="' + App.esc(entry.tokenId) + '" title="Centralizar câmera em ' + App.esc(entry.name) + '">' +
        '<span class="init-av">' + (entry.avatar ? '<img src="' + App.esc(entry.avatar) + '" alt="">' : App.esc((entry.name || '?').slice(0, 2).toUpperCase())) + '</span>' +
        '<span>' + App.esc(entry.name.slice(0, 14)) + '</span>' +
        '<span class="init-score">' + (entry.init === null ? '?' : entry.init) + '</span>' +
        '</button>'
      );
    }).join('');

    let actsHtml = '';
    if (c.phase === 'rolling') {
      if (pendingMine.length && !master) {
        actsHtml = '<button type="button" class="bt sm gold" data-roll-init="' + App.esc(pendingMine[0].tokenId) + '">🎲 Rolar Init</button>';
      } else if (master) {
        actsHtml = '<button type="button" class="bt sm gold" data-combat-op="roll_pending">🎲 Rolar Todos</button>';
      }
    } else if (c.phase === 'running') {
      actsHtml =
        (master ? '<button type="button" class="bt sm x" data-combat-op="prev_turn" title="Turno anterior">◀</button>' : '') +
        (canEnd ? '<button type="button" class="bt sm gold" data-combat-op="end_turn">Próximo ▶</button>' : '');
    }

    el.innerHTML =
      '<span class="init-round">' + (c.phase === 'rolling' ? '🎲 Iniciativa' : 'R' + c.round) + '</span>' +
      '<div class="init-cards">' + cardsHtml + '</div>' +
      (actsHtml ? '<div class="init-strip-acts">' + actsHtml + '</div>' : '');
  }

  // ── Toast Flutuante de Nova Rolagem (Quando o Painel Está Fechado) ────────
  function showRollPopup(entry) {
    if (panelOpen || !entry || entry.kind === 'event') return;
    if (rollPopEl) rollPopEl.remove();
    const cc = critClass(entry);
    rollPopEl = document.createElement('div');
    rollPopEl.className = 'roll-toast-pop';
    rollPopEl.innerHTML =
      '<div style="min-width:0;flex:1">' +
      '<div style="font-size:.82rem"><strong>' + App.esc(entry.who) + '</strong>' + (entry.label ? ' · ' + App.esc(entry.label) : '') + '</div>' +
      '<div style="font:.74rem var(--tp);color:var(--mu)">' + App.esc(entry.expr) + ' ' + App.esc(formatEntryRolls(entry)) + '</div>' +
      '</div>' +
      '<div class="dice-result-total ' + cc + '" style="font-size:1.6rem">' + entry.total + '</div>';
    rollPopEl.addEventListener('click', function () {
      if (rollPopEl) { rollPopEl.remove(); rollPopEl = null; }
      panelOpen = true;
      activeTab = 'dice';
      renderFab();
      renderPanel();
    });
    document.body.appendChild(rollPopEl);
    clearTimeout(rollPopTimer);
    rollPopTimer = setTimeout(function () {
      if (rollPopEl) { rollPopEl.remove(); rollPopEl = null; }
    }, 4500);
  }

  // ── Ações de API (Dados e Combate) ────────────────────────────────────────
  async function executeRoll(expr, opts) {
    if (busy) return;
    const cfg = opts || {};
    const cleanExpr = String(expr || '').trim();
    if (!cleanExpr) return;

    busy = true;
    try {
      const res = await App.api('dice/roll', 'POST', {
        expr: cleanExpr,
        mode: cfg.mode || '',
        label: cfg.label || '',
        hidden: Boolean(cfg.hidden)
      });
      lastRollReq = { expr: cleanExpr, mode: cfg.mode || '', label: cfg.label || '', hidden: Boolean(cfg.hidden) };
      if (res.entry) {
        lastSeenDiceId = res.entry.id;
        playDiceSound(res.entry);
        if (!panelOpen) showRollPopup(res.entry);
      }
      await App.Sync.forceRefresh(false);
    } catch (err) {
      App.toast(err.message || 'Expressão de dados inválida.', 'err');
    } finally {
      busy = false;
    }
  }

  async function executeCombatOp(payload) {
    if (busy) return;
    busy = true;
    try {
      const res = await App.api('combat', 'POST', payload);
      if (res.entry) {
        lastSeenDiceId = res.entry.id;
        playDiceSound(res.entry);
      }
      await App.Sync.forceRefresh(false);
    } catch (err) {
      App.toast(err.message || 'Erro ao atualizar combate.', 'err');
    } finally {
      busy = false;
    }
  }

  // ── Delegação de Eventos ──────────────────────────────────────────────────
  document.addEventListener('input', function (e) {
    const t = e.target;
    if (t.id === 'dice-qty') {
      selQty = App.clamp(Number(t.value) || 1, 1, 20);
      customExpr = '';
      if (selQty !== 1) selMode = '';
      updateRollButtonLabel();
    } else if (t.id === 'dice-mod') {
      selMod = App.clamp(Number(t.value) || 0, -99, 99);
      customExpr = '';
      updateRollButtonLabel();
    } else if (t.id === 'dice-custom') {
      customExpr = t.value;
      if (customExpr.trim()) selMode = '';
      updateRollButtonLabel();
    } else if (t.id === 'dice-label') {
      customLabel = t.value;
    }
  });

  function updateRollButtonLabel() {
    if (!panelEl) return;
    const btn = panelEl.querySelector('[data-play-act="roll-now"]');
    if (btn) btn.textContent = '🎲 Rolar ' + getCurrentExpr();
  }

  document.addEventListener('change', function (e) {
    const t = e.target;
    if (t.id === 'dice-hidden') {
      selHidden = Boolean(t.checked);
      return;
    }
    if (t.dataset.editInit) {
      const val = t.value.trim();
      if (val === '') return;
      executeCombatOp({ op: 'set_initiative', tokenId: t.dataset.editInit, init: Number(val) || 0 });
    }
  });

  document.addEventListener('click', async function (e) {
    // Abrir / alternar painel pelo FAB
    const openBtn = e.target.closest('[data-play-open]');
    if (openBtn) {
      const targetTab = openBtn.dataset.playOpen;
      if (panelOpen && activeTab === targetTab) {
        panelOpen = false;
      } else {
        panelOpen = true;
        activeTab = targetTab;
      }
      renderFab();
      renderPanel();
      return;
    }

    // Trocar aba dentro do painel
    const tabBtn = e.target.closest('[data-play-tab]');
    if (tabBtn) {
      activeTab = tabBtn.dataset.playTab;
      renderFab();
      renderPanel();
      return;
    }

    // Selecionar tipo de dado (d4..d100)
    const sideBtn = e.target.closest('[data-dice-side]');
    if (sideBtn) {
      selSides = Number(sideBtn.dataset.diceSide) || 20;
      customExpr = '';
      if (selSides !== 20) selMode = '';
      renderPanel();
      return;
    }

    // Vantagem / Desvantagem
    const modeBtn = e.target.closest('[data-dice-mode]');
    if (modeBtn) {
      const m = modeBtn.dataset.diceMode;
      selMode = selMode === m ? '' : m;
      renderPanel();
      return;
    }

    // Repetir rolagem do histórico
    const repBtn = e.target.closest('[data-repeat-expr]');
    if (repBtn) {
      executeRoll(repBtn.dataset.repeatExpr, { label: repBtn.dataset.repeatLabel || '', hidden: selHidden && App.isMaster() });
      return;
    }

    // Centralizar câmera no token clicado na iniciativa
    const focusBtn = e.target.closest('[data-focus-tok]');
    if (focusBtn) {
      App.emit('vtt:focus-token', { tokenId: focusBtn.dataset.focusTok });
      return;
    }

    // Rolar iniciativa individual
    const rollInitBtn = e.target.closest('[data-roll-init]');
    if (rollInitBtn) {
      executeCombatOp({ op: 'roll_initiative', tokenId: rollInitBtn.dataset.rollInit });
      return;
    }

    // Remover combatente
    const remCombBtn = e.target.closest('[data-rem-comb]');
    if (remCombBtn) {
      executeCombatOp({ op: 'remove_combatant', tokenId: remCombBtn.dataset.remComb });
      return;
    }

    // Operações de combate
    const combOpBtn = e.target.closest('[data-combat-op]');
    if (combOpBtn) {
      const op = combOpBtn.dataset.combatOp;
      if (op === 'stop') {
        const ok = await App.confirm({
          title: 'Encerrar Combate',
          message: 'Deseja finalizar o combate atual e limpar a ordem de iniciativa?',
          confirmText: 'Encerrar',
          danger: true
        });
        if (!ok) return;
      }
      executeCombatOp({ op: op });
      return;
    }

    // Ações diversas [data-play-act]
    const actBtn = e.target.closest('[data-play-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.playAct;

    if (act === 'close') {
      panelOpen = false;
      renderFab();
      renderPanel();
    } else if (act === 'toggle-mute') {
      App.setPref('muted', !App.prefs.muted);
      renderPanel();
    } else if (act === 'reset-dice') {
      selSides = 20;
      selQty = 1;
      selMod = 0;
      selMode = '';
      customExpr = '';
      customLabel = '';
      renderPanel();
    } else if (act === 'roll-now') {
      executeRoll(getCurrentExpr(), {
        mode: selMode,
        label: customLabel.trim(),
        hidden: App.isMaster() && selHidden
      });
    } else if (act === 'repeat-last' && lastRollReq) {
      executeRoll(lastRollReq.expr, lastRollReq);
    } else if (act === 'add-reinforce') {
      const sel = document.getElementById('combat-add-tok');
      if (sel && sel.value) {
        executeCombatOp({ op: 'add_combatant', tokenId: sel.value });
      }
    }
  });

  // Atalhos de teclado: D abre/fecha dados; Enter nos campos rola; Esc fecha painel
  document.addEventListener('keydown', function (e) {
    if (!App.getUser()) return;
    if (e.key === 'Escape' && panelOpen) {
      panelOpen = false;
      renderFab();
      renderPanel();
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.key === 'Enter' && (e.target.id === 'dice-custom' || e.target.id === 'dice-label')) {
        e.preventDefault();
        executeRoll(getCurrentExpr(), { mode: selMode, label: customLabel.trim(), hidden: App.isMaster() && selHidden });
      }
      return;
    }
    if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      panelOpen = !(panelOpen && activeTab === 'dice');
      activeTab = 'dice';
      renderFab();
      renderPanel();
    }
  });

  // ── Escuta de Eventos Globais (Sync, Ficha e Logout) ──────────────────────
  document.addEventListener('play:quick-roll', function (e) {
    const d = e.detail || {};
    executeRoll(d.expr, { label: d.label || '' });
  });

  document.addEventListener('app:sync', function (e) {
    const d = e.detail || {};

    if (d.diceChanged) {
      const log = getDiceLog();
      const latest = log.length ? log[log.length - 1] : null;
      if (latest && latest.id !== lastSeenDiceId) {
        const hadPrev = Boolean(lastSeenDiceId);
        lastSeenDiceId = latest.id;
        if (hadPrev && latest.kind !== 'event') {
          playDiceSound(latest);
          showRollPopup(latest);
        }
      }
    }

    if (d.combatChanged) {
      const c = getCombat();
      const turnKey = c.phase + ':' + c.round + ':' + c.currentTokenId;
      if (turnKey !== lastTurnKey) {
        const hadPrev = Boolean(lastTurnKey);
        lastTurnKey = turnKey;
        if (hadPrev && c.phase === 'running' && isMyTurnNow()) {
          playTurnChime();
          App.toast('⚔️ É o seu turno no combate!', 'ok');
        }
      }
    }

    renderFab();
    if (panelOpen && (d.diceChanged || d.combatChanged || d.mapChanged)) {
      renderPanel();
    }
    if (d.combatChanged || d.mapChanged) {
      renderInitStrip();
    }
  });

  document.addEventListener('app:view', function () {
    renderFab();
    renderInitStrip();
  });

  document.addEventListener('app:logout', function () {
    lastSeenDiceId = '';
    lastTurnKey = '';
    lastRollReq = null;
    hideAll();
  });

  window.PlayModule = {
    renderInitStrip: renderInitStrip,
    quickRoll: executeRoll,
    getCombat: getCombat,
    getCurrentTurnEntry: currentTurnEntry
  };
})();
