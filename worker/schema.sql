-- Feel Special 데이터베이스 (Cloudflare D1)
-- 처음 한 번: npx wrangler d1 execute feel-special --remote --file=schema.sql

-- 초대장 한 장 = 한 줄. 30일이 지나면 이름·부르는 말·메시지만 지우고(purged_at 기록) 나머지는 통계용으로 남겨요.
CREATE TABLE IF NOT EXISTS invites (
  id            TEXT PRIMARY KEY,
  created_at    TEXT NOT NULL,              -- 한국 시간 yyyy-MM-dd HH:mm
  created_ts    INTEGER NOT NULL,           -- 정렬·삭제 기준 (ms)
  status        TEXT NOT NULL DEFAULT '보냄', -- 보냄 / 수락
  sender        TEXT,                       -- 보내는 사람 이름 (30일 뒤 삭제)
  recipient     TEXT,                       -- 받는 사람 이름 (30일 뒤 삭제)
  relation      TEXT,
  age           TEXT,
  call_name     TEXT,                       -- 부르는 말 (30일 뒤 삭제)
  occasion      TEXT,
  template      TEXT,
  date_mode     TEXT,
  date_options  TEXT,
  menu_options  TEXT,
  gift_options  TEXT,
  closing       TEXT,                       -- 마지막에 하고 싶은 말 (30일 뒤 삭제)
  link          TEXT,
  accepted_at   TEXT,
  picked_date   TEXT,
  picked_time   TEXT,
  picked_place  TEXT,
  picked_gift   TEXT,
  reply_message TEXT,                       -- 답장 메시지 (30일 뒤 삭제)
  purged_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_invites_created ON invites(created_ts);

-- 초대장 본문(사진 포함 JSON). 크면 여러 조각으로 나눠 저장하고, 30일 뒤 통째로 삭제해요.
CREATE TABLE IF NOT EXISTS invite_parts (
  id   TEXT NOT NULL,
  seq  INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (id, seq)
);

-- AI 문구 요청 횟수 제한용 (시간당)
CREATE TABLE IF NOT EXISTS rate (
  k   TEXT PRIMARY KEY,
  n   INTEGER NOT NULL,
  exp INTEGER NOT NULL
);
