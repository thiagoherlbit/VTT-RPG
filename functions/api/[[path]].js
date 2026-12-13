// ============================================================================
// Mesa & Grimório — Backend API (Cloudflare Pages Functions + D1 + R2)
// Caminho: functions/api/[[path]].js
// ============================================================================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Key'
};

let schemaReady = false;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function uid(prefix = '') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function safeJsonParse(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

// ── Auto-inicialização do Schema D1 (executa 1x por instância) ──────────────
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      pin TEXT NOT NULL UNIQUE,
      sheet_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS dice_log (
      id TEXT PRIMARY KEY,
      who TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'roll',
      expr TEXT NOT NULL,
      rolls_json TEXT NOT NULL,
      kept_json TEXT NOT NULL,
      modifier INTEGER NOT NULL DEFAULT 0,
      sides INTEGER NOT NULL DEFAULT 20,
      mode TEXT NOT NULL DEFAULT '',
      total INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      hidden INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data_b64 TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS auth_attempts (
      ip TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0,
      reset_at INTEGER NOT NULL DEFAULT 0
    )`),
    db.prepare(`INSERT OR IGNORE INTO app_state (key, value_json, version, updated_at) VALUES ('map', '{}', 1, 0)`),
    db.prepare(`INSERT OR IGNORE INTO app_state (key, value_json, version, updated_at) VALUES ('combat', '{}', 1, 0)`),
    db.prepare(`INSERT OR IGNORE INTO app_state (key, value_json, version, updated_at) VALUES ('library', '{}', 1, 0)`)
  ]);
  schemaReady = true;
}

// ── Estruturas Padrão ───────────────────────────────────────────────────────
function defaultSheet(name = 'Sem Nome') {
  return {
    name,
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

function defaultMapState() {
  return {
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

function defaultCombatState() {
  return {
    phase: 'idle',
    round: 0,
    turn: 0,
    order: [],
    currentTokenId: ''
  };
}

function defaultLibraryState() {
  return {
    maps: [],
    npcs: [],
    encounters: []
  };
}

// ── Helpers de Estado no D1 ─────────────────────────────────────────────────
async function getStateRow(db, key, fallbackObj) {
  const row = await db.prepare('SELECT value_json, version, updated_at FROM app_state WHERE key = ?')
    .bind(key)
    .first();
  if (!row) {
    return { value: fallbackObj, version: 1, updatedAt: 0 };
  }
  const parsed = safeJsonParse(row.value_json, {});
  const value = parsed && typeof parsed === 'object' && Object.keys(parsed).length
    ? { ...fallbackObj, ...parsed }
    : { ...fallbackObj };
  return {
    value,
    version: Number(row.version) || 1,
    updatedAt: Number(row.updated_at) || 0
  };
}

async function saveStateRow(db, key, value) {
  const now = Date.now();
  const payload = JSON.stringify(value);
  await db.prepare(
    `INSERT INTO app_state (key, value_json, version, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       version = app_state.version + 1,
       updated_at = excluded.updated_at`
  ).bind(key, payload, now).run();
}

async function getAllPlayers(db) {
  const res = await db.prepare('SELECT id, name, pin, sheet_json, updated_at FROM players ORDER BY rowid ASC').all();
  return (res.results || []).map((r) => ({
    id: r.id,
    name: r.name,
    pin: r.pin,
    sheet: { ...defaultSheet(r.name), ...safeJsonParse(r.sheet_json, {}) },
    updatedAt: Number(r.updated_at) || 0
  }));
}

function computeInitBonusFromSheet(sheet) {
  if (sheet && sheet.initBonus !== '' && sheet.initBonus !== null && sheet.initBonus !== undefined && Number.isFinite(Number(sheet.initBonus))) {
    return Number(sheet.initBonus);
  }
  const attrs = Array.isArray(sheet?.attrs) ? sheet.attrs : [];
  const dex = attrs.find((a) => Array.isArray(a) && /destreza|agilidade|dex|agi/i.test(String(a[0] || '')));
  if (dex) {
    return Math.floor(((Number(dex[1]) || 10) - 10) / 2);
  }
  return 0;
}

function sanitizeSheetForPlayer(sheet) {
  const copy = { ...sheet };
  delete copy.mnotes;
  return copy;
}

function sanitizeMapForRole(map, isMaster) {
  if (isMaster) return map;
  const mode = map.npcHpMode || 'bar';
  const visibleTokens = (map.tokens || [])
    .filter((t) => !t.hidden)
    .map((t) => {
      if (t.kind !== 'npc') return t;
      const clean = { ...t };
      delete clean.note;
      const mhp = Math.max(1, Number(t.mhp) || 1);
      const hp = clamp(Number(t.hp) || 0, 0, mhp);
      if (mode === 'hidden') {
        delete clean.hp;
        delete clean.mhp;
      } else if (mode === 'bar') {
        const pct = Math.round((hp / mhp) * 100);
        clean.hpPct = pct;
        clean.hpStatus = hp <= 0 ? 'Derrotado' : pct <= 25 ? 'Crítico' : pct <= 60 ? 'Ferido' : 'Ileso';
        delete clean.hp;
        delete clean.mhp;
      }
      return clean;
    });

  return { ...map, tokens: visibleTokens };
}

function sanitizeCombatForRole(combat, map, isMaster) {
  if (isMaster) return combat;
  const hiddenIds = new Set((map.tokens || []).filter((t) => t.hidden).map((t) => t.id));
  const order = (combat.order || [])
    .filter((e) => !e.hidden && !hiddenIds.has(e.tokenId))
    .map((e) => {
      const c = { ...e };
      if (c.kind === 'npc') delete c.mod;
      return c;
    });
  return { ...combat, order };
}

// ── Parser e Executor de Rolagem de Dados ───────────────────────────────────
function rollDiceExpression(rawExpr, mode = '') {
  const clean = String(rawExpr || '').replace(/\s+/g, '').toLowerCase();
  if (!clean || clean.length > 64) {
    throw new Error('Expressão de dados inválida.');
  }

  const normalized = clean.startsWith('-') || clean.startsWith('+') ? clean : '+' + clean;
  const tokenRegex = /([+-])(\d*d\d+|\d+)/g;
  let match;
  let consumed = 0;
  const terms = [];

  while ((match = tokenRegex.exec(normalized)) !== null) {
    consumed += match[0].length;
    const sign = match[1] === '-' ? -1 : 1;
    const body = match[2];
    if (body.includes('d')) {
      const [qStr, sStr] = body.split('d');
      const qty = qStr === '' ? 1 : Number(qStr);
      const sides = Number(sStr);
      if (!Number.isInteger(qty) || qty < 1 || qty > 30 || !Number.isInteger(sides) || sides < 2 || sides > 1000) {
        throw new Error('Quantidade ou faces de dado fora do limite (1-30d2-1000).');
      }
      terms.push({ type: 'dice', sign, qty, sides });
    } else {
      const val = Number(body);
      if (!Number.isFinite(val) || val > 9999) {
        throw new Error('Modificador numérico inválido.');
      }
      terms.push({ type: 'flat', sign, value: val });
    }
  }

  if (consumed !== normalized.length || !terms.length) {
    throw new Error('Fórmula não reconhecida. Exemplos: 1d20+5, 2d6+1d4+3.');
  }

  const diceTerms = terms.filter((t) => t.type === 'dice');
  if (!diceTerms.length) {
    throw new Error('Inclua pelo menos um dado na fórmula (ex: 1d20).');
  }

  const singleD20 = diceTerms.length === 1 && diceTerms[0].qty === 1 && diceTerms[0].sides === 20 && diceTerms[0].sign === 1;
  const effectiveMode = singleD20 && (mode === 'adv' || mode === 'dis') ? mode : '';

  const allRolls = [];
  const keptRolls = [];
  let diceSubtotal = 0;
  let flatTotal = 0;

  for (const term of terms) {
    if (term.type === 'flat') {
      flatTotal += term.sign * term.value;
      continue;
    }

    if (effectiveMode && term === diceTerms[0]) {
      const r1 = Math.floor(Math.random() * 20) + 1;
      const r2 = Math.floor(Math.random() * 20) + 1;
      const chosen = effectiveMode === 'adv' ? Math.max(r1, r2) : Math.min(r1, r2);
      allRolls.push(r1, r2);
      keptRolls.push(chosen);
      diceSubtotal += chosen;
    } else {
      for (let i = 0; i < term.qty; i++) {
        const r = Math.floor(Math.random() * term.sides) + 1;
        allRolls.push(r);
        keptRolls.push(r);
        diceSubtotal += term.sign * r;
      }
    }
  }

  const primarySides = diceTerms.length === 1 ? diceTerms[0].sides : 0;

  return {
    expr: clean,
    rolls: allRolls,
    kept: keptRolls,
    modifier: flatTotal,
    sides: primarySides,
    mode: effectiveMode,
    total: diceSubtotal + flatTotal
  };
}

async function appendDiceLog(db, entry) {
  await db.prepare(
    `INSERT INTO dice_log (id, who, owner_id, kind, expr, rolls_json, kept_json, modifier, sides, mode, total, label, hidden, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    entry.id,
    entry.who,
    entry.ownerId || '',
    entry.kind || 'roll',
    entry.expr || '',
    JSON.stringify(entry.rolls || []),
    JSON.stringify(entry.kept || []),
    Number(entry.modifier) || 0,
    Number(entry.sides) || 0,
    entry.mode || '',
    Number(entry.total) || 0,
    entry.label || '',
    entry.hidden ? 1 : 0,
    entry.createdAt || Date.now()
  ).run();

  await db.prepare(
    `DELETE FROM dice_log WHERE id NOT IN (SELECT id FROM dice_log ORDER BY created_at DESC LIMIT 60)`
  ).run();
}

async function getDiceLog(db, isMaster) {
  const sql = isMaster
    ? 'SELECT * FROM dice_log ORDER BY created_at DESC LIMIT 45'
    : 'SELECT * FROM dice_log WHERE hidden = 0 ORDER BY created_at DESC LIMIT 45';
  const res = await db.prepare(sql).all();
  return (res.results || []).reverse().map((r) => ({
    id: r.id,
    who: r.who,
    ownerId: r.owner_id,
    kind: r.kind,
    expr: r.expr,
    rolls: safeJsonParse(r.rolls_json, []),
    kept: safeJsonParse(r.kept_json, []),
    modifier: Number(r.modifier) || 0,
    sides: Number(r.sides) || 0,
    mode: r.mode || '',
    total: Number(r.total) || 0,
    label: r.label || '',
    hidden: Boolean(r.hidden),
    at: Number(r.created_at) || 0
  }));
}

// ── Autenticação & Rate Limit ───────────────────────────────────────────────
async function checkRateLimit(db, ip) {
  const now = Date.now();
  const row = await db.prepare('SELECT count, reset_at FROM auth_attempts WHERE ip = ?').bind(ip).first();
  if (row && Number(row.reset_at) > now && Number(row.count) >= 12) {
    return false;
  }
  return true;
}

async function recordAuthFailure(db, ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const row = await db.prepare('SELECT count, reset_at FROM auth_attempts WHERE ip = ?').bind(ip).first();
  if (!row || Number(row.reset_at) <= now) {
    await db.prepare('INSERT OR REPLACE INTO auth_attempts (ip, count, reset_at) VALUES (?, 1, ?)')
      .bind(ip, now + windowMs)
      .run();
  } else {
    await db.prepare('UPDATE auth_attempts SET count = count + 1 WHERE ip = ?').bind(ip).run();
  }
}

async function clearAuthFailures(db, ip) {
  await db.prepare('DELETE FROM auth_attempts WHERE ip = ?').bind(ip).run();
}

async function authenticate(request, env, ip) {
  const key = (request.headers.get('X-Key') || '').trim();
  if (!key) {
    return { error: 'Código de acesso não informado.', status: 401 };
  }

  const allowed = await checkRateLimit(env.DB, ip);
  if (!allowed) {
    return { error: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente novamente.', status: 429 };
  }

  if (timingSafeEqual(key, env.MASTER_KEY)) {
    await clearAuthFailures(env.DB, ip);
    return { role: 'master', id: 'master', name: 'Mestre' };
  }

  const players = await getAllPlayers(env.DB);
  const found = players.find((p) => timingSafeEqual(key, p.pin));
  if (found) {
    await clearAuthFailures(env.DB, ip);
    return { role: 'player', id: found.id, name: found.name, player: found };
  }

  await recordAuthFailure(env.DB, ip);
  return { error: 'Código de acesso inválido.', status: 401 };
}

// ── Sincronização de Token do Jogador quando a Ficha Muda ───────────────────
function syncPlayerTokenFromSheet(map, playerId, playerName, sheet) {
  let changed = false;
  const tokens = (map.tokens || []).map((t) => {
    if (t.kind === 'player' && t.owner === playerId) {
      changed = true;
      return {
        ...t,
        name: sheet.name || playerName,
        avatar: sheet.avatar || '',
        hp: Number(sheet.hp?.c ?? 20),
        mhp: Math.max(1, Number(sheet.hp?.m ?? 20)),
        ac: Number(sheet.ac ?? 10),
        speed: Number(sheet.speed) > 0 ? Number(sheet.speed) : 9,
        initBonus: computeInitBonusFromSheet(sheet)
      };
    }
    return t;
  });
  return { changed, tokens };
}

// ── Handler Principal ───────────────────────────────────────────────────────
export async function onRequest(context) {
  try {
    const { request, env } = context;
    const url = new URL(request.url);
    const rawPath = url.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
    const parts = rawPath ? rawPath.split('/') : [];
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (!env.DB || !env.MASTER_KEY) {
      return json({ error: 'Configuração ausente no Cloudflare: banco D1 "DB" ou variável "MASTER_KEY".' }, 500);
    }

    await ensureSchema(env.DB);

    // Rota pública para servir imagens salvas (R2 ou D1)
    if (method === 'GET' && parts[0] === 'asset' && parts[1]) {
      const assetId = parts[1];
      if (env.MEDIA) {
        const obj = await env.MEDIA.get(assetId);
        if (obj) {
          return new Response(obj.body, {
            headers: {
              'Content-Type': obj.httpMetadata?.contentType || 'image/webp',
              'Cache-Control': 'public, max-age=31536000, immutable',
              ...CORS_HEADERS
            }
          });
        }
      }
      const row = await env.DB.prepare('SELECT mime, data_b64 FROM media_assets WHERE id = ?').bind(assetId).first();
      if (!row) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS });
      }
      const binary = Uint8Array.from(atob(row.data_b64), (c) => c.charCodeAt(0));
      return new Response(binary, {
        headers: {
          'Content-Type': row.mime || 'image/webp',
          'Cache-Control': 'public, max-age=31536000, immutable',
          ...CORS_HEADERS
        }
      });
    }

    const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
    const auth = await authenticate(request, env, ip);
    if (auth.error) {
      return json({ error: auth.error }, auth.status);
    }
    const isMaster = auth.role === 'master';

    // ── GET /api/me ───────────────────────────────────────────────────────────
    if (method === 'GET' && parts[0] === 'me') {
      return json({
        role: auth.role,
        id: auth.id,
        name: auth.name,
        hasR2: Boolean(env.MEDIA)
      });
    }

    // ── GET /api/sync ─────────────────────────────────────────────────────────
    if (method === 'GET' && parts[0] === 'sync') {
      const [mapRow, combatRow, libRow, pingRow, players, dice] = await Promise.all([
        getStateRow(env.DB, 'map', defaultMapState()),
        getStateRow(env.DB, 'combat', defaultCombatState()),
        isMaster ? getStateRow(env.DB, 'library', defaultLibraryState()) : Promise.resolve(null),
        getStateRow(env.DB, 'ping', { id: '', x: 50, y: 50, who: '', color: '#f6e2a8', at: 0 }),
        getAllPlayers(env.DB),
        getDiceLog(env.DB, isMaster)
      ]);

      const roster = players.map((p) => ({
        id: p.id,
        name: p.name,
        charName: p.sheet.name || p.name,
        avatar: p.sheet.avatar || '',
        hp: Number(p.sheet.hp?.c ?? 20),
        mhp: Math.max(1, Number(p.sheet.hp?.m ?? 20)),
        ac: Number(p.sheet.ac ?? 10),
        speed: Number(p.sheet.speed) > 0 ? Number(p.sheet.speed) : 9,
        initBonus: computeInitBonusFromSheet(p.sheet)
      }));

      const safeMap = sanitizeMapForRole(mapRow.value, isMaster);
      const safeCombat = sanitizeCombatForRole(combatRow.value, mapRow.value, isMaster);

      return json({
        serverTime: Date.now(),
        versions: {
          map: mapRow.version,
          combat: combatRow.version,
          library: libRow ? libRow.version : 0,
          ping: pingRow.version
        },
        map: safeMap,
        combat: safeCombat,
        library: isMaster ? libRow.value : null,
        ping: pingRow.value,
        roster,
        dice
      });
    }

    // ── GET /api/sheets ───────────────────────────────────────────────────────
    if (method === 'GET' && parts[0] === 'sheets') {
      const players = await getAllPlayers(env.DB);
      if (isMaster) {
        return json({ players });
      }
      const mine = players
        .filter((p) => p.id === auth.id)
        .map((p) => ({
          id: p.id,
          name: p.name,
          sheet: sanitizeSheetForPlayer(p.sheet),
          updatedAt: p.updatedAt
        }));
      return json({ players: mine });
    }

    // ── PUT /api/sheet/:playerId ──────────────────────────────────────────────
    if (method === 'PUT' && parts[0] === 'sheet' && parts[1]) {
      const targetId = parts[1];
      if (!isMaster && auth.id !== targetId) {
        return json({ error: 'Sem permissão para editar esta ficha.' }, 403);
      }

      const existing = await env.DB.prepare('SELECT id, name, pin, sheet_json FROM players WHERE id = ?')
        .bind(targetId)
        .first();
      if (!existing) {
        return json({ error: 'Jogador não encontrado.' }, 404);
      }

      const prevSheet = { ...defaultSheet(existing.name), ...safeJsonParse(existing.sheet_json, {}) };
      const incoming = await request.json();
      const nextSheet = { ...defaultSheet(existing.name), ...incoming };

      if (!isMaster) {
        nextSheet.mnotes = prevSheet.mnotes || '';
        nextSheet.lock = Boolean(prevSheet.lock);
        if (prevSheet.lock) {
          nextSheet.attrs = prevSheet.attrs;
          nextSheet.level = prevSheet.level;
        }
      }

      const now = Date.now();
      await env.DB.prepare('UPDATE players SET sheet_json = ?, updated_at = ? WHERE id = ?')
        .bind(JSON.stringify(nextSheet), now, targetId)
        .run();

      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const synced = syncPlayerTokenFromSheet(mapRow.value, targetId, existing.name, nextSheet);
      if (synced.changed) {
        await saveStateRow(env.DB, 'map', { ...mapRow.value, tokens: synced.tokens });
      }

      return json({ ok: true, sheet: isMaster ? nextSheet : sanitizeSheetForPlayer(nextSheet) });
    }

    // ── POST /api/players (Mestre) ────────────────────────────────────────────
    if (method === 'POST' && parts[0] === 'players') {
      if (!isMaster) return json({ error: 'Apenas o Mestre pode criar jogadores.' }, 403);
      const body = await request.json();
      const name = String(body.name || '').trim().slice(0, 40);
      const pin = String(body.pin || '').trim().slice(0, 40);
      if (!name || !pin) {
        return json({ error: 'Informe o nome e o código de acesso (PIN) do jogador.' }, 400);
      }
      if (timingSafeEqual(pin, env.MASTER_KEY)) {
        return json({ error: 'O PIN do jogador não pode ser igual à senha do Mestre.' }, 400);
      }

      const id = uid('pl_');
      const sheet = defaultSheet(name);
      try {
        await env.DB.prepare('INSERT INTO players (id, name, pin, sheet_json, updated_at) VALUES (?, ?, ?, ?, ?)')
          .bind(id, name, pin, JSON.stringify(sheet), Date.now())
          .run();
      } catch {
        return json({ error: 'Já existe um jogador usando esse código PIN.' }, 409);
      }

      return json({ ok: true, player: { id, name, pin, sheet } });
    }

    // ── DELETE /api/players/:playerId (Mestre) ────────────────────────────────
    if (method === 'DELETE' && parts[0] === 'players' && parts[1]) {
      if (!isMaster) return json({ error: 'Apenas o Mestre pode remover jogadores.' }, 403);
      const targetId = parts[1];
      await env.DB.prepare('DELETE FROM players WHERE id = ?').bind(targetId).run();

      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const nextTokens = (mapRow.value.tokens || []).filter((t) => !(t.kind === 'player' && t.owner === targetId));
      await saveStateRow(env.DB, 'map', { ...mapRow.value, tokens: nextTokens });

      return json({ ok: true });
    }

    // ── POST /api/vtt/table (Operações da Mesa — Mestre) ──────────────────────
    if (method === 'POST' && parts[0] === 'vtt' && parts[1] === 'table') {
      if (!isMaster) return json({ error: 'Apenas o Mestre pode alterar a mesa.' }, 403);
      const body = await request.json();
      const op = body.op;
      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const map = mapRow.value;

      if (op === 'activate_map') {
        const src = body.map || {};
        const keptPlayers = (map.tokens || []).filter((t) => t.kind === 'player');
        const keptNpcs = body.keepTokens ? (map.tokens || []).filter((t) => t.kind !== 'player') : [];
        const nextMap = {
          ...map,
          mapId: src.id || uid('map_'),
          name: String(src.name || 'Mapa sem nome'),
          bg: String(src.bg || ''),
          grid: Number(src.grid) >= 0 ? Number(src.grid) : 24,
          gridColor: src.gridColor || map.gridColor || '#ffffff',
          gridOpacity: src.gridOpacity !== undefined ? Number(src.gridOpacity) : (map.gridOpacity ?? 0.16),
          gridOffsetX: Number(src.gridOffsetX) || 0,
          gridOffsetY: Number(src.gridOffsetY) || 0,
          cellMeters: Number(src.cellMeters) > 0 ? Number(src.cellMeters) : 1.5,
          fog: body.keepFog ? map.fog : { on: Boolean(src.fogOn), ops: [] },
          tokens: [...keptPlayers, ...keptNpcs]
        };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'update_map_settings') {
        const nextMap = {
          ...map,
          name: body.name !== undefined ? String(body.name) : map.name,
          grid: body.grid !== undefined ? clamp(Number(body.grid) || 0, 0, 120) : map.grid,
          gridColor: body.gridColor !== undefined ? String(body.gridColor) : map.gridColor,
          gridOpacity: body.gridOpacity !== undefined ? clamp(Number(body.gridOpacity), 0, 1) : map.gridOpacity,
          gridOffsetX: body.gridOffsetX !== undefined ? clamp(Number(body.gridOffsetX) || 0, -200, 200) : map.gridOffsetX,
          gridOffsetY: body.gridOffsetY !== undefined ? clamp(Number(body.gridOffsetY) || 0, -200, 200) : map.gridOffsetY,
          cellMeters: body.cellMeters !== undefined ? clamp(Number(body.cellMeters) || 1.5, 0.5, 50) : map.cellMeters,
          freeMove: body.freeMove !== undefined ? Boolean(body.freeMove) : map.freeMove,
          npcHpMode: ['hidden', 'bar', 'exact'].includes(body.npcHpMode) ? body.npcHpMode : (map.npcHpMode || 'bar')
        };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'put_player') {
        const players = await getAllPlayers(env.DB);
        const pl = players.find((p) => p.id === body.playerId);
        if (!pl) return json({ error: 'Jogador não encontrado.' }, 404);

        const exists = (map.tokens || []).some((t) => t.kind === 'player' && t.owner === pl.id);
        let nextTokens = [...(map.tokens || [])];
        if (!exists) {
          const offset = (nextTokens.filter((t) => t.kind === 'player').length) * 4;
          nextTokens.push({
            id: uid('tok_'),
            kind: 'player',
            owner: pl.id,
            name: pl.sheet.name || pl.name,
            avatar: pl.sheet.avatar || '',
            x: clamp(20 + offset, 5, 92),
            y: 50,
            size: 1,
            color: '#2e6f95',
            hp: Number(pl.sheet.hp?.c ?? 20),
            mhp: Math.max(1, Number(pl.sheet.hp?.m ?? 20)),
            ac: Number(pl.sheet.ac ?? 10),
            speed: Number(pl.sheet.speed) > 0 ? Number(pl.sheet.speed) : 9,
            initBonus: computeInitBonusFromSheet(pl.sheet),
            hidden: false,
            conditions: []
          });
        }
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'remove_player') {
        const nextTokens = (map.tokens || []).filter((t) => !(t.kind === 'player' && t.owner === body.playerId));
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'spawn_npc') {
        const tpl = body.npc || {};
        const sameCount = (map.tokens || []).filter((t) => t.kind === 'npc' && t.tplId === tpl.id).length;
        const label = sameCount > 0 ? `${tpl.name || 'NPC'} #${sameCount + 1}` : (tpl.name || 'NPC');
        const hp = Math.max(1, Number(tpl.hp) || 15);
        const tok = {
          id: uid('tok_'),
          kind: 'npc',
          tplId: tpl.id || '',
          owner: 'master',
          name: label,
          avatar: tpl.avatar || '',
          x: clamp(Number(body.x) || (58 + (sameCount % 5) * 4), 4, 95),
          y: clamp(Number(body.y) || (42 + Math.floor(sameCount / 5) * 6), 4, 95),
          size: clamp(Number(tpl.size) || 1, 1, 4),
          color: tpl.color || '#9e1b1b',
          hp,
          mhp: hp,
          ac: Number(tpl.ac) || 12,
          speed: Number(tpl.speed) > 0 ? Number(tpl.speed) : 9,
          initBonus: Number(tpl.initBonus) || 0,
          note: String(tpl.note || ''),
          hidden: Boolean(body.hidden),
          conditions: []
        };
        const nextMap = { ...map, tokens: [...(map.tokens || []), tok] };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap, token: tok });
      }

      if (op === 'load_encounter') {
        const items = Array.isArray(body.npcs) ? body.npcs : [];
        let nextTokens = [...(map.tokens || [])];
        let idx = 0;
        for (const pack of items) {
          const tpl = pack.npc || {};
          const qty = clamp(Number(pack.qty) || 1, 1, 12);
          for (let i = 0; i < qty; i++) {
            const sameCount = nextTokens.filter((t) => t.kind === 'npc' && t.tplId === tpl.id).length;
            const hp = Math.max(1, Number(tpl.hp) || 15);
            nextTokens.push({
              id: uid('tok_'),
              kind: 'npc',
              tplId: tpl.id || '',
              owner: 'master',
              name: sameCount > 0 || qty > 1 ? `${tpl.name || 'Inimigo'} #${sameCount + 1}` : (tpl.name || 'Inimigo'),
              avatar: tpl.avatar || '',
              x: clamp(55 + (idx % 5) * 5, 5, 94),
              y: clamp(32 + Math.floor(idx / 5) * 7, 5, 94),
              size: clamp(Number(tpl.size) || 1, 1, 4),
              color: tpl.color || '#9e1b1b',
              hp,
              mhp: hp,
              ac: Number(tpl.ac) || 12,
              speed: Number(tpl.speed) > 0 ? Number(tpl.speed) : 9,
              initBonus: Number(tpl.initBonus) || 0,
              note: String(tpl.note || ''),
              hidden: Boolean(body.hidden),
              conditions: []
            });
            idx++;
          }
        }
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'duplicate_token') {
        const src = (map.tokens || []).find((t) => t.id === body.id);
        if (!src) return json({ error: 'Token não encontrado.' }, 404);
        const copy = {
          ...src,
          id: uid('tok_'),
          name: `${src.name} (2)`,
          x: clamp((Number(src.x) || 50) + 3.5, 2, 97),
          y: clamp((Number(src.y) || 50) + 3.5, 2, 97),
          conditions: [...(src.conditions || [])]
        };
        const nextMap = { ...map, tokens: [...(map.tokens || []), copy] };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'update_token') {
        const nextTokens = (map.tokens || []).map((t) => {
          if (t.id !== body.id) return t;
          const u = { ...t };
          if (body.name !== undefined) u.name = String(body.name).slice(0, 40) || u.name;
          if (body.hidden !== undefined) u.hidden = Boolean(body.hidden);
          if (body.size !== undefined) u.size = clamp(Number(body.size) || 1, 1, 4);
          if (body.color !== undefined) u.color = String(body.color);
          if (body.conditions !== undefined && Array.isArray(body.conditions)) u.conditions = body.conditions;
          if (body.mhp !== undefined) u.mhp = Math.max(1, Number(body.mhp) || 1);
          if (body.hp !== undefined) u.hp = clamp(Number(body.hp) || 0, 0, u.mhp || 9999);
          if (body.hpDelta !== undefined) u.hp = clamp((Number(u.hp) || 0) + (Number(body.hpDelta) || 0), 0, u.mhp || 9999);
          return u;
        });
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);

        const combatRow = await getStateRow(env.DB, 'combat', defaultCombatState());
        if (combatRow.value.phase !== 'idle') {
          const updatedTok = nextTokens.find((t) => t.id === body.id);
          if (updatedTok) {
            const nextOrder = (combatRow.value.order || []).map((e) => {
              if (e.tokenId !== updatedTok.id) return e;
              return {
                ...e,
                name: updatedTok.name,
                hidden: Boolean(updatedTok.hidden),
                alive: updatedTok.kind === 'player' ? true : Number(updatedTok.hp) > 0
              };
            });
            await saveStateRow(env.DB, 'combat', { ...combatRow.value, order: nextOrder });
          }
        }

        return json({ ok: true, map: nextMap });
      }

      if (op === 'remove_token') {
        const nextTokens = (map.tokens || []).filter((t) => t.id !== body.id);
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      if (op === 'clear_npcs') {
        const nextTokens = (map.tokens || []).filter((t) => t.kind === 'player');
        const nextMap = { ...map, tokens: nextTokens };
        await saveStateRow(env.DB, 'map', nextMap);
        return json({ ok: true, map: nextMap });
      }

      return json({ error: 'Operação de mesa desconhecida.' }, 400);
    }

    // ── POST /api/vtt/move (Movimento de Token — Mestre ou Jogador no Turno) ──
    if (method === 'POST' && parts[0] === 'vtt' && parts[1] === 'move') {
      const body = await request.json();
      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const combatRow = await getStateRow(env.DB, 'combat', defaultCombatState());
      const map = mapRow.value;
      const combat = combatRow.value;

      const tok = (map.tokens || []).find((t) => t.id === body.id);
      if (!tok) return json({ error: 'Token não encontrado.' }, 404);

      const nx = clamp(Number(body.x), 0.5, 99.5);
      const ny = clamp(Number(body.y), 0.5, 99.5);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        return json({ error: 'Coordenadas inválidas.' }, 400);
      }

      const aspect = Number(body.aspect) > 0 ? Number(body.aspect) : 0.65;
      const cols = Number(map.grid) || 24;
      const metersPerCell = Number(map.cellMeters) || 1.5;
      const dxCells = ((nx - tok.x) / 100) * cols;
      const dyCells = ((ny - tok.y) / 100) * cols * aspect;
      const movedMeters = Math.round(Math.hypot(dxCells, dyCells) * metersPerCell * 10) / 10;

      if (!isMaster) {
        if (tok.owner !== auth.id) {
          return json({ error: 'Você só pode mover o seu próprio token.' }, 403);
        }
        if (combat.phase === 'idle') {
          if (map.freeMove === false) {
            return json({ error: 'O Mestre travou o movimento fora de combate.' }, 403);
          }
        } else if (combat.phase === 'rolling') {
          return json({ error: 'Aguarde a rolagem de iniciativa terminar.' }, 403);
        } else if (combat.phase === 'running') {
          const cur = (combat.order || []).find((e) => e.tokenId === combat.currentTokenId) || combat.order[combat.turn];
          if (!cur || cur.tokenId !== tok.id) {
            return json({ error: 'Não é o seu turno para se mover.' }, 403);
          }
          const remaining = Math.max(0, (Number(cur.limit) || 9) - (Number(cur.moved) || 0));
          if (movedMeters > remaining + 0.35) {
            return json({ error: `Movimento excede o restante (${remaining.toFixed(1)}m).` }, 400);
          }
          cur.moved = Math.round(((Number(cur.moved) || 0) + movedMeters) * 10) / 10;
          await saveStateRow(env.DB, 'combat', combat);
        }
      } else if (combat.phase === 'running') {
        const entry = (combat.order || []).find((e) => e.tokenId === tok.id);
        if (entry && entry.tokenId === combat.currentTokenId) {
          entry.moved = Math.round(((Number(entry.moved) || 0) + movedMeters) * 10) / 10;
          await saveStateRow(env.DB, 'combat', combat);
        }
      }

      const nextTokens = (map.tokens || []).map((t) => (t.id === tok.id ? { ...t, x: nx, y: ny } : t));
      await saveStateRow(env.DB, 'map', { ...map, tokens: nextTokens });
      return json({ ok: true, movedMeters });
    }

    // ── POST /api/vtt/fog (Névoa de Guerra — Mestre) ──────────────────────────
    if (method === 'POST' && parts[0] === 'vtt' && parts[1] === 'fog') {
      if (!isMaster) return json({ error: 'Apenas o Mestre controla a Névoa de Guerra.' }, 403);
      const body = await request.json();
      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const map = mapRow.value;
      const fog = map.fog && typeof map.fog === 'object' ? { on: Boolean(map.fog.on), ops: [...(map.fog.ops || [])] } : { on: false, ops: [] };

      if (body.op === 'cover_all') {
        fog.on = true;
        fog.ops = [];
      } else if (body.op === 'reveal_all') {
        fog.on = false;
        fog.ops = [];
      } else if (body.op === 'undo') {
        fog.ops.pop();
      } else if (body.stroke && typeof body.stroke === 'object') {
        fog.on = true;
        fog.ops.push(body.stroke);
        if (fog.ops.length > 260) {
          fog.ops = fog.ops.slice(fog.ops.length - 260);
        }
      }

      await saveStateRow(env.DB, 'map', { ...map, fog });
      return json({ ok: true, fog });
    }

    // ── POST /api/vtt/ping (Ping no Mapa — Todos) ─────────────────────────────
    if (method === 'POST' && parts[0] === 'vtt' && parts[1] === 'ping') {
      const body = await request.json();
      const ping = {
        id: uid('pg_'),
        x: clamp(Number(body.x) || 50, 0, 100),
        y: clamp(Number(body.y) || 50, 0, 100),
        who: auth.name,
        color: isMaster ? '#f6e2a8' : '#e03c49',
        at: Date.now()
      };
      await saveStateRow(env.DB, 'ping', ping);
      return json({ ok: true, ping });
    }

    // ── POST /api/vtt/library (Mapas, NPCs e Encontros — Mestre) ──────────────
    if (method === 'POST' && parts[0] === 'vtt' && parts[1] === 'library') {
      if (!isMaster) return json({ error: 'Apenas o Mestre pode editar a biblioteca.' }, 403);
      const body = await request.json();
      const libRow = await getStateRow(env.DB, 'library', defaultLibraryState());
      const nextLib = {
        maps: Array.isArray(body.maps) ? body.maps : libRow.value.maps,
        npcs: Array.isArray(body.npcs) ? body.npcs : libRow.value.npcs,
        encounters: Array.isArray(body.encounters) ? body.encounters : libRow.value.encounters
      };
      await saveStateRow(env.DB, 'library', nextLib);
      return json({ ok: true, library: nextLib });
    }

    // ── POST /api/dice/roll (Rolagem de Dados) ────────────────────────────────
    if (method === 'POST' && parts[0] === 'dice' && parts[1] === 'roll') {
      const body = await request.json();
      const rolled = rollDiceExpression(body.expr, body.mode);
      const hidden = isMaster && Boolean(body.hidden);
      const entry = {
        id: uid('rl_'),
        who: auth.name,
        ownerId: auth.id,
        kind: 'roll',
        expr: rolled.expr,
        rolls: rolled.rolls,
        kept: rolled.kept,
        modifier: rolled.modifier,
        sides: rolled.sides,
        mode: rolled.mode,
        total: rolled.total,
        label: String(body.label || '').slice(0, 60),
        hidden,
        createdAt: Date.now()
      };
      await appendDiceLog(env.DB, entry);
      return json({ ok: true, entry });
    }

    // ── POST /api/combat (Iniciativa e Turnos) ────────────────────────────────
    if (method === 'POST' && parts[0] === 'combat') {
      const body = await request.json();
      const op = body.op;
      const mapRow = await getStateRow(env.DB, 'map', defaultMapState());
      const combatRow = await getStateRow(env.DB, 'combat', defaultCombatState());
      const map = mapRow.value;
      const combat = combatRow.value;

      const sortOrder = (arr) =>
        [...arr].sort((a, b) => {
          const ai = a.init === null ? -9999 : Number(a.init);
          const bi = b.init === null ? -9999 : Number(b.init);
          if (bi !== ai) return bi - ai;
          return (Number(b.mod) || 0) - (Number(a.mod) || 0);
        });

      const maybeStartRunning = (c) => {
        if (c.phase === 'rolling' && c.order.length > 0 && c.order.every((e) => e.init !== null)) {
          c.order = sortOrder(c.order);
          c.phase = 'running';
          c.round = 1;
          c.turn = 0;
          c.currentTokenId = c.order[0]?.tokenId || '';
          if (c.order[0]) c.order[0].moved = 0;
        }
      };

      if (op === 'start') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode iniciar o combate.' }, 403);
        const tokens = map.tokens || [];
        if (!tokens.length) {
          return json({ error: 'Coloque pelo menos um token na mesa antes de iniciar o combate.' }, 400);
        }
        const order = tokens.map((t) => ({
          tokenId: t.id,
          name: t.name,
          avatar: t.avatar || '',
          kind: t.kind,
          owner: t.owner || 'master',
          mod: Number(t.initBonus) || 0,
          init: null,
          moved: 0,
          limit: Number(t.speed) > 0 ? Number(t.speed) : 9,
          alive: t.kind === 'player' ? true : Number(t.hp) > 0,
          hidden: Boolean(t.hidden)
        }));
        const nextCombat = { phase: 'rolling', round: 1, turn: 0, order, currentTokenId: '' };
        await saveStateRow(env.DB, 'combat', nextCombat);
        await appendDiceLog(env.DB, {
          id: uid('ev_'),
          who: 'Mesa',
          kind: 'event',
          expr: '',
          total: 0,
          label: '⚔️ Combate iniciado! Rolem iniciativa.',
          createdAt: Date.now()
        });
        return json({ ok: true, combat: nextCombat });
      }

      if (op === 'roll_initiative') {
        const entry = (combat.order || []).find((e) => e.tokenId === body.tokenId);
        if (!entry) return json({ error: 'Combatente não encontrado.' }, 404);
        if (!isMaster && entry.owner !== auth.id) {
          return json({ error: 'Você só pode rolar a iniciativa do seu personagem.' }, 403);
        }
        if (entry.init !== null && !isMaster) {
          return json({ error: 'Iniciativa já foi rolada.' }, 400);
        }

        const mod = Number(entry.mod) || 0;
        const expr = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : ''}${mod}`;
        const rolled = rollDiceExpression(expr);
        entry.init = rolled.total;

        await appendDiceLog(env.DB, {
          id: uid('rl_'),
          who: entry.name,
          ownerId: entry.owner,
          kind: 'roll',
          expr: rolled.expr,
          rolls: rolled.rolls,
          kept: rolled.kept,
          modifier: rolled.modifier,
          sides: 20,
          mode: '',
          total: rolled.total,
          label: 'Iniciativa',
          hidden: Boolean(entry.hidden),
          createdAt: Date.now()
        });

        combat.order = sortOrder(combat.order);
        maybeStartRunning(combat);
        await saveStateRow(env.DB, 'combat', combat);
        return json({ ok: true, combat, entry });
      }

      if (op === 'roll_pending') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode rolar os pendentes.' }, 403);
        for (const entry of combat.order || []) {
          if (entry.init === null) {
            const mod = Number(entry.mod) || 0;
            const d20 = Math.floor(Math.random() * 20) + 1;
            entry.init = d20 + mod;
          }
        }
        combat.order = sortOrder(combat.order);
        maybeStartRunning(combat);
        await saveStateRow(env.DB, 'combat', combat);
        return json({ ok: true, combat });
      }

      if (op === 'set_initiative') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode editar a iniciativa.' }, 403);
        const entry = (combat.order || []).find((e) => e.tokenId === body.tokenId);
        if (entry) {
          entry.init = Number(body.init) || 0;
          combat.order = sortOrder(combat.order);
          if (combat.phase === 'running' && combat.currentTokenId) {
            const idx = combat.order.findIndex((e) => e.tokenId === combat.currentTokenId);
            if (idx >= 0) combat.turn = idx;
          } else {
            maybeStartRunning(combat);
          }
          await saveStateRow(env.DB, 'combat', combat);
        }
        return json({ ok: true, combat });
      }

      if (op === 'add_combatant') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode adicionar reforços.' }, 403);
        const tok = (map.tokens || []).find((t) => t.id === body.tokenId);
        if (!tok) return json({ error: 'Token não encontrado na mesa.' }, 404);
        if (!(combat.order || []).some((e) => e.tokenId === tok.id)) {
          const mod = Number(tok.initBonus) || 0;
          const initVal = body.init !== undefined ? Number(body.init) : (Math.floor(Math.random() * 20) + 1 + mod);
          combat.order.push({
            tokenId: tok.id,
            name: tok.name,
            avatar: tok.avatar || '',
            kind: tok.kind,
            owner: tok.owner || 'master',
            mod,
            init: combat.phase === 'rolling' ? null : initVal,
            moved: 0,
            limit: Number(tok.speed) > 0 ? Number(tok.speed) : 9,
            alive: tok.kind === 'player' ? true : Number(tok.hp) > 0,
            hidden: Boolean(tok.hidden)
          });
          combat.order = sortOrder(combat.order);
          if (combat.phase === 'running' && combat.currentTokenId) {
            const idx = combat.order.findIndex((e) => e.tokenId === combat.currentTokenId);
            if (idx >= 0) combat.turn = idx;
          }
          await saveStateRow(env.DB, 'combat', combat);
        }
        return json({ ok: true, combat });
      }

      if (op === 'remove_combatant') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode remover combatentes.' }, 403);
        combat.order = (combat.order || []).filter((e) => e.tokenId !== body.tokenId);
        if (!combat.order.length) {
          const idle = defaultCombatState();
          await saveStateRow(env.DB, 'combat', idle);
          return json({ ok: true, combat: idle });
        }
        if (combat.phase === 'running') {
          if (combat.currentTokenId === body.tokenId) {
            combat.turn = combat.turn % combat.order.length;
            combat.currentTokenId = combat.order[combat.turn].tokenId;
            combat.order[combat.turn].moved = 0;
          } else {
            const idx = combat.order.findIndex((e) => e.tokenId === combat.currentTokenId);
            combat.turn = idx >= 0 ? idx : 0;
          }
        }
        await saveStateRow(env.DB, 'combat', combat);
        return json({ ok: true, combat });
      }

      if (op === 'end_turn') {
        if (combat.phase !== 'running' || !combat.order.length) {
          return json({ error: 'Nenhum combate ativo.' }, 400);
        }
        const cur = combat.order[combat.turn];
        if (!isMaster && cur && cur.owner !== auth.id) {
          return json({ error: 'Apenas o jogador do turno atual ou o Mestre pode encerrar o turno.' }, 403);
        }

        const total = combat.order.length;
        let nextIdx = combat.turn;
        let wrapped = false;
        for (let step = 1; step <= total; step++) {
          const cand = (combat.turn + step) % total;
          if (combat.turn + step >= total) wrapped = true;
          if (combat.order[cand].alive) {
            nextIdx = cand;
            break;
          }
        }
        if (wrapped) combat.round = (Number(combat.round) || 1) + 1;
        combat.turn = nextIdx;
        combat.currentTokenId = combat.order[nextIdx].tokenId;
        combat.order[nextIdx].moved = 0;
        await saveStateRow(env.DB, 'combat', combat);
        return json({ ok: true, combat });
      }

      if (op === 'prev_turn') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode voltar o turno.' }, 403);
        if (combat.phase !== 'running' || !combat.order.length) {
          return json({ error: 'Nenhum combate ativo.' }, 400);
        }
        const total = combat.order.length;
        let prevIdx = (combat.turn - 1 + total) % total;
        if (combat.turn - 1 < 0 && combat.round > 1) combat.round -= 1;
        combat.turn = prevIdx;
        combat.currentTokenId = combat.order[prevIdx].tokenId;
        combat.order[prevIdx].moved = 0;
        await saveStateRow(env.DB, 'combat', combat);
        return json({ ok: true, combat });
      }

      if (op === 'stop') {
        if (!isMaster) return json({ error: 'Apenas o Mestre pode encerrar o combate.' }, 403);
        const idle = defaultCombatState();
        await saveStateRow(env.DB, 'combat', idle);
        await appendDiceLog(env.DB, {
          id: uid('ev_'),
          who: 'Mesa',
          kind: 'event',
          expr: '',
          total: 0,
          label: '🏳️ Combate encerrado.',
          createdAt: Date.now()
        });
        return json({ ok: true, combat: idle });
      }

      return json({ error: 'Operação de combate inválida.' }, 400);
    }

    // ── POST /api/upload (Upload de Imagens para R2 ou Fallback D1) ───────────
    if (method === 'POST' && parts[0] === 'upload') {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file === 'string') {
        return json({ error: 'Nenhum arquivo recebido.' }, 400);
      }

      const mime = file.type || 'image/webp';
      if (!mime.startsWith('image/')) {
        return json({ error: 'Envie apenas arquivos de imagem.' }, 400);
      }

      const buf = await file.arrayBuffer();
      const maxBytes = env.MEDIA ? 4 * 1024 * 1024 : 1.3 * 1024 * 1024;
      if (buf.byteLength > maxBytes) {
        return json({ error: 'Imagem muito grande mesmo após compressão.' }, 413);
      }

      const ext = mime.includes('png') ? 'png' : mime.includes('jpeg') ? 'jpg' : 'webp';
      const assetId = `${uid('img_')}.${ext}`;

      if (env.MEDIA) {
        await env.MEDIA.put(assetId, buf, { httpMetadata: { contentType: mime } });
        return json({ ok: true, url: `/api/asset/${assetId}`, storage: 'r2' });
      }

      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      const b64 = btoa(bin);
      await env.DB.prepare('INSERT INTO media_assets (id, mime, data_b64, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(assetId, mime, b64, buf.byteLength, Date.now())
        .run();

      return json({ ok: true, url: `/api/asset/${assetId}`, storage: 'd1' });
    }

    // ── GET & POST /api/backup (Exportar / Restaurar JSON) ────────────────────
    if (parts[0] === 'backup') {
      if (method === 'GET') {
        if (isMaster) {
          const [players, mapRow, combatRow, libRow] = await Promise.all([
            getAllPlayers(env.DB),
            getStateRow(env.DB, 'map', defaultMapState()),
            getStateRow(env.DB, 'combat', defaultCombatState()),
            getStateRow(env.DB, 'library', defaultLibraryState())
          ]);
          return json({
            type: 'mesa-grimorio-campaign-backup',
            exportedAt: new Date().toISOString(),
            players,
            map: mapRow.value,
            combat: combatRow.value,
            library: libRow.value
          });
        } else {
          const players = await getAllPlayers(env.DB);
          const mine = players.find((p) => p.id === auth.id);
          return json({
            type: 'mesa-grimorio-sheet-backup',
            exportedAt: new Date().toISOString(),
            sheet: mine ? sanitizeSheetForPlayer(mine.sheet) : defaultSheet(auth.name)
          });
        }
      }

      if (method === 'POST') {
        const body = await request.json();
        if (isMaster && body.type === 'mesa-grimorio-campaign-backup') {
          if (Array.isArray(body.players)) {
            await env.DB.prepare('DELETE FROM players').run();
            for (const p of body.players) {
              if (!p.id || !p.name || !p.pin) continue;
              await env.DB.prepare('INSERT INTO players (id, name, pin, sheet_json, updated_at) VALUES (?, ?, ?, ?, ?)')
                .bind(p.id, p.name, p.pin, JSON.stringify(p.sheet || defaultSheet(p.name)), Date.now())
                .run();
            }
          }
          if (body.map) await saveStateRow(env.DB, 'map', { ...defaultMapState(), ...body.map });
          if (body.combat) await saveStateRow(env.DB, 'combat', { ...defaultCombatState(), ...body.combat });
          if (body.library) await saveStateRow(env.DB, 'library', { ...defaultLibraryState(), ...body.library });
          return json({ ok: true });
        }

        if (!isMaster && body.sheet && typeof body.sheet === 'object') {
          const existing = await env.DB.prepare('SELECT name, sheet_json FROM players WHERE id = ?').bind(auth.id).first();
          if (!existing) return json({ error: 'Jogador não encontrado.' }, 404);
          const prev = safeJsonParse(existing.sheet_json, defaultSheet(existing.name));
          const merged = {
            ...defaultSheet(existing.name),
            ...body.sheet,
            mnotes: prev.mnotes || '',
            lock: Boolean(prev.lock)
          };
          await env.DB.prepare('UPDATE players SET sheet_json = ?, updated_at = ? WHERE id = ?')
            .bind(JSON.stringify(merged), Date.now(), auth.id)
            .run();
          return json({ ok: true });
        }

        return json({ error: 'Formato de arquivo de backup inválido.' }, 400);
      }
    }

    return json({ error: 'Rota não encontrada.' }, 404);
  } catch (err) {
    return json({
      error: 'Erro no servidor: ' + (err && err.message ? err.message : String(err))
    }, 500);
  }
}
