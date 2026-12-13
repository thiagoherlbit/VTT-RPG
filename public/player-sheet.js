// ============================================================================
// Mesa & Grimório — Login, Ficha de Personagem, Mini-Ficha & Gestão de Jogadores
// Caminho: public/player-sheet.js
// ============================================================================
(function () {
  'use strict';

  const App = window.App;
  const $ = function (id) { return document.getElementById(id); };

  const ITEM_TYPES = {
    weapon:     { label: 'Armas',       color: '#c93a46', icon: 'sword' },
    armor:      { label: 'Proteção',    color: '#7f98b3', icon: 'shield' },
    consumable: { label: 'Consumíveis', color: '#4fa36b', icon: 'potion' },
    item:       { label: 'Equipamento', color: '#c9a24f', icon: 'bag' },
    quest:      { label: 'Relíquias',   color: '#a864d8', icon: 'eye' }
  };

  const ICONS = {
    heart:  '<svg class="ic ht" viewBox="0 0 24 24"><path d="M12 20.5S4 15.2 4 9.2A4.5 4.5 0 0 1 12 6.5a4.5 4.5 0 0 1 8 2.7c0 6-8 11.3-8 11.3z"/></svg>',
    flame:  '<svg class="ic fm" viewBox="0 0 24 24"><path d="M12 2.5c2.8 3.6 6 6.4 6 11a6 6 0 0 1-12 0c0-2.5 1.3-5 3.1-7 .2 2 1.2 3 2.2 3.3C10.5 7.4 11 4.6 12 2.5z"/></svg>',
    eye:    '<svg class="ic ey" viewBox="0 0 24 24"><path d="M2 12s3.8-6 10-6 10 6 10 6-3.8 6-10 6-10-6-10-6z"/><circle class="pu" cx="12" cy="12" r="2.7"/></svg>',
    sigil:  '<svg class="ic sg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polygon points="12,3.5 19,17 5,17"/></svg>',
    bag:    '<svg class="ic sw" viewBox="0 0 24 24"><path d="M6 8h12l1.2 12H4.8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
    sword:  '<svg class="ic gw" viewBox="0 0 24 24"><path d="M18.5 3.5 20.5 5.5 9.5 16.5l-3.5 1 1-3.5z"/><path d="M5 15l4 4"/><path d="M4 20l2-2"/></svg>',
    shield: '<svg class="ic gw" viewBox="0 0 24 24"><path d="M12 3l7 3v5.5c0 4.5-3 7.8-7 9.5-4-1.7-7-5-7-9.5V6z"/></svg>',
    potion: '<svg class="ic gw" viewBox="0 0 24 24"><path d="M9 3h6"/><path d="M10 3v4.5L5.5 15a4 4 0 0 0 3.4 6h6.2a4 4 0 0 0 3.4-6L14 7.5V3"/></svg>',
    scroll: '<svg class="ic" viewBox="0 0 24 24"><path d="M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
    user:   '<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="4"/><path d="M4.5 20c1.4-4 4.3-6 7.5-6s6.1 2 7.5 6"/></svg>'
  };

  function defaultSheet(fallbackName) {
    return {
      name: fallbackName || 'Sem Nome',
      sub: '',
      level: 1,
      ac: 10,
      initBonus: '',
      speed: 9,
      avatar: '',
      banner: '',
      bg: '',
      hp: { n: 'Vida', c: 20, m: 20, x: 0 },
      st: { n: 'Stamina', c: 10, m: 10 },
      attrs: [
        ['Força', 10],
        ['Destreza', 10],
        ['Constituição', 10],
        ['Inteligência', 10],
        ['Sabedoria', 10],
        ['Carisma', 10]
      ],
      inv: [],
      skills: [],
      notes: '',
      mnotes: '',
      lock: false
    };
  }

  function normalizeSheet(raw, fallbackName) {
    const base = defaultSheet(fallbackName);
    const s = raw && typeof raw === 'object' ? raw : {};

    const hpObj = s.hp && typeof s.hp === 'object'
      ? {
          n: String(s.hp.n || 'Vida'),
          c: Number(s.hp.c ?? 20),
          m: Math.max(1, Number(s.hp.m ?? 20)),
          x: Math.max(0, Number(s.hp.x ?? 0))
        }
      : {
          n: 'Vida',
          c: Number(s.hp ?? 20),
          m: Math.max(1, Number(s.mhp ?? s.hp ?? 20)),
          x: Math.max(0, Number(s.tempHp ?? 0))
        };

    const stObj = s.st && typeof s.st === 'object'
      ? {
          n: String(s.st.n || 'Stamina'),
          c: Number(s.st.c ?? 10),
          m: Math.max(1, Number(s.st.m ?? 10))
        }
      : {
          n: 'Stamina',
          c: Number(s.st ?? 10),
          m: Math.max(1, Number(s.mst ?? s.st ?? 10))
        };

    const attrs = Array.isArray(s.attrs) && s.attrs.length
      ? s.attrs.map(function (a) {
          return Array.isArray(a) ? [String(a[0] || 'Atributo'), Number(a[1] ?? 10)] : ['Atributo', 10];
        })
      : base.attrs;

    const inv = Array.isArray(s.inv)
      ? s.inv.map(function (it, idx) {
          return {
            id: it.id || ('it_' + idx + '_' + Date.now().toString(36)),
            n: String(it.n || 'Item'),
            t: ITEM_TYPES[it.t] ? it.t : 'item',
            q: Math.max(0, Number(it.q ?? 1)),
            dm: String(it.dm || ''),
            img: String(it.img || ''),
            d: String(it.d || '')
          };
        })
      : [];

    const skills = Array.isArray(s.skills)
      ? s.skills.map(function (sk, idx) {
          return {
            id: sk.id || ('sk_' + idx + '_' + Date.now().toString(36)),
            n: String(sk.n || 'Habilidade'),
            dmg: String(sk.dmg || sk.r || ''),
            cost: Math.max(0, Number(sk.cost ?? 0)),
            img: String(sk.img || ''),
            d: String(sk.d || '')
          };
        })
      : [];

    return {
      name: String(s.name || base.name),
      sub: String(s.sub || ''),
      level: Math.max(0, Number(s.level ?? 1)),
      ac: Number.isFinite(Number(s.ac)) && s.ac !== '' ? Number(s.ac) : 10,
      initBonus: s.initBonus === '' || s.initBonus === undefined || s.initBonus === null ? '' : Number(s.initBonus),
      speed: Number(s.speed) > 0 ? Number(s.speed) : 9,
      avatar: String(s.avatar || ''),
      banner: String(s.banner || ''),
      bg: String(s.bg || ''),
      hp: hpObj,
      st: stObj,
      attrs: attrs,
      inv: inv,
      skills: skills,
      notes: String(s.notes || ''),
      mnotes: String(s.mnotes || ''),
      lock: Boolean(s.lock)
    };
  }

  // ── Estado Interno do Módulo de Fichas ────────────────────────────────────
  let players = [];
  let activeId = '';
  let invTab = 'all';
  let openItemId = '';
  let saveTimer = null;
  let dirty = false;
  let saving = false;
  let pickCallback = null;
  let miniContainer = null;

  function activePlayer() {
    return players.find(function (p) { return p.id === activeId; }) || players[0] || null;
  }

  function activeSheet() {
    const p = activePlayer();
    return p ? p.sheet : null;
  }

  function isLockedForMe(sheet) {
    return Boolean(!App.isMaster() && sheet && sheet.lock);
  }

  function computeAutoInit(sheet) {
    if (!sheet) return 0;
    if (sheet.initBonus !== '' && sheet.initBonus !== null && sheet.initBonus !== undefined && Number.isFinite(Number(sheet.initBonus))) {
      return Number(sheet.initBonus);
    }
    const dex = (sheet.attrs || []).find(function (a) {
      return /destreza|agilidade|dex|agi/i.test(String(a[0] || ''));
    });
    return dex ? App.attrMod(dex[1]) : 0;
  }

  function applyBackground(bgUrl) {
    const bgi = $('bgi');
    if (bgi) {
      bgi.style.backgroundImage = bgUrl ? 'url("' + bgUrl.replace(/"/g, '%22') + '")' : '';
    }
  }

  // ── Auto-Save com Debounce ────────────────────────────────────────────────
  function setSyncIndicator(state) {
    const dot = $('sheet-sync-dot');
    const txt = $('sheet-sync-txt');
    if (!dot || !txt) return;
    dot.classList.toggle('pending', state === 'pending' || state === 'saving');
    if (state === 'pending') txt.textContent = 'Alterações pendentes...';
    else if (state === 'saving') txt.textContent = 'Salvando...';
    else if (state === 'error') txt.textContent = 'Erro ao salvar';
    else txt.textContent = 'Salvo na nuvem';
  }

  function scheduleSave(immediate) {
    dirty = true;
    setSyncIndicator('pending');
    clearTimeout(saveTimer);
    if (immediate) {
      flushSave();
    } else {
      saveTimer = setTimeout(flushSave, 650);
    }
  }

  async function flushSave() {
    if (!dirty || saving) return;
    const p = activePlayer();
    if (!p) return;
    clearTimeout(saveTimer);
    dirty = false;
    saving = true;
    setSyncIndicator('saving');

    try {
      await App.api('sheet/' + encodeURIComponent(p.id), 'PUT', p.sheet);
      setSyncIndicator('saved');
      App.Sync.forceRefresh(false);
    } catch (err) {
      dirty = true;
      setSyncIndicator('error');
      App.toast(err.message || 'Erro ao salvar ficha.', 'err');
    } finally {
      saving = false;
      if (dirty) scheduleSave(false);
    }
  }

  // ── Upload de Imagem via #pick ────────────────────────────────────────────
  function pickImage(opts, cb) {
    pickCallback = { opts: opts || {}, cb: cb };
    const input = $('pick');
    if (!input) return;
    input.value = '';
    input.click();
  }

  $('pick').addEventListener('change', async function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file || !pickCallback) return;
    const task = pickCallback;
    pickCallback = null;
    try {
      App.toast('Enviando imagem...');
      const url = await App.uploadImage(file, task.opts);
      task.cb(url);
      App.toast('Imagem salva!', 'ok');
    } catch (err) {
      App.toast(err.message || 'Falha no envio da imagem.', 'err');
    }
  });

  // ── Login & Carregamento Inicial ──────────────────────────────────────────
  function renderLogin(errorMsg) {
    const sb = $('sheet-bar');
    if (sb) sb.hidden = true;
    const app = $('app');
    app.className = 'wrap single';
    applyBackground('');

    app.innerHTML =
      '<div class="pn paper-pn stamp rise" style="max-width:440px;margin:clamp(24px,10vh,90px) auto;width:100%;padding:26px 28px">' +
      '<h2>' + ICONS.sigil + ' Mesa &amp; Grimório</h2>' +
      '<p class="mu" style="margin:0 0 16px">Informe o código do Mestre ou o código do seu personagem para entrar na sessão.</p>' +
      '<form id="login-form" style="display:grid;gap:14px">' +
      '<div>' +
      '<label class="lab" for="login-key">Código de Acesso</label>' +
      '<input id="login-key" type="password" autocomplete="current-password" placeholder="Digite seu PIN ou senha do Mestre" required autofocus>' +
      '</div>' +
      '<label class="remember-row"><input type="checkbox" id="login-remember" checked> Manter conectado neste dispositivo</label>' +
      (errorMsg ? '<p style="margin:0;color:#85101b;font-weight:600">' + App.esc(errorMsg) + '</p>' : '') +
      '<button type="submit" class="bt gold" style="width:100%">Entrar na Mesa</button>' +
      '</form>' +
      '</div>';

    const form = $('login-form');
    if (form) {
      form.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        const keyInput = $('login-key');
        const remInput = $('login-remember');
        const key = (keyInput && keyInput.value || '').trim();
        if (!key) return;
        App.setKey(key, Boolean(remInput && remInput.checked));
        await bootSession(true);
      });
    }
  }

  async function loadSheets() {
    const res = await App.api('sheets', 'GET');
    players = (res.players || []).map(function (p) {
      return {
        id: p.id,
        name: p.name,
        pin: p.pin,
        sheet: normalizeSheet(p.sheet, p.name)
      };
    });
    if (!players.some(function (p) { return p.id === activeId; })) {
      activeId = players[0] ? players[0].id : '';
    }
  }

  async function bootSession(fromLogin) {
    if (!App.getKey()) {
      renderLogin();
      return;
    }
    try {
      const me = await App.api('me', 'GET');
      App.setUser(me);
      await loadSheets();
      App.Sync.start();
      App.setView(App.getView() || 'sheet', { force: true });
      if (fromLogin) {
        App.toast(me.role === 'master' ? 'Bem-vindo, Mestre!' : 'Bem-vindo, ' + me.name + '!', 'ok');
      }
    } catch (err) {
      App.clearKey();
      App.setUser(null);
      renderLogin(err.message || 'Código inválido.');
    }
  }

  // ── Barra de Seleção de Fichas ────────────────────────────────────────────
  function renderSheetBar() {
    const sb = $('sheet-bar');
    if (!sb) return;
    if (!App.getUser() || App.getView() !== 'sheet') {
      sb.hidden = true;
      return;
    }
    sb.hidden = false;

    const p = activePlayer();
    const tabsHtml = App.isMaster()
      ? players.map(function (pl) {
          const on = pl.id === (p && p.id) ? 'on' : '';
          return '<button type="button" class="bt sm ' + on + '" data-sel-player="' + App.esc(pl.id) + '">' + App.esc(pl.sheet.name || pl.name) + '</button>';
        }).join('')
      : '<span class="tag">' + App.esc((p && p.sheet.name) || App.getUser().name) + '</span>';

    sb.innerHTML =
      '<div class="tabs-row">' + (tabsHtml || '<span class="mu">Nenhum jogador cadastrado ainda.</span>') + '</div>' +
      '<div class="sync-pill"><span class="sync-dot ' + (dirty ? 'pending' : '') + '" id="sheet-sync-dot"></span><span id="sheet-sync-txt">' + (dirty ? 'Alterações pendentes...' : 'Salvo na nuvem') + '</span></div>';
  }

  // ── Renderização da Ficha Principal ───────────────────────────────────────
  function pct(cur, max) {
    if (max <= 0) return 0;
    return App.clamp(Math.round((cur / max) * 100), 0, 100);
  }

  function renderVitalCard(key, vital, isHp) {
    const p = pct(vital.c, vital.m);
    const low = isHp && vital.m > 0 && (vital.c / vital.m) <= 0.25 ? ' low' : '';
    const extraPct = isHp && vital.m > 0 ? App.clamp(Math.round(((vital.x || 0) / vital.m) * 100), 0, 100) : 0;

    return (
      '<div class="pn rise' + low + '" data-v="' + key + '" id="vital-' + key + '">' +
      '<h2>' + (isHp ? ICONS.heart : ICONS.flame) +
      '<input class="vn" data-bind="' + key + '.n" value="' + App.esc(vital.n) + '" aria-label="Nome do recurso">' +
      '</h2>' +
      (isHp ? '<svg class="ecg" viewBox="0 0 180 20" preserveAspectRatio="none"><polyline points="0,12 45,12 56,12 63,3 71,19 79,10 86,12 180,12"/></svg>' : '') +
      '<div class="nums">' +
      '<input type="number" data-bind="' + key + '.c" value="' + vital.c + '" aria-label="' + App.esc(vital.n) + ' atual">' +
      '<span>/</span>' +
      '<input type="number" min="1" data-bind="' + key + '.m" value="' + vital.m + '" aria-label="' + App.esc(vital.n) + ' máximo">' +
      '</div>' +
      '<div class="bar"><i id="bar-' + key + '" style="width:' + p + '%"></i></div>' +
      (isHp
        ? '<div class="xr"><label>Escudo / PV Temp <input type="number" min="0" data-bind="hp.x" value="' + (vital.x || 0) + '"></label>' +
          '<div class="bar b2"><i id="bar-hp-x" style="width:' + extraPct + '%"></i></div></div>'
        : '') +
      '<div class="ctl">' +
      '<button type="button" class="bt sm" data-vdelta="' + key + ':-5">-5</button>' +
      '<button type="button" class="bt sm" data-vdelta="' + key + ':-1">-1</button>' +
      '<button type="button" class="bt sm" data-vdelta="' + key + ':1">+1</button>' +
      '<button type="button" class="bt sm" data-vdelta="' + key + ':5">+5</button>' +
      '<button type="button" class="bt sm" data-vfull="' + key + '" title="Restaurar ao máximo">Full</button>' +
      '</div>' +
      '</div>'
    );
  }

  function renderInvGridHtml(sheet) {
    const items = (sheet.inv || []).filter(function (it) {
      return invTab === 'all' || it.t === invTab;
    });

    const tiles = items.map(function (it) {
      const meta = ITEM_TYPES[it.t] || ITEM_TYPES.item;
      const zero = it.q <= 0 ? ' z' : '';
      return (
        '<button type="button" class="tile' + zero + '" style="--tc:' + meta.color + '" data-open-item="' + App.esc(it.id) + '">' +
        '<span class="im">' +
        (it.img ? '<img src="' + App.esc(it.img) + '" alt="">' : ICONS[meta.icon]) +
        '<span class="q">×' + it.q + '</span>' +
        (it.dm ? '<span class="dm">' + App.esc(it.dm) + '</span>' : '') +
        '</span>' +
        '<span class="tn">' + App.esc(it.n) + '</span>' +
        '</button>'
      );
    }).join('');

    return tiles +
      '<button type="button" class="tile add" style="--tc:#c9a24f" data-act="add-item">' +
      '<span class="im">+</span>' +
      '<span class="tn">Novo Item</span>' +
      '</button>';
  }

  function renderSkillsHtml(sheet) {
    if (!sheet.skills || !sheet.skills.length) {
      return '<p class="mu" style="margin:4px 0 10px">Nenhuma habilidade registrada. Clique em "+ Habilidade" para criar.</p>';
    }
    return sheet.skills.map(function (sk, idx) {
      return (
        '<div class="sk" data-sk-idx="' + idx + '">' +
        '<button type="button" class="si" data-act="skill-img" data-idx="' + idx + '" title="Trocar ícone">' +
        (sk.img ? '<img src="' + App.esc(sk.img) + '" alt="">' : ICONS.sigil) +
        '</button>' +
        '<div class="sb">' +
        '<div class="r2">' +
        '<input data-sk="' + idx + ':n" value="' + App.esc(sk.n) + '" placeholder="Nome da habilidade">' +
        '<input data-sk="' + idx + ':dmg" value="' + App.esc(sk.dmg) + '" placeholder="Ex: 2d6+3">' +
        '</div>' +
        '<textarea rows="2" data-sk="' + idx + ':d" placeholder="Efeito, alcance e descrição...">' + App.esc(sk.d) + '</textarea>' +
        '</div>' +
        '<div class="sr">' +
        '<label class="cs">Custo <input type="number" min="0" data-sk="' + idx + ':cost" value="' + sk.cost + '"></label>' +
        '<div style="display:flex;gap:5px">' +
        '<button type="button" class="bt sm gold" data-act="use-skill" data-idx="' + idx + '" title="Gastar stamina e rolar se houver dados">Usar</button>' +
        '<button type="button" class="bt sm x" data-act="del-skill" data-idx="' + idx + '" title="Remover habilidade">×</button>' +
        '</div>' +
        '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderAttrsHtml(sheet) {
    const locked = isLockedForMe(sheet);
    return (sheet.attrs || []).map(function (pair, idx) {
      const name = pair[0];
      const val = Number(pair[1]) || 0;
      const mod = App.attrMod(val);
      const cls = mod > 0 ? 'pos' : (mod < 0 ? 'neg' : '');
      return (
        '<div class="at" data-at-idx="' + idx + '">' +
        '<input class="an" data-at="' + idx + ':0" value="' + App.esc(name) + '"' + (locked ? ' disabled' : '') + '>' +
        '<button type="button" class="mod ' + cls + '" data-act="roll-attr" data-idx="' + idx + '" title="Clique para rolar 1d20 ' + App.formatSigned(mod) + '">' + App.formatSigned(mod) + '</button>' +
        '<input type="number" class="vl" data-at="' + idx + ':1" value="' + val + '"' + (locked ? ' disabled' : '') + '>' +
        (locked ? '' : '<button type="button" class="bt sm x" data-act="del-attr" data-idx="' + idx + '" title="Remover atributo">×</button>') +
        '</div>'
      );
    }).join('');
  }

  function renderSheetView() {
    renderSheetBar();
    const app = $('app');
    const p = activePlayer();

    if (!p) {
      app.className = 'wrap single';
      app.innerHTML =
        '<div class="pn paper-pn" style="text-align:center;padding:34px">' +
        '<h2>' + ICONS.scroll + ' Nenhum Jogador Cadastrado</h2>' +
        '<p class="mu">Vá até a aba <strong>Jogadores</strong> para criar os personagens da campanha e seus códigos de acesso.</p>' +
        (App.isMaster() ? '<button type="button" class="bt gold" data-nav="admin">Ir para Jogadores</button>' : '') +
        '</div>';
      return;
    }

    const s = p.sheet;
    const locked = isLockedForMe(s);
    const autoInit = computeAutoInit(s);
    applyBackground(s.bg);

    app.className = 'wrap';
    app.innerHTML =
      '<div class="col">' +
      // 1. Cabeçalho
      '<section class="pn hd rise">' +
      '<button type="button" class="av" data-act="pick-avatar" title="Trocar retrato">' +
      (s.avatar ? '<img src="' + App.esc(s.avatar) + '" alt="">' : ICONS.user) +
      '<span class="ov">Trocar retrato</span>' +
      '</button>' +
      '<div class="hi">' +
      '<input class="nm" data-bind="name" value="' + App.esc(s.name) + '" placeholder="Nome do Personagem">' +
      '<div class="sub"><input data-bind="sub" value="' + App.esc(s.sub) + '" placeholder="Classe, Origem ou Título"></div>' +
      '<div class="mt"><span>Nível</span><input type="number" min="0" style="width:4.5rem" data-bind="level" value="' + s.level + '"' + (locked ? ' disabled' : '') + '></div>' +
      '</div>' +
      '</section>' +

      // 2. Banner
      '<section class="pn bn rise" data-act="pick-banner" role="button" tabindex="0" title="Clique para alterar a imagem do banner">' +
      (s.banner
        ? '<img src="' + App.esc(s.banner) + '" alt="Banner do personagem"><span class="ov">Trocar banner</span>'
        : '<div class="ph"><span>Clique para adicionar uma imagem de cena ou brasão</span></div>') +
      '</section>' +

      // 3. Vitais (HP + Stamina)
      '<section class="vts">' +
      renderVitalCard('hp', s.hp, true) +
      renderVitalCard('st', s.st, false) +
      '</section>' +

      // 4. Inventário
      '<section class="pn wood-pn rise">' +
      '<h2>' + ICONS.bag + ' Inventário <small id="inv-count">(' + s.inv.length + ')</small></h2>' +
      '<div class="tabs" id="inv-tabs">' +
      '<button type="button" class="' + (invTab === 'all' ? 'on' : '') + '" data-inv-tab="all">Todos</button>' +
      Object.keys(ITEM_TYPES).map(function (k) {
        return '<button type="button" class="' + (invTab === k ? 'on' : '') + '" data-inv-tab="' + k + '">' + ITEM_TYPES[k].label + '</button>';
      }).join('') +
      '</div>' +
      '<div class="ig" id="inv-grid">' + renderInvGridHtml(s) + '</div>' +
      '</section>' +

      // 5. Habilidades
      '<section class="pn paper-pn rise">' +
      '<h2>' + ICONS.sigil + ' Habilidades &amp; Poderes ' +
      '<button type="button" class="bt sm" data-act="add-skill" style="margin-left:auto">+ Habilidade</button>' +
      '</h2>' +
      '<div id="skills-list">' + renderSkillsHtml(s) + '</div>' +
      '</section>' +
      '</div>' +

      // Coluna lateral (Atributos + Anotações)
      '<aside class="col">' +
      '<section class="pn rise">' +
      '<h2>' + ICONS.eye + ' Atributos ' +
      (locked ? '<small>🔒 Travado</small>' : '<button type="button" class="bt sm" data-act="add-attr" style="margin-left:auto">+</button>') +
      '</h2>' +
      '<div id="attrs-list">' + renderAttrsHtml(s) + '</div>' +
      '<div class="combat-stats">' +
      '<label class="stat-box"><span>DEFESA / CA</span><input type="number" data-bind="ac" value="' + s.ac + '"></label>' +
      '<label class="stat-box" title="Deixe em branco para usar o modificador de Destreza (' + App.formatSigned(autoInit) + ')"><span>INICIATIVA</span><input type="number" data-bind="initBonus" value="' + (s.initBonus === '' ? '' : s.initBonus) + '" placeholder="' + App.formatSigned(autoInit) + '"></label>' +
      '<label class="stat-box"><span>MOVIMENTO (m)</span><input type="number" step="0.5" min="1" data-bind="speed" value="' + s.speed + '"></label>' +
      '</div>' +
      '<p class="hint mu">Dica: clique no modificador de qualquer atributo para rolar <strong>1d20</strong> direto na mesa.</p>' +
      '</section>' +

      '<section class="pn paper-pn rise">' +
      '<h2>' + ICONS.scroll + ' Diário &amp; Anotações</h2>' +
      '<textarea rows="9" data-bind="notes" placeholder="História, pistas, contatos, objetivos...">' + App.esc(s.notes) + '</textarea>' +
      (App.isMaster()
        ? '<div style="margin-top:14px;padding-top:12px;border-top:1px dashed rgba(40,24,10,.35)">' +
          '<label class="lab">👁️ Notas Secretas do Mestre (invisível ao jogador)</label>' +
          '<textarea rows="4" data-bind="mnotes" placeholder="Segredos, maldições ocultas, ganchos de campanha...">' + App.esc(s.mnotes) + '</textarea>' +
          '<label class="remember-row" style="margin-top:10px;color:#22150b"><input type="checkbox" data-bind-check="lock"' + (s.lock ? ' checked' : '') + '> Travar edição de atributos e nível para o jogador</label>' +
          '</div>'
        : '') +
      '</section>' +
      '</aside>' +

      // Rodapé de utilidades da ficha
      '<footer class="ft">' +
      '<button type="button" class="bt sm" data-act="pick-bg">🖼️ Fundo da Ficha</button>' +
      (s.bg ? '<button type="button" class="bt sm" data-act="clear-bg">Remover Fundo</button>' : '') +
      '<button type="button" class="bt sm" data-act="toggle-sepia">' + (App.prefs.sepiaArt ? '🎨 Cores Originais' : '🕰️ Filtro Sépia') + '</button>' +
      '<button type="button" class="bt sm" data-act="export-backup" style="margin-left:auto">⬇️ Backup JSON</button>' +
      '<button type="button" class="bt sm" data-act="import-backup">⬆️ Restaurar JSON</button>' +
      '</footer>';

    app.classList.add('booted');
  }

  // ── Atualizações Cirúrgicas (Sem Reconstruir DOM nem Perder Foco) ─────────
  function refreshVitalDom(key) {
    const s = activeSheet();
    if (!s) return;
    const vital = s[key];
    const card = $('vital-' + key);
    const bar = $('bar-' + key);
    if (bar) bar.style.width = pct(vital.c, vital.m) + '%';
    if (card) {
      const cInp = card.querySelector('input[data-bind="' + key + '.c"]');
      const mInp = card.querySelector('input[data-bind="' + key + '.m"]');
      if (cInp && document.activeElement !== cInp) cInp.value = vital.c;
      if (mInp && document.activeElement !== mInp) mInp.value = vital.m;
      if (key === 'hp') {
        card.classList.toggle('low', vital.m > 0 && (vital.c / vital.m) <= 0.25);
        const xBar = $('bar-hp-x');
        if (xBar) xBar.style.width = (vital.m > 0 ? App.clamp(Math.round(((vital.x || 0) / vital.m) * 100), 0, 100) : 0) + '%';
      }
    }
    if (miniContainer && App.getView() === 'table') {
      renderMiniSheet(miniContainer);
    }
  }

  function refreshInvDom() {
    const s = activeSheet();
    const grid = $('inv-grid');
    const cnt = $('inv-count');
    const tabs = $('inv-tabs');
    if (!s || !grid) return;
    grid.innerHTML = renderInvGridHtml(s);
    if (cnt) cnt.textContent = '(' + s.inv.length + ')';
    if (tabs) {
      tabs.querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.invTab === invTab);
      });
    }
  }

  function refreshSkillsDom() {
    const s = activeSheet();
    const el = $('skills-list');
    if (s && el) el.innerHTML = renderSkillsHtml(s);
  }

  function refreshAttrsDom() {
    const s = activeSheet();
    const el = $('attrs-list');
    if (s && el) el.innerHTML = renderAttrsHtml(s);
  }

  // ── Modal de Item do Inventário ───────────────────────────────────────────
  function openItemModal(itemId) {
    const s = activeSheet();
    if (!s) return;
    const item = s.inv.find(function (x) { return x.id === itemId; });
    if (!item) return;
    openItemId = item.id;
    const meta = ITEM_TYPES[item.t] || ITEM_TYPES.item;
    const md = $('md');

    md.innerHTML =
      '<div class="box pn paper-pn">' +
      '<button type="button" class="bt x cl" data-act="close" aria-label="Fechar">×</button>' +
      '<div class="mrow">' +
      '<button type="button" class="mimg" data-act="item-img" title="Trocar imagem do item">' +
      (item.img ? '<img src="' + App.esc(item.img) + '" alt="">' : ICONS[meta.icon]) +
      '<span class="ov">Trocar foto</span>' +
      '</button>' +
      '<div class="mf">' +
      '<input class="mn" data-item-bind="n" value="' + App.esc(item.n) + '" placeholder="Nome do item">' +
      '<div class="r2">' +
      '<select data-item-bind="t">' +
      Object.keys(ITEM_TYPES).map(function (k) {
        return '<option value="' + k + '"' + (item.t === k ? ' selected' : '') + '>' + ITEM_TYPES[k].label + '</option>';
      }).join('') +
      '</select>' +
      '<input data-item-bind="dm" value="' + App.esc(item.dm) + '" placeholder="Dano/Dado (ex: 1d8+2)">' +
      '</div>' +
      '<div class="qty">' +
      '<button type="button" class="bt sm" data-item-q="-1">-1</button>' +
      '<input type="number" min="0" data-item-bind="q" value="' + item.q + '">' +
      '<button type="button" class="bt sm" data-item-q="1">+1</button>' +
      (item.dm ? '<button type="button" class="bt sm gold" data-act="roll-item" style="margin-left:auto">🎲 Rolar</button>' : '') +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div>' +
      '<label class="lab">Descrição &amp; Propriedades</label>' +
      '<textarea rows="4" data-item-bind="d" placeholder="Detalhes, peso, efeitos especiais...">' + App.esc(item.d) + '</textarea>' +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;gap:8px">' +
      '<button type="button" class="bt danger sm" data-act="del-item">Excluir Item</button>' +
      '<button type="button" class="bt gold sm" data-act="close">Fechar</button>' +
      '</div>' +
      '</div>';

    requestAnimationFrame(function () { md.classList.add('on'); });
  }

  function closeItemModal() {
    openItemId = '';
    const md = $('md');
    if (md) md.classList.remove('on');
  }

  // ── Tela de Gestão de Jogadores (Mestre) ──────────────────────────────────
  function renderAdminView() {
    const sb = $('sheet-bar');
    if (sb) sb.hidden = true;
    const app = $('app');
    app.className = 'wrap single';

    if (!App.isMaster()) {
      App.setView('sheet');
      return;
    }

    const listHtml = players.length
      ? players.map(function (pl) {
          return (
            '<div class="adm-row">' +
            '<div>' +
            '<strong>' + App.esc(pl.name) + '</strong>' +
            '<div class="mu" style="font-size:.85rem">Personagem: ' + App.esc(pl.sheet.name || 'Sem nome') + ' · Nv ' + pl.sheet.level + ' · PV ' + pl.sheet.hp.c + '/' + pl.sheet.hp.m + ' · CA ' + pl.sheet.ac + '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
            '<span class="pin-tag" title="Código de acesso do jogador">PIN: ' + App.esc(pl.pin || '—') + '</span>' +
            '<button type="button" class="bt sm" data-open-sheet="' + App.esc(pl.id) + '">Abrir Ficha</button>' +
            '<button type="button" class="bt sm danger" data-del-player="' + App.esc(pl.id) + '">Excluir</button>' +
            '</div>' +
            '</div>'
          );
        }).join('')
      : '<p class="mu">Nenhum jogador cadastrado ainda. Crie o primeiro ao lado.</p>';

    app.innerHTML =
      '<div class="adm-grid">' +
      '<section class="pn paper-pn">' +
      '<h2>' + ICONS.user + ' Novo Jogador</h2>' +
      '<form id="new-player-form" style="display:grid;gap:12px">' +
      '<div>' +
      '<label class="lab" for="np-name">Nome do Jogador</label>' +
      '<input id="np-name" placeholder="Ex: Lucas" maxlength="40" required>' +
      '</div>' +
      '<div>' +
      '<label class="lab" for="np-pin">Código de Acesso (PIN)</label>' +
      '<input id="np-pin" placeholder="Ex: 4821 ou palavra-chave" maxlength="40" required>' +
      '</div>' +
      '<button type="submit" class="bt gold">+ Cadastrar Jogador</button>' +
      '</form>' +
      '<div class="backup-bar">' +
      '<button type="button" class="bt sm" data-act="export-backup">⬇️ Exportar Campanha (.json)</button>' +
      '<button type="button" class="bt sm" data-act="import-backup">⬆️ Restaurar Campanha</button>' +
      '</div>' +
      '<p class="hint mu">O backup salva todas as fichas, biblioteca de mapas/NPCs e estado da mesa em um único arquivo JSON.</p>' +
      '</section>' +

      '<section class="pn">' +
      '<h2>' + ICONS.scroll + ' Elenco da Campanha <small>(' + players.length + ')</small></h2>' +
      listHtml +
      '</section>' +
      '</div>';

    const form = $('new-player-form');
    if (form) {
      form.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        const name = ($('np-name').value || '').trim();
        const pin = ($('np-pin').value || '').trim();
        if (!name || !pin) return;
        try {
          await App.api('players', 'POST', { name: name, pin: pin });
          await loadSheets();
          App.Sync.forceRefresh(false);
          App.toast('Jogador "' + name + '" cadastrado!', 'ok');
          renderAdminView();
        } catch (err) {
          App.toast(err.message || 'Erro ao cadastrar jogador.', 'err');
        }
      });
    }
  }

  // ── Backup & Restauração (.json) ──────────────────────────────────────────
  async function exportBackup() {
    try {
      const data = await App.api('backup', 'GET');
      const stamp = new Date().toISOString().slice(0, 10);
      const name = App.isMaster() ? 'campanha-backup-' + stamp + '.json' : 'ficha-backup-' + stamp + '.json';
      App.downloadJson(name, data);
      App.toast('Backup baixado com sucesso!', 'ok');
    } catch (err) {
      App.toast(err.message || 'Falha ao exportar backup.', 'err');
    }
  }

  function triggerImportBackup() {
    const input = $('backup-pick');
    if (!input) return;
    input.value = '';
    input.click();
  }

  $('backup-pick').addEventListener('change', async function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const ok = await App.confirm({
      title: 'Restaurar Backup',
      message: App.isMaster()
        ? 'Isso irá sobrescrever fichas, mapas e biblioteca com os dados do arquivo selecionado. Deseja continuar?'
        : 'Isso irá substituir sua ficha atual pelos dados do arquivo selecionado. Deseja continuar?',
      confirmText: 'Restaurar',
      danger: true
    });
    if (!ok) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await App.api('backup', 'POST', parsed);
      await loadSheets();
      App.Sync.forceRefresh(true);
      App.toast('Backup restaurado com sucesso!', 'ok');
      if (App.getView() === 'admin') renderAdminView();
      else if (App.getView() === 'sheet') renderSheetView();
    } catch (err) {
      App.toast(err.message || 'Arquivo de backup inválido.', 'err');
    }
  });

  // ── Mini-Ficha (Para a Gaveta do VTT) ─────────────────────────────────────
  function triggerQuickRoll(expr, label) {
    if (!expr) return;
    App.emit('play:quick-roll', { expr: String(expr), label: String(label || '') });
  }

  function renderMiniSheet(containerEl) {
    miniContainer = containerEl;
    if (!containerEl) return;

    if (!players.length) {
      containerEl.innerHTML = '<p class="mu">Nenhuma ficha disponível.</p>';
      return;
    }

    const p = activePlayer();
    const s = p.sheet;
    const hpPct = pct(s.hp.c, s.hp.m);
    const stPct = pct(s.st.c, s.st.m);
    const rollableItems = (s.inv || []).filter(function (it) { return it.dm && it.q > 0; });
    const rollableSkills = (s.skills || []).filter(function (sk) { return sk.dmg || sk.cost > 0; });

    const switcher = App.isMaster() && players.length > 1
      ? '<select data-mini-player style="margin-bottom:4px">' +
        players.map(function (pl) {
          return '<option value="' + App.esc(pl.id) + '"' + (pl.id === p.id ? ' selected' : '') + '>' + App.esc(pl.sheet.name || pl.name) + '</option>';
        }).join('') +
        '</select>'
      : '';

    containerEl.innerHTML =
      '<div class="mini-sheet">' +
      switcher +
      '<div class="mini-head">' +
      '<div class="tok-mini-av" style="--tok-col:#c9a24f">' +
      (s.avatar ? '<img src="' + App.esc(s.avatar) + '" alt="">' : App.esc((s.name || '?').slice(0, 2).toUpperCase())) +
      '</div>' +
      '<div>' +
      '<strong>' + App.esc(s.name) + '</strong>' +
      '<small>CA ' + s.ac + ' · Mov ' + s.speed + 'm · Init ' + App.formatSigned(computeAutoInit(s)) + '</small>' +
      '</div>' +
      '</div>' +

      '<div class="mini-vital">' +
      '<div class="mini-vital-row"><span>❤️ ' + App.esc(s.hp.n) + ': <strong>' + s.hp.c + '/' + s.hp.m + '</strong>' + (s.hp.x ? ' (+' + s.hp.x + ')' : '') + '</span>' +
      '<div class="mini-vital-btns">' +
      '<button type="button" class="bt sm" data-mini-v="hp:-5">-5</button>' +
      '<button type="button" class="bt sm" data-mini-v="hp:-1">-1</button>' +
      '<button type="button" class="bt sm" data-mini-v="hp:1">+1</button>' +
      '<button type="button" class="bt sm" data-mini-v="hp:5">+5</button>' +
      '</div></div>' +
      '<div class="bar" style="margin:0;height:10px"><i style="width:' + hpPct + '%"></i></div>' +
      '</div>' +

      '<div class="mini-vital">' +
      '<div class="mini-vital-row"><span>🔥 ' + App.esc(s.st.n) + ': <strong>' + s.st.c + '/' + s.st.m + '</strong></span>' +
      '<div class="mini-vital-btns">' +
      '<button type="button" class="bt sm" data-mini-v="st:-1">-1</button>' +
      '<button type="button" class="bt sm" data-mini-v="st:1">+1</button>' +
      '</div></div>' +
      '<div class="bar" style="margin:0;height:10px"><i style="width:' + stPct + '%;background:linear-gradient(90deg,#5c2c0c,#e8a455)"></i></div>' +
      '</div>' +

      '<div class="drawer-sec">' +
      '<h3>🎲 Atributos (Clique p/ Rolar)</h3>' +
      '<div class="mini-attrs">' +
      (s.attrs || []).map(function (a, idx) {
        const mod = App.attrMod(a[1]);
        return '<button type="button" class="bt sm mini-attr-btn" data-mini-attr="' + idx + '"><span>' + App.esc(a[0].slice(0, 10)) + '</span><b>' + App.formatSigned(mod) + '</b></button>';
      }).join('') +
      '</div>' +
      '</div>' +

      (rollableItems.length || rollableSkills.length
        ? '<div class="drawer-sec"><h3>⚔️ Ataques &amp; Habilidades</h3><div class="mini-rolls">' +
          rollableItems.map(function (it) {
            return '<div class="mini-roll-row"><span>' + App.esc(it.n) + '</span><button type="button" class="bt sm gold" data-mini-roll="' + App.esc(it.dm) + '" data-mini-label="' + App.esc(it.n) + '">🎲 ' + App.esc(it.dm) + '</button></div>';
          }).join('') +
          rollableSkills.map(function (sk, idx) {
            return '<div class="mini-roll-row"><span>' + App.esc(sk.n) + (sk.cost ? ' <small class="mu">(' + sk.cost + ' ST)</small>' : '') + '</span><button type="button" class="bt sm gold" data-mini-skill="' + idx + '">' + (sk.dmg ? '🎲 ' + App.esc(sk.dmg) : 'Usar') + '</button></div>';
          }).join('') +
          '</div></div>'
        : '') +
      '</div>';
  }

  // ── Delegação de Eventos da Ficha, Modal e Mini-Ficha ─────────────────────
  document.addEventListener('input', function (e) {
    const t = e.target;
    const s = activeSheet();
    if (!s) return;

    // Campos diretos da ficha
    if (t.dataset.bind) {
      const path = t.dataset.bind.split('.');
      let val = t.value;
      if (t.type === 'number') {
        if (t.dataset.bind === 'initBonus' && val === '') val = '';
        else val = Number(val) || 0;
      }
      if (path.length === 2) {
        s[path[0]][path[1]] = path[1] === 'm' ? Math.max(1, Number(val) || 1) : val;
        refreshVitalDom(path[0]);
      } else {
        s[path[0]] = val;
      }
      scheduleSave(false);
      return;
    }

    // Atributos
    if (t.dataset.at) {
      const parts = t.dataset.at.split(':');
      const idx = Number(parts[0]);
      const col = Number(parts[1]);
      if (!s.attrs[idx]) return;
      s.attrs[idx][col] = col === 1 ? (Number(t.value) || 0) : t.value;
      if (col === 1) {
        const row = t.closest('.at');
        const modBtn = row && row.querySelector('.mod');
        if (modBtn) {
          const m = App.attrMod(s.attrs[idx][1]);
          modBtn.textContent = App.formatSigned(m);
          modBtn.className = 'mod ' + (m > 0 ? 'pos' : (m < 0 ? 'neg' : ''));
        }
      }
      scheduleSave(false);
      return;
    }

    // Habilidades
    if (t.dataset.sk) {
      const parts = t.dataset.sk.split(':');
      const idx = Number(parts[0]);
      const field = parts[1];
      if (!s.skills[idx]) return;
      s.skills[idx][field] = field === 'cost' ? Math.max(0, Number(t.value) || 0) : t.value;
      scheduleSave(false);
      return;
    }

    // Modal de Item
    if (t.dataset.itemBind && openItemId) {
      const item = s.inv.find(function (x) { return x.id === openItemId; });
      if (!item) return;
      const field = t.dataset.itemBind;
      item[field] = field === 'q' ? Math.max(0, Number(t.value) || 0) : t.value;
      refreshInvDom();
      scheduleSave(false);
    }
  });

  document.addEventListener('change', function (e) {
    const t = e.target;
    const s = activeSheet();

    if (t.dataset.bindCheck && s) {
      s[t.dataset.bindCheck] = Boolean(t.checked);
      scheduleSave(true);
      return;
    }

    if (t.dataset.itemBind === 't' && s && openItemId) {
      const item = s.inv.find(function (x) { return x.id === openItemId; });
      if (item) {
        item.t = t.value;
        refreshInvDom();
        scheduleSave(false);
      }
      return;
    }

    if (t.hasAttribute('data-mini-player')) {
      activeId = t.value;
      if (miniContainer) renderMiniSheet(miniContainer);
    }
  });

  document.addEventListener('click', async function (e) {
    // Trocar jogador na barra de fichas
    const selPl = e.target.closest('[data-sel-player]');
    if (selPl) {
      await flushSave();
      activeId = selPl.dataset.selPlayer;
      invTab = 'all';
      renderSheetView();
      return;
    }

    // Abrir ficha a partir do painel Admin
    const openSh = e.target.closest('[data-open-sheet]');
    if (openSh) {
      activeId = openSh.dataset.openSheet;
      App.setView('sheet');
      return;
    }

    // Excluir jogador (Admin)
    const delPl = e.target.closest('[data-del-player]');
    if (delPl) {
      const target = players.find(function (p) { return p.id === delPl.dataset.delPlayer; });
      const ok = await App.confirm({
        title: 'Excluir Jogador',
        message: 'Remover "' + (target ? target.name : 'este jogador') + '", sua ficha e seu token da mesa? Essa ação não pode ser desfeita.',
        confirmText: 'Excluir',
        danger: true
      });
      if (!ok) return;
      try {
        await App.api('players/' + encodeURIComponent(delPl.dataset.delPlayer), 'DELETE');
        await loadSheets();
        App.Sync.forceRefresh(false);
        App.toast('Jogador removido.', 'ok');
        renderAdminView();
      } catch (err) {
        App.toast(err.message || 'Erro ao excluir jogador.', 'err');
      }
      return;
    }

    // Abas de filtro do Inventário (sem perder scroll)
    const invTabBtn = e.target.closest('[data-inv-tab]');
    if (invTabBtn) {
      invTab = invTabBtn.dataset.invTab;
      refreshInvDom();
      return;
    }

    // Abrir modal de item
    const openItem = e.target.closest('[data-open-item]');
    if (openItem) {
      openItemModal(openItem.dataset.openItem);
      return;
    }

    // Ajuste rápido de Vida / Stamina na ficha
    const vdelta = e.target.closest('[data-vdelta]');
    if (vdelta) {
      const s = activeSheet();
      if (!s) return;
      const parts = vdelta.dataset.vdelta.split(':');
      const key = parts[0];
      const delta = Number(parts[1]) || 0;
      if (key === 'hp' && delta < 0 && s.hp.x > 0) {
        const absorb = Math.min(s.hp.x, Math.abs(delta));
        s.hp.x -= absorb;
        s.hp.c = Math.max(0, s.hp.c - (Math.abs(delta) - absorb));
      } else {
        s[key].c = Math.max(0, s[key].c + delta);
      }
      refreshVitalDom(key);
      scheduleSave(false);
      return;
    }

    const vfull = e.target.closest('[data-vfull]');
    if (vfull) {
      const s = activeSheet();
      if (!s) return;
      const key = vfull.dataset.vfull;
      s[key].c = s[key].m;
      refreshVitalDom(key);
      scheduleSave(false);
      return;
    }

    // Quantidade dentro do modal de item
    const iq = e.target.closest('[data-item-q]');
    if (iq && openItemId) {
      const s = activeSheet();
      const item = s && s.inv.find(function (x) { return x.id === openItemId; });
      if (item) {
        item.q = Math.max(0, item.q + Number(iq.dataset.itemQ));
        const qInput = $('md').querySelector('input[data-item-bind="q"]');
        if (qInput) qInput.value = item.q;
        refreshInvDom();
        scheduleSave(false);
      }
      return;
    }

    // Mini-Ficha: vitais, atributos, ataques e habilidades
    const mv = e.target.closest('[data-mini-v]');
    if (mv) {
      const s = activeSheet();
      if (!s) return;
      const parts = mv.dataset.miniV.split(':');
      const key = parts[0];
      const delta = Number(parts[1]) || 0;
      if (key === 'hp' && delta < 0 && s.hp.x > 0) {
        const absorb = Math.min(s.hp.x, Math.abs(delta));
        s.hp.x -= absorb;
        s.hp.c = Math.max(0, s.hp.c - (Math.abs(delta) - absorb));
      } else {
        s[key].c = Math.max(0, s[key].c + delta);
      }
      scheduleSave(false);
      if (miniContainer) renderMiniSheet(miniContainer);
      return;
    }

    const mattr = e.target.closest('[data-mini-attr]');
    if (mattr) {
      const s = activeSheet();
      const pair = s && s.attrs[Number(mattr.dataset.miniAttr)];
      if (pair) {
        const mod = App.attrMod(pair[1]);
        triggerQuickRoll('1d20' + (mod ? App.formatSigned(mod) : ''), 'Teste de ' + pair[0]);
      }
      return;
    }

    const mroll = e.target.closest('[data-mini-roll]');
    if (mroll) {
      triggerQuickRoll(mroll.dataset.miniRoll, mroll.dataset.miniLabel);
      return;
    }

    const mskill = e.target.closest('[data-mini-skill]');
    if (mskill) {
      useSkillByIndex(Number(mskill.dataset.miniSkill));
      return;
    }

    // Ações gerais [data-act]
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.dataset.act;

    if (act === 'close') {
      if (actEl.id === 'md' && e.target !== actEl) return;
      closeItemModal();
      return;
    }

    if (act === 'export-backup') {
      exportBackup();
      return;
    }

    if (act === 'import-backup') {
      triggerImportBackup();
      return;
    }

    if (act === 'toggle-sepia') {
      App.setPref('sepiaArt', !App.prefs.sepiaArt);
      renderSheetView();
      return;
    }

    const s = activeSheet();
    if (!s) return;

    if (act === 'pick-avatar') {
      pickImage({ maxDim: 512, quality: 0.85 }, function (url) {
        s.avatar = url;
        scheduleSave(true);
        renderSheetView();
      });
    } else if (act === 'pick-banner') {
      pickImage({ maxDim: 1400, quality: 0.82 }, function (url) {
        s.banner = url;
        scheduleSave(true);
        renderSheetView();
      });
    } else if (act === 'pick-bg') {
      pickImage({ maxDim: 1600, quality: 0.78 }, function (url) {
        s.bg = url;
        applyBackground(url);
        scheduleSave(true);
        renderSheetView();
      });
    } else if (act === 'clear-bg') {
      s.bg = '';
      applyBackground('');
      scheduleSave(true);
      renderSheetView();
    } else if (act === 'add-item') {
      const newItem = {
        id: 'it_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        n: 'Novo Item',
        t: invTab !== 'all' && ITEM_TYPES[invTab] ? invTab : 'item',
        q: 1,
        dm: '',
        img: '',
        d: ''
      };
      s.inv.push(newItem);
      refreshInvDom();
      scheduleSave(false);
      openItemModal(newItem.id);
    } else if (act === 'item-img' && openItemId) {
      const item = s.inv.find(function (x) { return x.id === openItemId; });
      if (!item) return;
      pickImage({ maxDim: 512, quality: 0.84 }, function (url) {
        item.img = url;
        refreshInvDom();
        scheduleSave(true);
        openItemModal(item.id);
      });
    } else if (act === 'roll-item' && openItemId) {
      const item = s.inv.find(function (x) { return x.id === openItemId; });
      if (item && item.dm) {
        triggerQuickRoll(item.dm, item.n);
        closeItemModal();
      }
    } else if (act === 'del-item' && openItemId) {
      const ok = await App.confirm({
        title: 'Excluir Item',
        message: 'Deseja remover este item do inventário?',
        confirmText: 'Excluir',
        danger: true
      });
      if (!ok) return;
      s.inv = s.inv.filter(function (x) { return x.id !== openItemId; });
      closeItemModal();
      refreshInvDom();
      scheduleSave(true);
    } else if (act === 'add-attr') {
      s.attrs.push(['Atributo', 10]);
      refreshAttrsDom();
      scheduleSave(false);
    } else if (act === 'del-attr') {
      const idx = Number(actEl.dataset.idx);
      s.attrs.splice(idx, 1);
      refreshAttrsDom();
      scheduleSave(false);
    } else if (act === 'roll-attr') {
      const idx = Number(actEl.dataset.idx);
      const pair = s.attrs[idx];
      if (pair) {
        const mod = App.attrMod(pair[1]);
        triggerQuickRoll('1d20' + (mod ? App.formatSigned(mod) : ''), 'Teste de ' + pair[0]);
      }
    } else if (act === 'add-skill') {
      s.skills.push({
        id: 'sk_' + Date.now().toString(36),
        n: 'Nova Habilidade',
        dmg: '',
        cost: 0,
        img: '',
        d: ''
      });
      refreshSkillsDom();
      scheduleSave(false);
    } else if (act === 'del-skill') {
      const idx = Number(actEl.dataset.idx);
      const ok = await App.confirm({
        title: 'Remover Habilidade',
        message: 'Deseja excluir esta habilidade da ficha?',
        confirmText: 'Remover',
        danger: true
      });
      if (!ok) return;
      s.skills.splice(idx, 1);
      refreshSkillsDom();
      scheduleSave(false);
    } else if (act === 'skill-img') {
      const idx = Number(actEl.dataset.idx);
      const sk = s.skills[idx];
      if (!sk) return;
      pickImage({ maxDim: 384, quality: 0.84 }, function (url) {
        sk.img = url;
        refreshSkillsDom();
        scheduleSave(true);
      });
    } else if (act === 'use-skill') {
      useSkillByIndex(Number(actEl.dataset.idx));
    }
  });

  function useSkillByIndex(idx) {
    const s = activeSheet();
    const sk = s && s.skills[idx];
    if (!sk) return;
    if (sk.cost > 0) {
      if (s.st.c < sk.cost) {
        App.toast('Stamina insuficiente (' + s.st.c + '/' + sk.cost + ').', 'err');
        return;
      }
      s.st.c -= sk.cost;
      refreshVitalDom('st');
      scheduleSave(false);
    }
    if (sk.dmg && /\d*d\d+/i.test(sk.dmg)) {
      triggerQuickRoll(sk.dmg, sk.n);
    } else {
      App.toast('Habilidade "' + sk.n + '" utilizada!' + (sk.cost ? ' (-' + sk.cost + ' ST)' : ''), 'ok');
    }
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && openItemId) {
      closeItemModal();
    }
  });

  // ── Eventos Globais de Navegação & Logout ─────────────────────────────────
  document.addEventListener('app:view', function (e) {
    const view = e.detail.view;
    if (view === 'sheet') {
      renderSheetView();
    } else if (view === 'admin') {
      renderAdminView();
    } else {
      const sb = $('sheet-bar');
      if (sb) sb.hidden = true;
    }
  });

  document.addEventListener('app:logout', function () {
    players = [];
    activeId = '';
    dirty = false;
    closeItemModal();
    renderLogin();
  });

  document.addEventListener('app:sync', function (e) {
    if (e.detail.rosterChanged && App.getView() === 'table' && miniContainer) {
      loadSheets().then(function () {
        if (miniContainer && App.getView() === 'table') renderMiniSheet(miniContainer);
      }).catch(function () {});
    }
  });

  // ── Partículas & Gotas (Com Pausa Automática em Aba Oculta / Modo Leve) ───
  function initAtmosphere() {
    const drips = $('drips');
    if (drips) {
      drips.innerHTML = [11, 29, 54, 77, 91].map(function (left, i) {
        return '<i class="dr" style="left:' + left + '%;--t:' + (9 + i * 2.1) + 's;--dl:' + (i * 1.9) + 's"></i>';
      }).join('');
    }

    const cv = $('cv');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const dots = [];
    let rafId = 0;

    function resize() {
      cv.width = window.innerWidth;
      cv.height = window.innerHeight;
    }

    function seed() {
      dots.length = 0;
      const count = Math.min(34, Math.max(16, Math.floor(window.innerWidth / 44)));
      for (let i = 0; i < count; i++) {
        dots.push({
          x: Math.random() * cv.width,
          y: Math.random() * cv.height,
          r: 0.8 + Math.random() * 1.9,
          vx: (Math.random() - 0.5) * 0.22,
          vy: -0.15 - Math.random() * 0.35,
          a: 0.15 + Math.random() * 0.45,
          ember: Math.random() < 0.35
        });
      }
    }

    function shouldAnimate() {
      return !document.hidden &&
        !App.prefs.softMode &&
        !document.body.classList.contains('vtt-mode') &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function tick() {
      if (!shouldAnimate()) {
        rafId = 0;
        ctx.clearRect(0, 0, cv.width, cv.height);
        return;
      }
      ctx.clearRect(0, 0, cv.width, cv.height);
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i];
        d.x += d.vx;
        d.y += d.vy;
        if (d.y < -10) { d.y = cv.height + 10; d.x = Math.random() * cv.width; }
        if (d.x < -10) d.x = cv.width + 10;
        if (d.x > cv.width + 10) d.x = -10;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fillStyle = d.ember
          ? 'rgba(224,78,52,' + d.a + ')'
          : 'rgba(222,196,148,' + (d.a * 0.7) + ')';
        ctx.fill();
      }
      rafId = requestAnimationFrame(tick);
    }

    function checkLoop() {
      if (shouldAnimate() && !rafId) {
        rafId = requestAnimationFrame(tick);
      } else if (!shouldAnimate() && rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
        ctx.clearRect(0, 0, cv.width, cv.height);
      }
    }

    resize();
    seed();
    checkLoop();

    window.addEventListener('resize', function () { resize(); seed(); });
    document.addEventListener('visibilitychange', checkLoop);
    document.addEventListener('app:prefs', checkLoop);
    document.addEventListener('app:view', checkLoop);
  }

  // ── API Pública para o VTT ────────────────────────────────────────────────
  window.SheetModule = {
    renderMiniSheet: renderMiniSheet,
    reload: loadSheets,
    getActivePlayer: activePlayer
  };

  initAtmosphere();
  bootSession(false);
})();
