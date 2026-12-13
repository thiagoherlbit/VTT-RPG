-- ============================================================================
-- Mesa & Grimório — Schema Cloudflare D1 (SQLite)
-- Compatível com o plano gratuito do Cloudflare (D1 + R2 opcional)
-- ============================================================================

-- 1. Jogadores e Fichas (1 consulta traz elenco + fichas sem N+1)
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pin TEXT NOT NULL UNIQUE,
  sheet_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_players_pin ON players (pin);

-- 2. Estado geral da mesa e versões para sincronização leve (/api/sync)
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 3. Histórico de rolagens e eventos de combate (inserção atômica, sem sobrescrita)
CREATE TABLE IF NOT EXISTS dice_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  who_id TEXT NOT NULL,
  who TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  expr TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  sides INTEGER NOT NULL DEFAULT 0,
  rolls_json TEXT NOT NULL DEFAULT '[]',
  kept_json TEXT NOT NULL DEFAULT '[]',
  modifier INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'roll'
);

CREATE INDEX IF NOT EXISTS idx_dice_log_at ON dice_log (at DESC);

-- 4. Armazenamento de mídia (usado automaticamente se o bucket R2 não estiver vinculado)
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);

-- 5. Proteção simples contra força bruta no login por PIN
CREATE TABLE IF NOT EXISTS auth_attempts (
  ip TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- ============================================================================
-- Dados iniciais padrão (não sobrescreve se já existirem)
-- ============================================================================
INSERT OR IGNORE INTO app_state (key, data, version, updated_at) VALUES
  ('map_state', '{"mapId":"","name":"Mesa Principal","bg":"","grid":24,"gridColor":"#ffffff","gridOpacity":0.16,"gridOffsetX":0,"gridOffsetY":0,"cellMeters":1.5,"freeMove":true,"npcHpMode":"bar","fog":{"on":false,"ops":[]},"tokens":[]}', 1, 0),
  ('combat', '{"phase":"idle","round":0,"turn":0,"order":[]}', 1, 0),
  ('vtt_library', '{"maps":[],"npcs":[],"encounters":[]}', 1, 0),
  ('last_ping', '{}', 1, 0),
  ('dice_meta', '{}', 1, 0),
  ('roster_meta', '{}', 1, 0);
