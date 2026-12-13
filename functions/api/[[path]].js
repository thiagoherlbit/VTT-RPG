// ============================================================================
// Mesa & Grimório — Backend API (Cloudflare Pages Functions + D1 + R2 opcional)
// Caminho: functions/api/[[path]].js
// ============================================================================

const DICE_LOG_LIMIT = 100;
const FOG_STROKES_LIMIT = 400;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB por imagem comprimida
const MAX_AUTH_ATTEMPTS = 12;
const AUTH_BLOCK_MS = 5 * 60 * 1000; // 5 minutos

const defaultMapState = () => ({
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
  npcHpMode: 'bar', // 'hidden' | 'bar' | 'exact'
  fog: { on: false, ops: [] },
  tokens: []
});

const defaultLibrary = () => ({
  maps: [],
  npcs: [],
  encounters: []
});

const defaultCombat = () => ({
  phase: 'idle',
  round: 0,
  turn: 0,
  order: []
});

// ── Helpers de CORS, Resposta e Binário ─────────────────────────────────────

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const selfOrigin = new URL(request.url).origin;
  const allowOrigin = origin && origin === selfOrigin ? origin : selfOrigin;
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-key',
    'Vary': 'Origin'
  };
}

function makeJson(request) {
  const headers = corsHeaders(request);
  return (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers });
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function safeParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

// ── Regras de Ficha e Atributos ─────────────────────────────────────────────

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

function extractSheetVitals(sheet, fallbackName = '') {
  const s = sheet && typeof sheet === 'object' ? sheet : {};
  let hp = 0;
  let mhp = 0;
  let tempHp = 0;

  if (s.hp && typeof s.hp === 'object') {
    hp = Number(s.hp.c) || 0;
    mhp = Number(s.hp.m) || 0;
    tempHp = Number(s.hp.x) || 0;
  } else {
    hp = Number(s.hp ?? 20) || 0;
    mhp = Number(s.mhp ?? hp) || 0;
    tempHp = Number(s.tempHp) || 0;
  }

  let st = 0;
  let mst = 0;
  if (s.st && typeof s.st === 'object') {
    st = Number(s.st.c) || 0;
    mst = Number(s.st.m) || 0;
  } else {
    st = Number(s.st ?? 0) || 0;
    mst = Number(s.mst ?? st) || 0;
  }

  const speedVal = parseFloat(String(s.speed ?? '').replace(',', '.'));
  const speed = speedVal > 0 ? speedVal : 9;
  const ac = Number.isFinite(Number(s.ac)) && s.ac !== '' && s.ac !== undefined ? Number(s.ac) : 10;

  let initBonus = 0;
  if (s.initBonus !== '' && s.initBonus !== null && s.initBonus !== undefined && Number.isFinite(Number(s.initBonus))) {
    initBonus = Number(s.initBonus);
  } else if (Array.isArray(s.attrs)) {
    const dex = s.attrs.find(a => Array.isArray(a) && /destreza|agilidade|dex|agi/i.test(String(a[0] || '')));
    if (dex) initBonus = attrMod(dex[1]);
  }

  return {
    charName: String(s.name || fallbackName || ''),
    avatar: String(s.avatar || ''),
    hp,
    mhp,
    tempHp,
    st,
    mst,
    ac,
    speed,
    initBonus
  };
}

function hpStatusText(hp, mhp) {
  if (hp <= 0) return 'Caído';
  if (mhp <= 0) return 'Ileso';
  const ratio = hp / mhp;
  if (ratio >= 0.75) return 'Ileso';
  if (ratio >= 0.35) return 'Ferido';
  return 'Crítico';
}

// ── Sistema de Dados (Simples e Compostos: ex. 2d6+1d4+3) ───────────────────

function randomInt(sides) {
  const buffer = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / sides) * sides;
  let value;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return (value % sides) + 1;
}

function parseDiceExpression(text) {
  const clean = String(text || '').toLowerCase().replace(/\s+/g, '');
  if (!clean || clean.length > 60) return null;

  const tokenRegex = /([+-]?)(\d{0,2}d\d{1,3}|\d{1,4})/g;
  const diceTerms = [];
  let flatMod = 0;
  let totalDice = 0;
  let consumed = '';
  let match;

  while ((match = tokenRegex.exec(clean)) !== null) {
    if (match.index !== consumed.length) return null;
    consumed += match[0];
    const sign = match[1] === '-' ? -1 : 1;
    const part = match[2];

    if (part.includes('d')) {
      const [cStr, sStr] = part.split('d');
      const count = cStr === '' ? 1 : Number(cStr);
      const sides = Number(sStr);
      if (count < 1 || count > 20 || sides < 2 || sides > 1000) return null;
      totalDice += count;
      if (totalDice > 30) return null;
      diceTerms.push({ sign, count, sides });
    } else {
      flatMod += sign * Number(part);
    }
  }

  if (consumed !== clean || diceTerms.length === 0 || diceTerms.length > 8) return null;

  const exprParts = diceTerms.map((t, idx) => {
    const prefix = t.sign < 0 ? '-' : (idx > 0 ? '+' : '');
    return `${prefix}${t.count}d${t.sides}`;
  });
  if (flatMod !== 0) exprParts.push((flatMod > 0 ? '+' : '') + flatMod);

  const isSingleD20 = diceTerms.length === 1 && diceTerms[0].sign === 1 && diceTerms[0].count === 1 && diceTerms[0].sides === 20;

  return {
    diceTerms,
    flatMod,
    expr: exprParts.join(''),
    primarySides: diceTerms[0].sides,
    isSingleD20
  };
}

function rollExpression(parsed, mode) {
  if (mode && parsed.isSingleD20) {
    const first = randomInt(20);
    const second = randomInt(20);
    const kept = mode === 'adv' ? Math.max(first, second) : Math.min(first, second);
    return {
      rolls: [first, second],
      kept: [kept],
      total: kept + parsed.flatMod
    };
  }

  const rolls = [];
  let sum = 0;
  for (const term of parsed.diceTerms) {
    for (let i = 0; i < term.count; i++) {
      const r = randomInt(term.sides);
      rolls.push(term.sign < 0 ? -r : r);
      sum += term.sign * r;
    }
  }
  return {
    rolls,
    kept: rolls,
    total: sum + parsed.flatMod
  };
}

// ── Camada de Acesso ao D1 ──────────────────────────────────────────────────

async function getStateRow(db, key, fallback) {
  const row = await db.prepare('SELECT data, version, updated_at FROM app_state WHERE key = ?').bind(key).first();
  if (!row) {
    return { data: fallback, version: 1, updatedAt: 0 };
  }
  return {
    data: safeParse(row.data, fallback),
    version: Number(row.version) || 1,
    updatedAt: Number(row.updated_at) || 0
  };
}

async function saveState(db, key, data) {
  const now = Date.now();
  const payload = JSON.stringify(data);
  await db.prepare(`
    INSERT INTO app_state (key, data, version, updated_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      data = excluded.data,
      version = app_state.version + 1,
      updated_at = excluded.updated_at
  `).bind(key, payload, now).run();
}

async function bumpMeta(db, key) {
  const now = Date.now();
  await db.prepare(`
    INSERT INTO app_state (key, data, version, updated_at)
    VALUES (?, '{}', 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      version = app_state.version + 1,
      updated_at = excluded.updated_at
  `).bind(key, now).run();
}

async function getAllVersions(db) {
  const res = await db.prepare('SELECT key, version FROM app_state').all();
  const v = { map_state: 1, combat: 1, vtt_library: 1, last_ping: 1, dice_meta: 1, roster_meta: 1 };
  for (const row of (res.results || [])) {
    v[row.key] = Number(row.version) || 1;
  }
  return v;
}

async function getAllPlayers(db) {
  const res = await db.prepare('SELECT id, name, pin, sheet_json, updated_at FROM players ORDER BY rowid ASC').all();
  return (res.results || []).map(row => ({
    id: row.id,
    name: row.name,
    pin: row.pin,
    sheet: safeParse(row.sheet_json, {}),
    updatedAt: Number(row.updated_at) || 0
  }));
}

async function getDiceLog(db, isMaster, limit = 40) {
  const sql = isMaster
    ? 'SELECT * FROM dice_log ORDER BY at DESC LIMIT ?'
    : 'SELECT * FROM dice_log WHERE hidden = 0 ORDER BY at DESC LIMIT ?';
  const res = await db.prepare(sql).bind(limit).all();
  return (res.results || []).reverse().map(row => ({
    id: row.id,
    at: Number(row.at),
    whoId: row.who_id,
    who: row.who,
    label: row.label,
    expr: row.expr,
    mode: row.mode,
    sides: Number(row.sides),
    rolls: safeParse(row.rolls_json, []),
    kept: safeParse(row.kept_json, []),
    modifier: Number(row.modifier),
    total: Number(row.total),
    hidden: Boolean(row.hidden),
    kind: row.kind
  }));
}

async function insertLogEntry(db, entry) {
  await db.prepare(`
    INSERT INTO dice_log (id, at, who_id, who, label, expr, mode, sides, rolls_json, kept_json, modifier, total, hidden, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    entry.id,
    entry.at,
    entry.whoId,
    entry.who,
    entry.label || '',
    entry.expr || '',
    entry.mode || '',
    entry.sides || 0,
    JSON.stringify(entry.rolls || []),
    JSON.stringify(entry.kept || []),
    entry.modifier || 0,
    entry.total || 0,
    entry.hidden ? 1 : 0,
    entry.kind || 'roll'
  ).run();

  // Mantém apenas os últimos DICE_LOG_LIMIT registros
  await db.prepare(`
    DELETE FROM dice_log
    WHERE id NOT IN (SELECT id FROM dice_log ORDER BY at DESC LIMIT ?)
  `).bind(DICE_LOG_LIMIT).run();

  await bumpMeta(db, 'dice_meta');
}

// ── Projeção Segura do Mapa e Combate (Filtra segredos para jogadores) ──────

function buildRoster(players) {
  return players.map(p => {
    const vitals = extractSheetVitals(p.sheet, p.name);
    return {
      id: p.id,
      playerName: p.name,
      charName: vitals.charName || p.name,
      avatar: vitals.avatar,
      hp: vitals.hp,
      mhp: vitals.mhp,
      tempHp: vitals.tempHp,
      st: vitals.st,
      mst: vitals.mst,
      ac: vitals.ac,
      speed: vitals.speed,
      initBonus: vitals.initBonus
    };
  });
}

function sanitizeMapForClient(mapRaw, roster, isMaster) {
  const map = { ...defaultMapState(), ...(mapRaw || {}) };
  map.fog = map.fog && typeof map.fog === 'object'
    ? { on: Boolean(map.fog.on), ops: Array.isArray(map.fog.ops) ? map.fog.ops : [] }
    : { on: false, ops: [] };

  const enrichedTokens = (map.tokens || []).map(tok => {
    if (tok.kind === 'player') {
      const pInfo = roster.find(r => r.id === tok.owner);
      if (!pInfo) return tok;
      return {
        ...tok,
        name: tok.customName || pInfo.charName,
        avatar: tok.customAvatar || pInfo.avatar || '',
        hp: pInfo.hp,
        mhp: pInfo.mhp,
        tempHp: pInfo.tempHp,
        ac: pInfo.ac,
        speed: pInfo.speed,
        conditions: Array.isArray(tok.conditions) ? tok.conditions : []
      };
    }

    // NPC / Inimigo
    const hp = Number(tok.hp ?? 0);
    const mhp = Number(tok.mhp ?? hp);
    const base = {
      id: tok.id,
      kind: 'npc',
      npcId: tok.npcId || '',
      owner: 'master',
      baseName: tok.baseName || tok.name,
      name: tok.name,
      avatar: tok.avatar || '',
      color: tok.color || '#9e1b1b',
      size: clamp(Number(tok.size) || 1, 1, 4),
      x: Number(tok.x ?? 50),
      y: Number(tok.y ?? 50),
      hidden: Boolean(tok.hidden),
      conditions: Array.isArray(tok.conditions) ? tok.conditions : [],
      alive: hp > 0
    };

    if (isMaster) {
      return {
        ...base,
        hp,
        mhp,
        ac: Number(tok.ac ?? 12),
        speed: Number(tok.speed ?? 9),
        initBonus: Number(tok.initBonus ?? 0),
        note: tok.note || ''
      };
    }

    // Visão do jogador: respeita npcHpMode
    if (map.npcHpMode === 'exact') {
      return { ...base, hp, mhp };
    }
    if (map.npcHpMode === 'bar') {
      const pct = mhp > 0 ? clamp(Math.round((hp / mhp) * 100), 0, 100) : (hp > 0 ? 100 : 0);
      return { ...base, hpPct: pct, hpStatus: hpStatusText(hp, mhp) };
    }
    // 'hidden'
    return base;
  });

  // Remove tokens ocultos antes de enviar para jogadores
  map.tokens = isMaster ? enrichedTokens : enrichedTokens.filter(t => !t.hidden);
  return map;
}

function sanitizeCombatForClient(combatRaw, mapRaw, roster, isMaster) {
  const combat = { ...defaultCombat(), ...(combatRaw || {}) };
  const tokens = (mapRaw && mapRaw.tokens) || [];

  const fullOrder = (combat.order || []).map((entry, idx) => {
    const tok = tokens.find(t => t.id === entry.tokenId);
    const pInfo = entry.kind === 'player' ? roster.find(r => r.id === entry.owner) : null;
    const isHidden = Boolean(tok && tok.hidden);
    const alive = Boolean(tok) && (tok.kind !== 'npc' || Number(tok.hp) > 0);

    return {
      idx,
      tokenId: entry.tokenId,
      name: tok ? (tok.customName || (pInfo ? pInfo.charName : tok.name)) : entry.name,
      avatar: tok ? (tok.customAvatar || (pInfo ? pInfo.avatar : tok.avatar) || '') : '',
      kind: entry.kind,
      owner: entry.owner,
      init: entry.init,
      mod: Number(entry.mod) || 0,
      moved: Number(entry.moved) || 0,
      limit: Number(entry.limit) || 9,
      present: Boolean(tok),
      alive,
      hidden: isHidden
    };
  });

  const currentRaw = combat.phase === 'running' ? combat.order[combat.turn] : null;
  const visibleOrder = isMaster ? fullOrder : fullOrder.filter(e => !e.hidden);

  // Calcula o índice visível do turno atual para o frontend destacar corretamente
  const currentTokenId = currentRaw ? currentRaw.tokenId : '';
  const visibleTurnIdx = visibleOrder.findIndex(e => e.tokenId === currentTokenId);

  return {
    phase: combat.phase,
    round: combat.round,
    turn: isMaster ? combat.turn : visibleTurnIdx,
    currentTokenId: (isMaster || (currentRaw && !fullOrder[combat.turn]?.hidden)) ? currentTokenId : '',
    order: visibleOrder
  };
}

// ── Proteção Contra Força Bruta no Login ────────────────────────────────────

async function checkAuthLimit(db, ip) {
  if (!ip) return { blocked: false };
  const row = await db.prepare('SELECT attempts, blocked_until FROM auth_attempts WHERE ip = ?').bind(ip).first();
  if (!row) return { blocked: false };
  const now = Date.now();
  if (Number(row.blocked_until) > now) {
    const secs = Math.ceil((Number(row.blocked_until) - now) / 1000);
    return { blocked: true, secs };
  }
  return { blocked: false };
}

async function recordAuthFailure(db, ip) {
  if (!ip) return;
  const now = Date.now();
  const row = await db.prepare('SELECT attempts, updated_at FROM auth_attempts WHERE ip = ?').bind(ip).first();
  let attempts = 1;
  if (row && now - Number(row.updated_at) < 10 * 60 * 1000) {
    attempts = Number(row.attempts) + 1;
  }
  const blockedUntil = attempts >= MAX_AUTH_ATTEMPTS ? now + AUTH_BLOCK_MS : 0;
  await db.prepare(`
    INSERT INTO auth_attempts (ip, attempts, blocked_until, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(ip) DO UPDATE SET
      attempts = excluded.attempts,
      blocked_until = excluded.blocked_until,
      updated_at = excluded.updated_at
  `).bind(ip, attempts, blockedUntil, now).run();
}

async function clearAuthFailure(db, ip) {
  if (!ip) return;
  await db.prepare('DELETE FROM auth_attempts WHERE ip = ?').bind(ip).run();
}

// ── Handler Principal ───────────────────────────────────────────────────────

export async function onRequest({ request, env, params }) {
  const json = makeJson(request);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  if (!env.DB || !env.MASTER_KEY) {
    return json({ error: 'Configuração ausente no Cloudflare: banco D1 "DB" ou variável "MASTER_KEY".' }, 500);
  }

  const db = env.DB;
  const url = new URL(request.url);
  const path = [].concat(params.path || []).filter(Boolean);
  const action = path[0] || 'me';
  const sub = path[1] || '';
  const method = request.method;

  // ── 1. Rota Pública de Mídia (/api/asset/:id) — servida com cache forte ───
  if (action === 'asset' && sub && method === 'GET') {
    try {
      const assetId = sub.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!assetId) return new Response('Not found', { status: 404 });

      // Tenta R2 primeiro, se vinculado
      if (env.MEDIA) {
        const obj = await env.MEDIA.get(assetId);
        if (obj) {
          return new Response(obj.body, {
            status: 200,
            headers: {
              'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg',
              'Cache-Control': 'public, max-age=31536000, immutable',
              'ETag': obj.httpEtag || `"${assetId}"`
            }
          });
        }
      }

      // Fallback automático para tabela media_assets do D1
      const row = await db.prepare('SELECT content_type, data_b64 FROM media_assets WHERE id = ?').bind(assetId).first();
      if (!row) return new Response('Not found', { status: 404 });

      const bytes = base64ToBytes(row.data_b64);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': row.content_type || 'image/jpeg',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'ETag': `"${assetId}"`
        }
      });
    } catch {
      return new Response('Erro ao carregar imagem', { status: 500 });
    }
  }

  // ── 2. Autenticação & Rate Limit ──────────────────────────────────────────
  const clientIp = request.headers.get('CF-Connecting-IP') || '';
  const key = (request.headers.get('x-key') || '').trim();

  if (!key) {
    return json({ error: 'Código de acesso não informado.' }, 401);
  }

  const limitCheck = await checkAuthLimit(db, clientIp);
  if (limitCheck.blocked) {
    return json({ error: `Muitas tentativas incorretas. Aguarde ${limitCheck.secs}s.` }, 429);
  }

  const isMaster = key === env.MASTER_KEY;
  let currentPlayer = null;
  let players = [];

  try {
    players = await getAllPlayers(db);
  } catch (err) {
    return json({ error: 'Falha ao acessar o banco D1. Verifique se o schema.sql foi aplicado.' }, 503);
  }

  if (!isMaster) {
    currentPlayer = players.find(p => p.pin === key) || null;
  }

  if (!isMaster && !currentPlayer) {
    await recordAuthFailure(db, clientIp);
    return json({ error: 'Código de acesso inválido.' }, 401);
  }

  if (action === 'me') {
    await clearAuthFailure(db, clientIp);
  }

  const actor = {
    id: isMaster ? 'master' : currentPlayer.id,
    name: isMaster ? 'Mestre' : currentPlayer.name
  };

  // Helper de rolagem + persistência atômica no D1
  const recordRoll = async ({ parsed, mode, label, hidden, kind, who }) => {
    const result = rollExpression(parsed, mode);
    const entry = {
      id: crypto.randomUUID(),
      at: Date.now(),
      whoId: (who || actor).id,
      who: (who || actor).name,
      label: String(label || '').slice(0, 80),
      expr: parsed.expr,
      mode: mode || '',
      sides: parsed.primarySides,
      rolls: result.rolls,
      kept: result.kept,
      modifier: parsed.flatMod,
      total: result.total,
      hidden: Boolean(hidden),
      kind: kind || 'roll'
    };
    await insertLogEntry(db, entry);
    return entry;
  };

  const recordEvent = async (text, hidden = false) => {
    await insertLogEntry(db, {
      id: crypto.randomUUID(),
      at: Date.now(),
      whoId: actor.id,
      who: 'Mesa',
      label: String(text || '').slice(0, 120),
      expr: '',
      mode: '',
      sides: 0,
      rolls: [],
      kept: [],
      modifier: 0,
      total: 0,
      hidden,
      kind: 'event'
    });
  };

  try {
    // ── 3. Identidade (/api/me) ─────────────────────────────────────────────
    if (action === 'me' && method === 'GET') {
      return json({
        role: isMaster ? 'master' : 'player',
        id: actor.id,
        name: actor.name,
        storage: env.MEDIA ? 'r2' : 'd1'
      });
    }

    // ── 4. Upload de Imagem (/api/upload) ───────────────────────────────────
    if (action === 'upload' && method === 'POST') {
      const body = await request.json();
      const dataUrl = String(body.dataUrl || '');
      const m = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) {
        return json({ error: 'Formato de imagem inválido. Use JPG, PNG, WebP ou GIF.' }, 400);
      }

      const contentType = m[1] === 'image/jpg' ? 'image/jpeg' : m[1];
      const b64 = m[2];
      const approxBytes = Math.floor((b64.length * 3) / 4);
      if (approxBytes > MAX_UPLOAD_BYTES) {
        return json({ error: 'Imagem excede o limite de 2 MB após compressão.' }, 413);
      }

      const id = 'img_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

      if (env.MEDIA) {
        const bytes = base64ToBytes(b64);
        await env.MEDIA.put(id, bytes, { httpMetadata: { contentType } });
      } else {
        await db.prepare(`
          INSERT INTO media_assets (id, content_type, data_b64, size_bytes, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).bind(id, contentType, b64, approxBytes, Date.now()).run();
      }

      return json({ ok: true, id, url: `/api/asset/${id}` });
    }

    // ── 5. Sincronização Unificada por Versão (/api/sync) ───────────────────
    if (action === 'sync' && method === 'GET') {
      const mv = Number(url.searchParams.get('mv') || 0);
      const cv = Number(url.searchParams.get('cv') || 0);
      const dv = Number(url.searchParams.get('dv') || 0);
      const pv = Number(url.searchParams.get('pv') || 0);
      const rv = Number(url.searchParams.get('rv') || 0);
      const lv = Number(url.searchParams.get('lv') || 0);

      const versions = await getAllVersions(db);
      const needMap = mv !== versions.map_state || rv !== versions.roster_meta;
      const needCombat = cv !== versions.combat || mv !== versions.map_state;
      const needDice = dv !== versions.dice_meta;
      const needPing = pv !== versions.last_ping;
      const needRoster = rv !== versions.roster_meta;
      const needLib = isMaster && lv !== versions.vtt_library;

      if (!needMap && !needCombat && !needDice && !needPing && !needRoster && !needLib) {
        return json({
          changed: false,
          versions,
          me: { role: isMaster ? 'master' : 'player', id: actor.id, name: actor.name }
        });
      }

      const roster = (needMap || needCombat || needRoster) ? buildRoster(players) : undefined;
      let mapRaw = null;
      if (needMap || needCombat) {
        mapRaw = (await getStateRow(db, 'map_state', defaultMapState())).data;
      }

      const payload = {
        changed: true,
        versions,
        me: { role: isMaster ? 'master' : 'player', id: actor.id, name: actor.name }
      };

      if (needMap) payload.map = sanitizeMapForClient(mapRaw, roster, isMaster);
      if (needRoster) payload.roster = roster;
      if (needCombat) {
        const combatRaw = (await getStateRow(db, 'combat', defaultCombat())).data;
        payload.combat = sanitizeCombatForClient(combatRaw, mapRaw, roster, isMaster);
      }
      if (needDice) payload.dice = await getDiceLog(db, isMaster, 45);
      if (needPing) {
        const pingRaw = (await getStateRow(db, 'last_ping', {})).data;
        payload.ping = pingRaw && pingRaw.id ? pingRaw : null;
      }
      if (needLib) {
        const libRaw = (await getStateRow(db, 'vtt_library', defaultLibrary())).data;
        payload.library = { ...defaultLibrary(), ...libRaw };
      }

      return json(payload);
    }

    // ── 6. Fichas (/api/sheets e /api/sheet/:id) ────────────────────────────
    if (action === 'sheets' && method === 'GET') {
      const targetPlayers = isMaster ? players : [currentPlayer];
      const enriched = targetPlayers.map(p => {
        const sheet = p.sheet && typeof p.sheet === 'object' ? { ...p.sheet } : {};
        if (!isMaster) delete sheet.mnotes;
        return {
          id: p.id,
          name: p.name,
          pin: isMaster ? p.pin : undefined,
          sheet
        };
      });
      return json({ players: enriched });
    }

    if (action === 'sheet' && sub && method === 'PUT') {
      if (!isMaster && currentPlayer.id !== sub) {
        return json({ error: 'Sem permissão para editar esta ficha.' }, 403);
      }
      const target = players.find(p => p.id === sub);
      if (!target) return json({ error: 'Jogador não encontrado.' }, 404);

      const body = await request.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return json({ error: 'Ficha inválida.' }, 400);
      }

      const existing = target.sheet || {};
      if (!isMaster && existing.lock) {
        body.attrs = existing.attrs || body.attrs;
        body.level = existing.level ?? body.level;
        body.lock = true;
      }
      if (!isMaster && existing.mnotes !== undefined) {
        body.mnotes = existing.mnotes;
      }

      await db.prepare('UPDATE players SET sheet_json = ?, updated_at = ? WHERE id = ?')
        .bind(JSON.stringify(body), Date.now(), sub).run();
      await bumpMeta(db, 'roster_meta');
      return json({ ok: true });
    }

    // ── 7. Gerenciamento de Jogadores (/api/players) ────────────────────────
    if (action === 'players') {
      if (!isMaster) return json({ error: 'Apenas o mestre gerencia jogadores.' }, 403);

      if (method === 'POST') {
        const body = await request.json();
        const name = String(body.name || '').trim().slice(0, 40);
        const pin = String(body.pin || '').trim().slice(0, 40);
        if (!name || !pin) return json({ error: 'Nome e código são obrigatórios.' }, 400);
        if (pin === env.MASTER_KEY || players.some(p => p.pin === pin)) {
          return json({ error: 'Este código já está em uso.' }, 400);
        }
        const id = 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        await db.prepare('INSERT INTO players (id, name, pin, sheet_json, updated_at) VALUES (?, ?, ?, ?, ?)')
          .bind(id, name, pin, '{}', Date.now()).run();
        await bumpMeta(db, 'roster_meta');
        return json({ ok: true, id });
      }

      if (method === 'DELETE' && sub) {
        await db.prepare('DELETE FROM players WHERE id = ?').bind(sub).run();
        const mapState = (await getStateRow(db, 'map_state', defaultMapState())).data;
        mapState.tokens = (mapState.tokens || []).filter(t => t.owner !== sub);
        await saveState(db, 'map_state', mapState);
        await bumpMeta(db, 'roster_meta');
        return json({ ok: true });
      }
    }

    // ── 8. Compatibilidade direta (/api/vtt/state e /api/play/state) ────────
    if (action === 'vtt' && sub === 'state' && method === 'GET') {
      const roster = buildRoster(players);
      const mapRaw = (await getStateRow(db, 'map_state', defaultMapState())).data;
      const libRaw = isMaster ? (await getStateRow(db, 'vtt_library', defaultLibrary())).data : undefined;
      return json({
        isMaster,
        me: { id: actor.id, name: actor.name },
        map: sanitizeMapForClient(mapRaw, roster, isMaster),
        roster,
        library: isMaster ? { ...defaultLibrary(), ...libRaw } : undefined
      });
    }

    if (action === 'play' && sub === 'state' && method === 'GET') {
      const roster = buildRoster(players);
      const [dice, combatRaw, mapRaw] = await Promise.all([
        getDiceLog(db, isMaster, 45),
        getStateRow(db, 'combat', defaultCombat()),
        getStateRow(db, 'map_state', defaultMapState())
      ]);
      return json({
        me: { role: isMaster ? 'master' : 'player', id: actor.id, name: actor.name },
        dice,
        combat: sanitizeCombatForClient(combatRaw.data, mapRaw.data, roster, isMaster)
      });
    }

    // ── 9. Biblioteca de Mapas, NPCs & Encontros (/api/vtt/library) ─────────
    if (action === 'vtt' && sub === 'library' && method === 'POST') {
      if (!isMaster) return json({ error: 'Apenas o mestre edita a biblioteca.' }, 403);
      const body = await request.json();
      const current = { ...defaultLibrary(), ...(await getStateRow(db, 'vtt_library', defaultLibrary())).data };
      if (Array.isArray(body.maps)) current.maps = body.maps;
      if (Array.isArray(body.npcs)) current.npcs = body.npcs;
      if (Array.isArray(body.encounters)) current.encounters = body.encounters;
      await saveState(db, 'vtt_library', current);
      return json({ ok: true, library: current });
    }

    // ── 10. Controle da Mesa (/api/vtt/table) ───────────────────────────────
    if (action === 'vtt' && sub === 'table' && method === 'POST') {
      if (!isMaster) return json({ error: 'Apenas o mestre controla a mesa.' }, 403);
      const body = await request.json();
      const map = { ...defaultMapState(), ...(await getStateRow(db, 'map_state', defaultMapState())).data };
      map.tokens = Array.isArray(map.tokens) ? map.tokens : [];

      if (body.op === 'activate_map') {
        const m = body.map || {};
        map.mapId = String(m.id || '');
        map.name = String(m.name || 'Cena Ativa');
        map.bg = String(m.bg || '');
        map.grid = clamp(Number(m.grid ?? 24) || 0, 0, 120);
        map.gridColor = String(m.gridColor || '#ffffff');
        map.gridOpacity = clamp(Number(m.gridOpacity ?? 0.16), 0, 1);
        map.gridOffsetX = Number(m.gridOffsetX || 0);
        map.gridOffsetY = Number(m.gridOffsetY || 0);
        map.cellMeters = clamp(Number(m.cellMeters || 1.5), 0.5, 50);
        map.fog = {
          on: Boolean(m.fogOn),
          ops: body.keepFog ? (map.fog?.ops || []) : []
        };
        if (!body.keepTokens) {
          map.tokens = map.tokens.filter(t => t.kind === 'player');
        }
      }

      if (body.op === 'update_map_settings') {
        if (body.grid !== undefined) map.grid = clamp(Number(body.grid) || 0, 0, 120);
        if (body.gridColor !== undefined) map.gridColor = String(body.gridColor).slice(0, 20);
        if (body.gridOpacity !== undefined) map.gridOpacity = clamp(Number(body.gridOpacity), 0, 1);
        if (body.gridOffsetX !== undefined) map.gridOffsetX = clamp(Number(body.gridOffsetX) || 0, -200, 200);
        if (body.gridOffsetY !== undefined) map.gridOffsetY = clamp(Number(body.gridOffsetY) || 0, -200, 200);
        if (body.cellMeters !== undefined) map.cellMeters = clamp(Number(body.cellMeters) || 1.5, 0.5, 50);
        if (body.freeMove !== undefined) map.freeMove = Boolean(body.freeMove);
        if (['hidden', 'bar', 'exact'].includes(body.npcHpMode)) map.npcHpMode = body.npcHpMode;
      }

      if (body.op === 'put_player') {
        const pId = String(body.playerId || '');
        const pObj = players.find(p => p.id === pId);
        if (pObj && !map.tokens.some(t => t.kind === 'player' && t.owner === pId)) {
          const vitals = extractSheetVitals(pObj.sheet, pObj.name);
          const idx = map.tokens.filter(t => t.kind === 'player').length;
          map.tokens.push({
            id: 'tok_p_' + pId,
            kind: 'player',
            owner: pId,
            name: vitals.charName || pObj.name,
            avatar: vitals.avatar,
            customAvatar: '',
            color: body.color || '#2e6f95',
            size: 1,
            conditions: [],
            hidden: false,
            x: Math.min(88, 16 + idx * 7),
            y: 50
          });
        }
      }

      if (body.op === 'remove_player') {
        const pId = String(body.playerId || '');
        map.tokens = map.tokens.filter(t => !(t.kind === 'player' && t.owner === pId));
      }

      const spawnNpcHelper = (npc, posX, posY, hiddenOverride) => {
        const baseName = String(npc.name || 'Inimigo').trim().slice(0, 40);
        const sameCount = map.tokens.filter(t => (npc.id && t.npcId === npc.id) || t.baseName === baseName).length;
        const displayName = sameCount > 0 ? `${baseName} #${sameCount + 1}` : baseName;
        const hp = Number(npc.hp ?? 15);
        const mhp = Number(npc.mhp ?? hp);
        map.tokens.push({
          id: 'tok_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          kind: 'npc',
          npcId: npc.id || '',
          owner: 'master',
          baseName,
          name: displayName,
          avatar: npc.avatar || '',
          color: npc.color || '#9e1b1b',
          size: clamp(Number(npc.size) || 1, 1, 4),
          hp,
          mhp,
          ac: Number(npc.ac ?? 12),
          speed: Number(npc.speed ?? 9),
          initBonus: Number(npc.initBonus ?? 0),
          conditions: [],
          hidden: hiddenOverride !== undefined ? Boolean(hiddenOverride) : Boolean(npc.hidden),
          note: String(npc.note || '').slice(0, 120),
          x: posX !== undefined ? clamp(Number(posX), 2, 98) : 50 + ((sameCount % 5) - 2) * 5,
          y: posY !== undefined ? clamp(Number(posY), 2, 98) : 45 + Math.floor(sameCount / 5) * 6
        });
      };

      if (body.op === 'spawn_npc') {
        spawnNpcHelper(body.npc || {}, body.x, body.y, body.hidden);
      }

      if (body.op === 'load_encounter') {
        const items = Array.isArray(body.npcs) ? body.npcs : [];
        items.forEach(item => {
          const qty = clamp(Number(item.qty) || 1, 1, 12);
          for (let q = 0; q < qty; q++) {
            spawnNpcHelper(item.npc || item, undefined, undefined, body.hidden);
          }
        });
      }

      if (body.op === 'duplicate_token') {
        const src = map.tokens.find(t => t.id === body.id && t.kind === 'npc');
        if (src) {
          spawnNpcHelper(
            {
              id: src.npcId,
              name: src.baseName || src.name.replace(/\s+#\d+$/, ''),
              avatar: src.avatar,
              color: src.color,
              size: src.size,
              hp: src.mhp,
              mhp: src.mhp,
              ac: src.ac,
              speed: src.speed,
              initBonus: src.initBonus,
              note: src.note
            },
            Math.min(96, Number(src.x) + 3),
            Math.min(96, Number(src.y) + 3),
            src.hidden
          );
        }
      }

      if (body.op === 'update_token') {
        const tok = map.tokens.find(t => t.id === body.id);
        if (tok) {
          if (body.name !== undefined) {
            tok.name = String(body.name).trim().slice(0, 40) || tok.name;
            if (tok.kind === 'player') tok.customName = tok.name;
          }
          if (body.avatar !== undefined) {
            tok.avatar = String(body.avatar);
            if (tok.kind === 'player') tok.customAvatar = tok.avatar;
          }
          if (body.color !== undefined) tok.color = String(body.color).slice(0, 20);
          if (body.size !== undefined) tok.size = clamp(Number(body.size) || 1, 1, 4);
          if (body.hidden !== undefined) tok.hidden = Boolean(body.hidden);
          if (Array.isArray(body.conditions)) {
            tok.conditions = body.conditions.slice(0, 10).map(c => String(c).slice(0, 24));
          }
          if (body.note !== undefined) tok.note = String(body.note).slice(0, 120);

          if (tok.kind === 'npc') {
            const wasAlive = Number(tok.hp) > 0;
            if (body.mhp !== undefined) tok.mhp = Math.max(1, Number(body.mhp) || 1);
            if (body.hp !== undefined) tok.hp = Math.max(0, Number(body.hp) || 0);
            if (body.hpDelta !== undefined) {
              tok.hp = Math.max(0, (Number(tok.hp) || 0) + (Number(body.hpDelta) || 0));
            }
            if (body.ac !== undefined) tok.ac = Number(body.ac) || 10;
            if (body.speed !== undefined) tok.speed = Math.max(1, Number(body.speed) || 9);
            if (body.initBonus !== undefined) tok.initBonus = Number(body.initBonus) || 0;

            if (wasAlive && tok.hp <= 0 && !tok.hidden) {
              await recordEvent(`${tok.name} foi derrotado!`);
            }
          }
        }
      }

      if (body.op === 'remove_token') {
        map.tokens = map.tokens.filter(t => t.id !== body.id);
      }

      if (body.op === 'clear_npcs') {
        map.tokens = map.tokens.filter(t => t.kind === 'player');
      }

      await saveState(db, 'map_state', map);
      const roster = buildRoster(players);
      return json({ ok: true, map: sanitizeMapForClient(map, roster, true) });
    }

    // ── 11. Movimento de Token com Validação no Servidor (/api/vtt/move) ────
    if (action === 'vtt' && sub === 'move' && method === 'POST') {
      const body = await request.json();
      const map = { ...defaultMapState(), ...(await getStateRow(db, 'map_state', defaultMapState())).data };
      const tok = (map.tokens || []).find(t => t.id === body.id);
      if (!tok) return json({ error: 'Token não encontrado.' }, 404);
      if (!isMaster && tok.owner !== currentPlayer.id) {
        return json({ error: 'Você só pode mover seu próprio personagem.' }, 403);
      }

      const targetX = clamp(Number(body.x), 1, 99);
      const targetY = clamp(Number(body.y), 1, 99);
      if (Number.isNaN(targetX) || Number.isNaN(targetY)) {
        return json({ error: 'Coordenadas inválidas.' }, 400);
      }

      if (!isMaster) {
        const combat = { ...defaultCombat(), ...(await getStateRow(db, 'combat', defaultCombat())).data };
        if (combat.phase === 'idle') {
          if (map.freeMove === false) {
            return json({ error: 'O Mestre travou o movimento fora de combate.' }, 403);
          }
        } else if (combat.phase === 'rolling') {
          return json({ error: 'Aguarde todos rolarem a iniciativa para se mover.' }, 403);
        } else if (combat.phase === 'running') {
          const current = combat.order[combat.turn];
          if (!current || current.tokenId !== tok.id) {
            return json({ error: 'Aguarde o seu turno para se mover.' }, 403);
          }
          // Cálculo geométrico validado no servidor
          const cols = Number(map.grid) || 24;
          const cellMeters = Number(map.cellMeters) || 1.5;
          const aspect = clamp(Number(body.aspect) || 0.65, 0.2, 5);
          const dx = ((targetX - Number(tok.x)) / 100) * cols;
          const dy = ((targetY - Number(tok.y)) / 100) * cols * aspect;
          const serverMeters = Math.hypot(dx, dy) * cellMeters;

          if (current.moved + serverMeters > current.limit + 0.25) {
            return json({ error: 'Movimento do turno esgotado.' }, 400);
          }
          current.moved = Math.round((current.moved + serverMeters) * 100) / 100;
          await saveState(db, 'combat', combat);
        }
      }

      tok.x = Number(targetX.toFixed(2));
      tok.y = Number(targetY.toFixed(2));
      await saveState(db, 'map_state', map);
      return json({ ok: true });
    }

    // ── 12. Névoa de Guerra com Traços, Retângulo e Desfazer (/api/vtt/fog) ─
    if (action === 'vtt' && sub === 'fog' && method === 'POST') {
      if (!isMaster) return json({ error: 'Apenas o mestre controla a névoa.' }, 403);
      const body = await request.json();
      const map = { ...defaultMapState(), ...(await getStateRow(db, 'map_state', defaultMapState())).data };
      map.fog = map.fog && typeof map.fog === 'object' ? map.fog : { on: true, ops: [] };
      map.fog.ops = Array.isArray(map.fog.ops) ? map.fog.ops : [];

      if (body.op === 'cover_all') {
        map.fog.on = true;
        map.fog.ops = [];
      } else if (body.op === 'reveal_all') {
        map.fog.on = false;
        map.fog.ops = [];
      } else if (body.op === 'undo') {
        if (map.fog.ops.length > 0) map.fog.ops.pop();
      } else if (body.stroke && typeof body.stroke === 'object') {
        map.fog.on = true;
        map.fog.ops.push(body.stroke);
        if (map.fog.ops.length > FOG_STROKES_LIMIT) {
          map.fog.ops = map.fog.ops.slice(-FOG_STROKES_LIMIT);
        }
      } else if (Array.isArray(body.ops)) {
        // Retrocompatibilidade com formato antigo de pontos soltos
        map.fog.on = true;
        map.fog.ops.push(...body.ops);
        map.fog.ops = map.fog.ops.slice(-900);
      }

      await saveState(db, 'map_state', map);
      return json({ ok: true, opsCount: map.fog.ops.length });
    }

    // ── 13. Ping no Mapa (/api/vtt/ping) ────────────────────────────────────
    if (action === 'vtt' && sub === 'ping' && method === 'POST') {
      const body = await request.json();
      const x = clamp(Number(body.x), 0, 100);
      const y = clamp(Number(body.y), 0, 100);
      if (Number.isNaN(x) || Number.isNaN(y)) return json({ error: 'Coordenada inválida.' }, 400);

      const ping = {
        id: crypto.randomUUID(),
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
        who: actor.name,
        whoId: actor.id,
        color: isMaster ? '#f6e2a8' : '#d9323f',
        at: Date.now()
      };
      await saveState(db, 'last_ping', ping);
      return json({ ok: true, ping });
    }

    // ── 14. Rolagem de Dados (/api/dice/roll) ───────────────────────────────
    if (action === 'dice' && sub === 'roll' && method === 'POST') {
      const body = await request.json();
      const parsed = parseDiceExpression(body.expr);
      if (!parsed) return json({ error: 'Expressão inválida. Use algo como 1d20+3 ou 2d6+1d4.' }, 400);
      const entry = await recordRoll({
        parsed,
        mode: ['adv', 'dis'].includes(body.mode) ? body.mode : '',
        label: body.label || '',
        hidden: isMaster && Boolean(body.hidden),
        kind: 'roll'
      });
      return json({ ok: true, entry });
    }

    // ── 15. Combate e Iniciativa (/api/combat) ──────────────────────────────
    if (action === 'combat' && method === 'POST') {
      const body = await request.json();
      const combat = { ...defaultCombat(), ...(await getStateRow(db, 'combat', defaultCombat())).data };
      const mapRaw = { ...defaultMapState(), ...(await getStateRow(db, 'map_state', defaultMapState())).data };
      const tokens = mapRaw.tokens || [];
      const roster = buildRoster(players);

      const isEntryActive = (entry) =>
        tokens.some(t => t.id === entry.tokenId && (t.kind !== 'npc' || Number(t.hp) > 0));

      const sortOrder = () => {
        combat.order.sort((a, b) =>
          (b.init ?? -999) - (a.init ?? -999) ||
          (b.mod || 0) - (a.mod || 0) ||
          (b.roll || 0) - (a.roll || 0) ||
          (b.tie || 0) - (a.tie || 0)
        );
      };

      const rollInitiative = async (entry, isHiddenToken) => {
        const logged = await recordRoll({
          parsed: {
            diceTerms: [{ sign: 1, count: 1, sides: 20 }],
            flatMod: Number(entry.mod) || 0,
            expr: '1d20' + (entry.mod ? (entry.mod > 0 ? '+' : '') + entry.mod : ''),
            primarySides: 20,
            isSingleD20: true
          },
          mode: '',
          label: `Iniciativa — ${entry.name}`,
          hidden: Boolean(isHiddenToken),
          kind: 'initiative',
          who: { id: entry.owner, name: entry.name }
        });
        entry.init = logged.total;
        entry.roll = logged.rolls[0];
        entry.tie = randomInt(1000);
        return logged;
      };

      const beginIfReady = async () => {
        const pending = combat.order.filter(e => isEntryActive(e) && e.init === null);
        if (combat.phase !== 'rolling' || pending.length) return;
        combat.order = combat.order.filter(isEntryActive);
        if (!combat.order.length) {
          combat.phase = 'idle';
          return;
        }
        sortOrder();
        combat.order.forEach(e => { e.moved = 0; });
        combat.phase = 'running';
        combat.round = 1;
        combat.turn = 0;
        await recordEvent(`Rodada 1 iniciada! Vez de ${combat.order[0].name}.`);
      };

      const advanceTurn = async (direction = 1) => {
        const total = combat.order.length;
        if (!total) return;
        const prevRound = combat.round;
        for (let step = 0; step < total; step++) {
          combat.turn += direction;
          if (combat.turn >= total) {
            combat.turn = 0;
            combat.round += 1;
          } else if (combat.turn < 0) {
            combat.turn = total - 1;
            combat.round = Math.max(1, combat.round - 1);
          }
          if (isEntryActive(combat.order[combat.turn])) break;
        }
        combat.order[combat.turn].moved = 0;
        if (combat.round > prevRound) {
          await recordEvent(`Rodada ${combat.round} iniciada!`);
        }
      };

      const needMaster = () => (isMaster ? null : json({ error: 'Apenas o mestre controla o combate.' }, 403));
      let entryResult = null;

      if (body.op === 'start') {
        const denied = needMaster();
        if (denied) return denied;
        const entries = [];
        for (const tok of tokens) {
          if (tok.kind === 'npc' && Number(tok.hp) <= 0) continue;
          const pInfo = tok.kind === 'player' ? roster.find(r => r.id === tok.owner) : null;
          entries.push({
            tokenId: tok.id,
            name: pInfo ? (tok.customName || pInfo.charName) : tok.name,
            kind: tok.kind,
            owner: tok.owner,
            init: null,
            roll: 0,
            tie: 0,
            mod: pInfo ? pInfo.initBonus : (Number(tok.initBonus) || 0),
            moved: 0,
            limit: pInfo ? pInfo.speed : (Number(tok.speed) || 9)
          });
        }
        if (!entries.length) {
          return json({ error: 'Coloque jogadores ou inimigos na mesa antes de iniciar o combate.' }, 400);
        }
        await saveState(db, 'combat', { phase: 'rolling', round: 0, turn: 0, order: entries });
        await recordEvent('Combate iniciado! Rolem iniciativa.');
        return json({ ok: true });
      }

      if (body.op === 'roll_initiative') {
        const entry = combat.order.find(item => item.tokenId === body.tokenId);
        if (combat.phase !== 'rolling' || !entry) return json({ error: 'Iniciativa não está aberta.' }, 400);
        if (!isMaster && entry.owner !== actor.id) return json({ error: 'Esta iniciativa não é sua.' }, 403);
        if (entry.init !== null) return json({ error: 'Iniciativa já rolada.' }, 400);
        const tok = tokens.find(t => t.id === entry.tokenId);
        entryResult = await rollInitiative(entry, Boolean(tok && tok.hidden));
        await beginIfReady();
      } else if (body.op === 'roll_pending') {
        const denied = needMaster();
        if (denied) return denied;
        for (const entry of combat.order) {
          if (entry.init === null && isEntryActive(entry)) {
            const tok = tokens.find(t => t.id === entry.tokenId);
            await rollInitiative(entry, Boolean(tok && tok.hidden));
          }
        }
        await beginIfReady();
      } else if (body.op === 'add_combatant') {
        const denied = needMaster();
        if (denied) return denied;
        if (combat.phase === 'idle') return json({ error: 'Inicie o combate antes de adicionar reforços.' }, 400);
        const tok = tokens.find(t => t.id === body.tokenId);
        if (!tok) return json({ error: 'Token não encontrado na mesa.' }, 404);
        if (combat.order.some(e => e.tokenId === tok.id)) {
          return json({ error: 'Este token já está no combate.' }, 400);
        }

        const pInfo = tok.kind === 'player' ? roster.find(r => r.id === tok.owner) : null;
        const currentTokenId = combat.phase === 'running' && combat.order[combat.turn] ? combat.order[combat.turn].tokenId : '';
        const newEntry = {
          tokenId: tok.id,
          name: pInfo ? (tok.customName || pInfo.charName) : tok.name,
          kind: tok.kind,
          owner: tok.owner,
          init: null,
          roll: 0,
          tie: randomInt(1000),
          mod: pInfo ? pInfo.initBonus : (Number(tok.initBonus) || 0),
          moved: 0,
          limit: pInfo ? pInfo.speed : (Number(tok.speed) || 9)
        };

        if (body.init !== undefined && body.init !== '' && Number.isFinite(Number(body.init))) {
          newEntry.init = Number(body.init);
        } else if (combat.phase === 'running') {
          entryResult = await rollInitiative(newEntry, Boolean(tok.hidden));
        }

        combat.order.push(newEntry);
        if (combat.phase === 'running') {
          sortOrder();
          const nextIdx = combat.order.findIndex(e => e.tokenId === currentTokenId);
          combat.turn = nextIdx >= 0 ? nextIdx : 0;
        }
      } else if (body.op === 'remove_combatant') {
        const denied = needMaster();
        if (denied) return denied;
        const idx = combat.order.findIndex(e => e.tokenId === body.tokenId);
        if (idx >= 0) {
          combat.order.splice(idx, 1);
          if (idx < combat.turn) combat.turn -= 1;
          if (combat.turn >= combat.order.length) combat.turn = 0;
        }
        if (!combat.order.length) {
          await saveState(db, 'combat', defaultCombat());
          return json({ ok: true });
        }
      } else if (body.op === 'set_initiative') {
        const denied = needMaster();
        if (denied) return denied;
        const entry = combat.order.find(e => e.tokenId === body.tokenId);
        if (!entry) return json({ error: 'Combatente não encontrado.' }, 404);
        const currentTokenId = combat.phase === 'running' && combat.order[combat.turn] ? combat.order[combat.turn].tokenId : '';
        entry.init = Number(body.init) || 0;
        if (combat.phase === 'running') {
          sortOrder();
          const nextIdx = combat.order.findIndex(e => e.tokenId === currentTokenId);
          combat.turn = nextIdx >= 0 ? nextIdx : 0;
        } else {
          await beginIfReady();
        }
      } else if (body.op === 'end_turn') {
        const current = combat.order[combat.turn];
        if (combat.phase !== 'running' || !current) return json({ error: 'Não há combate em andamento.' }, 400);
        if (!isMaster && current.owner !== actor.id) return json({ error: 'Não é o seu turno.' }, 403);
        await advanceTurn(1);
      } else if (body.op === 'prev_turn') {
        const denied = needMaster();
        if (denied) return denied;
        if (combat.phase !== 'running') return json({ error: 'Não há combate em andamento.' }, 400);
        await advanceTurn(-1);
      } else if (body.op === 'stop') {
        const denied = needMaster();
        if (denied) return denied;
        await saveState(db, 'combat', defaultCombat());
        await recordEvent('Combate encerrado.');
        return json({ ok: true });
      } else {
        return json({ error: 'Operação de combate desconhecida.' }, 400);
      }

      await saveState(db, 'combat', combat);
      return json({ ok: true, entry: entryResult });
    }

    // ── 16. Backup / Exportação e Importação (/api/backup) ──────────────────
    if (action === 'backup' && method === 'GET') {
      if (isMaster) {
        const [mapRow, libRow, combatRow] = await Promise.all([
          getStateRow(db, 'map_state', defaultMapState()),
          getStateRow(db, 'vtt_library', defaultLibrary()),
          getStateRow(db, 'combat', defaultCombat())
        ]);
        return json({
          format: 'mesa-grimorio-campaign-v2',
          exportedAt: new Date().toISOString(),
          players: players.map(p => ({ id: p.id, name: p.name, pin: p.pin, sheet: p.sheet })),
          library: libRow.data,
          map: mapRow.data,
          combat: combatRow.data
        });
      }
      const ownSheet = { ...(currentPlayer.sheet || {}) };
      delete ownSheet.mnotes;
      return json({
        format: 'mesa-grimorio-sheet-v2',
        exportedAt: new Date().toISOString(),
        playerName: currentPlayer.name,
        sheet: ownSheet
      });
    }

    if (action === 'backup' && method === 'POST') {
      const body = await request.json();
      if (!body || typeof body !== 'object') return json({ error: 'Arquivo de backup inválido.' }, 400);

      if (isMaster && body.format === 'mesa-grimorio-campaign-v2') {
        if (Array.isArray(body.players)) {
          for (const p of body.players) {
            if (!p || !p.id || !p.name || !p.pin) continue;
            await db.prepare(`
              INSERT INTO players (id, name, pin, sheet_json, updated_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                pin = excluded.pin,
                sheet_json = excluded.sheet_json,
                updated_at = excluded.updated_at
            `).bind(
              String(p.id).slice(0, 40),
              String(p.name).slice(0, 40),
              String(p.pin).slice(0, 40),
              JSON.stringify(p.sheet || {}),
              Date.now()
            ).run();
          }
          await bumpMeta(db, 'roster_meta');
        }
        if (body.library && typeof body.library === 'object') {
          await saveState(db, 'vtt_library', { ...defaultLibrary(), ...body.library });
        }
        if (body.map && typeof body.map === 'object') {
          await saveState(db, 'map_state', { ...defaultMapState(), ...body.map });
        }
        return json({ ok: true });
      }

      if (body.sheet && typeof body.sheet === 'object' && !isMaster) {
        const existing = currentPlayer.sheet || {};
        const incoming = { ...body.sheet };
        if (existing.lock) {
          incoming.attrs = existing.attrs || incoming.attrs;
          incoming.lock = true;
        }
        if (existing.mnotes !== undefined) incoming.mnotes = existing.mnotes;
        await db.prepare('UPDATE players SET sheet_json = ?, updated_at = ? WHERE id = ?')
          .bind(JSON.stringify(incoming), Date.now(), currentPlayer.id).run();
        await bumpMeta(db, 'roster_meta');
        return json({ ok: true });
      }

      return json({ error: 'Formato de backup não suportado para este usuário.' }, 400);
    }

    return json({ error: 'Rota não encontrada.' }, 404);
  } catch (err) {
    return json({ error: err.message || 'Erro interno no servidor.' }, 500);
  }
}
