// Feel Special 서버 (Google Apps Script)
// n8n 웹훅 4개를 그대로 대신해요.
//   POST ?route=fs-create  초대장을 드라이브에 저장하고 시트에 한 줄 기록, 링크 돌려줌
//   GET  ?route=fs-open&id= 친구가 링크를 열면 초대장(+답장) 돌려줌
//   POST ?route=fs-reply   친구가 수락하면 시트 같은 줄에 고른 것·한마디 채움
//   POST ?route=fs-ai      받는 사람에 맞게 대본을 다시 씀 (Gemini)
// 매일 새벽 4시에 30일 지난 초대장 파일(사진 포함)을 지우고, 시트의 이름·메시지만 비워요.
//
// 처음 한 번: 위쪽 함수 선택에서 setup 고르고 ▶실행 → 권한 허용
// Gemini 키: 왼쪽 톱니바퀴(프로젝트 설정) > 스크립트 속성 > GEMINI_API_KEY

const CFG = {
  SHEET_ID: '1L0x5Q8ITZYY8cY9ME4MLzhV_fgGwc0xC_s-ZB2gOugI', // Feel Special 초대장 로그
  SHEET_GID: 0,                                               // 첫 번째 탭
  FOLDER_ID: '18Fn12NnJklZsoEBNtZw6UspDH5UwehKx',             // Feel Special/invites
  SITE: 'https://youjinex.github.io/feel-special/',
  KEEP_DAYS: 30,
  AI_PER_HOUR: 120,       // 전체 AI 요청 시간당 한도
  CREATE_PER_HOUR: 300,   // 전체 초대장 생성 시간당 한도
  MAX_BODY: 20 * 1024 * 1024,
  GEMINI_MODELS: 'gemini-flash-latest,gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite',
};

const COLS = ['id', 'created_at', 'status', 'from', 'to', 'relation', 'age', 'call', 'occasion', 'template',
  'date_mode', 'date_options', 'menu_options', 'gift_options', 'closing', 'link', 'accepted_at', 'picked_date',
  'picked_time', 'picked_place', 'picked_gift', 'reply_message', 'purged_at'];
const PURGE_COLS = ['from', 'to', 'call', 'closing', 'reply_message'];
const ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const DAY = 86400000;

/* ---------- 웹 앱 입구 ---------- */

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    const route = String(p.route || '').replace(/^fs-/, '');
    if (route === 'open') return out_(openInvite_(p.id));
    return out_({ ok: true, service: 'feel-special' });
  } catch (err) {
    return fail_(err, 'open');
  }
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  const route = String(p.route || '').replace(/^fs-/, '');
  try {
    const raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > CFG.MAX_BODY) throw err_('too_large');
    let body;
    try { body = JSON.parse(raw || '{}'); } catch (x) { throw err_('bad_json'); }
    if (route === 'create') return out_(createInvite_(body));
    if (route === 'reply') return out_(replyInvite_(body));
    if (route === 'ai') return out_(writeScript_(body));
    throw err_('not_found');
  } catch (err) {
    return fail_(err, route);
  }
}

/* ---------- fs-create ---------- */

function createInvite_(body) {
  const invite = body && body.invite;
  if (!invite || typeof invite !== 'object' || !invite.c) throw err_('no_invite');
  const log = (body.log && typeof body.log === 'object') ? body.log : {};
  limit_('create', CFG.CREATE_PER_HOUR);

  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd-HHmmss');
  const name = 'invite-' + stamp + '-' + Utilities.getUuid().slice(0, 8) + '.json';
  const file = DriveApp.getFolderById(CFG.FOLDER_ID).createFile(name, JSON.stringify(invite), 'application/json');
  const id = file.getId();
  const link = CFG.SITE + '#i-' + id;

  addRow_({
    id: id, created_at: kst_(), status: '보냄',
    from: s_(log.from, 100), to: s_(log.to, 100), relation: s_(log.relation, 50), age: s_(log.age, 20),
    call: s_(log.call, 100), occasion: s_(log.occasion, 50), template: s_(log.template, 50),
    date_mode: s_(log.date_mode, 50), date_options: s_(log.date_options, 1000),
    menu_options: s_(log.menu_options, 1000), gift_options: s_(log.gift_options, 1000),
    closing: s_(log.closing, 2000), link: link,
  });
  return { id: id, link: link };
}

/* ---------- fs-open ---------- */

function openInvite_(id) {
  id = String(id || '');
  if (!ID_RE.test(id)) throw err_('bad_id');
  let file;
  try { file = DriveApp.getFileById(id); } catch (x) { throw err_('not_found'); }
  // 초대장 폴더 안의 초대장 파일만 열어줘요 (다른 드라이브 파일은 절대 안 돼요)
  if (file.isTrashed() || !/^invite-/.test(file.getName()) || !inFolder_(file)) throw err_('not_found');
  let data;
  try { data = JSON.parse(file.getBlob().getDataAsString('UTF-8')); } catch (x) { throw err_('broken_file'); }

  const sh = sheet_();
  const head = header_(sh, false);
  const r = findRow_(sh, head, id);
  if (r) {
    const v = sh.getRange(r, 1, 1, head.length).getDisplayValues()[0];
    const g = k => (head.indexOf(k) >= 0 ? String(v[head.indexOf(k)] || '') : '');
    if (g('status') === '수락') {
      data.reply = { date: g('picked_date'), time: g('picked_time'), place: g('picked_place'),
        gift: g('picked_gift'), message: g('reply_message'), at: g('accepted_at') };
    }
  }
  return data;
}

/* ---------- fs-reply ---------- */

function replyInvite_(b) {
  const id = s_(b && b.id, 200);
  if (!ID_RE.test(id)) throw err_('bad_id');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_();
    const head = header_(sh, true);
    const r = findRow_(sh, head, id);
    if (!r) throw err_('not_found');
    const purged = sh.getRange(r, head.indexOf('purged_at') + 1).getDisplayValue();
    if (purged) throw err_('not_found');
    setCells_(sh, head, r, {
      status: '수락', accepted_at: kst_(),
      picked_date: s_(b.picked_date, 100), picked_time: s_(b.picked_time, 100),
      picked_place: s_(b.picked_place, 300), picked_gift: s_(b.picked_gift, 300),
      reply_message: s_(b.reply_message, 1000),
    });
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/* ---------- fs-ai: Gemini ---------- */

function writeScript_(body) {
  const key = prop_('GEMINI_API_KEY');
  if (!key) throw err_('ai_not_configured');
  const prompt = s_(body && body.prompt, 16000).trim();
  if (!prompt) throw err_('no_prompt');
  limit_('ai', Number(prop_('AI_PER_HOUR')) || CFG.AI_PER_HOUR);

  const models = String(prop_('GEMINI_MODEL') || CFG.GEMINI_MODELS).split(',').map(s => s.trim()).filter(Boolean);
  let last = '';
  for (const m of models) {
    const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': key },
      payload: JSON.stringify({
        systemInstruction: { parts: [{ text: '너는 초대장 문구를 쓰는 작가야. 요청에 맞춰 JSON 객체 하나로만 답해.' }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.9, maxOutputTokens: 8192, responseMimeType: 'application/json' },
      }),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) {
      last = m + ' ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200);
      console.warn('gemini', last);
      continue;
    }
    const data = JSON.parse(res.getContentText());
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
    if (!text) throw err_('ai_empty');
    return { text: text };
  }
  console.error('gemini models failed', last);
  throw err_('ai_failed');
}

/* ---------- 매일 정리 ---------- */

function cleanup() {
  const cutoff = new Date(Date.now() - CFG.KEEP_DAYS * DAY);
  let files = 0, rows = 0;

  // 1) 30일 지난 초대장 파일(사진 포함) 삭제
  const q = "title contains 'invite-' and trashed = false and createdDate < '" +
    Utilities.formatDate(cutoff, 'UTC', "yyyy-MM-dd'T'HH:mm:ss") + "'";
  const it = DriveApp.getFolderById(CFG.FOLDER_ID).searchFiles(q);
  const token = ScriptApp.getOAuthToken();
  while (it.hasNext()) {
    const f = it.next();
    if (!/^invite-/.test(f.getName())) continue;
    removeFile_(f, token);
    files++;
  }

  // 2) 시트: 이름·부르는 말·마지막 말·답장만 비우고 통계용 칸은 남김
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sh = sheet_();
    const head = header_(sh, true);
    const last = sh.getLastRow();
    if (last >= 2) {
      const range = sh.getRange(2, 1, last - 1, head.length);
      const vals = range.getValues(), disp = range.getDisplayValues();
      const ci = k => head.indexOf(k);
      for (let i = 0; i < vals.length; i++) {
        if (!disp[i][ci('id')] || disp[i][ci('purged_at')]) continue;
        const t = parseKst_(vals[i][ci('created_at')], disp[i][ci('created_at')]);
        if (!t || t > cutoff) continue;
        const clear = { purged_at: kst_() };
        PURGE_COLS.forEach(k => { clear[k] = ''; });
        setCells_(sh, head, i + 2, clear);
        rows++;
      }
    }
  } finally {
    lock.releaseLock();
  }
  const summary = { files: files, rows: rows, at: kst_() };
  console.log('cleanup ' + JSON.stringify(summary));
  return summary;
}

function removeFile_(f, token) {
  try {
    const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + f.getId(), {
      method: 'delete', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true,
    });
    if (r.getResponseCode() === 204 || r.getResponseCode() === 200) return;
  } catch (x) { /* 아래에서 휴지통으로 */ }
  f.setTrashed(true);
}

/* ---------- 처음 한 번 실행 ---------- */

function setup() {
  const sh = sheet_();
  header_(sh, true);
  DriveApp.getFolderById(CFG.FOLDER_ID).getName();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'cleanup')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('cleanup').timeBased().everyDays(1).atHour(4).inTimezone('Asia/Seoul').create();
  makeStats_(sh);
  const hasKey = !!prop_('GEMINI_API_KEY');
  console.log('준비 끝 · 시트 "' + sh.getName() + '" · 초대장 폴더 OK · 매일 새벽 4시 정리 예약 · Gemini 키 ' +
    (hasKey ? '있음' : '없음 (프로젝트 설정 > 스크립트 속성에 GEMINI_API_KEY 추가)'));
}

// Gemini 키가 잘 들어갔는지 확인할 때 ▶실행
function checkAi() {
  const r = writeScript_({ prompt: '{"ok": true, "hello": "안녕"} 이 JSON을 그대로 돌려줘.' });
  console.log('Gemini 응답: ' + r.text);
}

// 통계 탭 (시트에 쌓인 기록으로 자동 계산)
function makeStats_(sh) {
  const ss = sh.getParent();
  const st = ss.getSheetByName('통계') || ss.insertSheet('통계');
  st.clear();
  const head = header_(sh, false);
  const L = k => col_(head.indexOf(k) + 1);
  const name = "'" + sh.getName().replace(/'/g, "''") + "'";
  const src = name + '!A:' + col_(head.length);
  st.getRange('A1:F1').setValues([['초대장', '수락', '수락률', '', '', '']]);
  st.getRange('A2').setFormula('=COUNTA(' + name + '!' + L('id') + '2:' + L('id') + ')');
  st.getRange('B2').setFormula('=COUNTIF(' + name + '!' + L('status') + '2:' + L('status') + ',"수락")');
  st.getRange('C2').setFormula('=IFERROR(B2/A2,0)').setNumberFormat('0%');
  const blocks = [['어떤 날', 'occasion'], ['템플릿', 'template'], ['관계', 'relation'], ['나이', 'age'],
    ['고른 메뉴·장소', 'picked_place'], ['고른 선물', 'picked_gift']];
  blocks.forEach((b, i) => {
    const c = i * 3 + 1, k = L(b[1]), idc = L('id');
    st.getRange(4, c).setValue(b[0]).setFontWeight('bold');
    st.getRange(5, c).setFormula('=IFERROR(QUERY(' + src + ',"select ' + k + ', count(' + idc + ') where ' + idc +
      " is not null and " + k + " is not null and " + k + " <> '' group by " + k + ' order by count(' + idc + ") desc label " +
      k + " '" + b[0] + "', count(" + idc + ") '개수'\",1),\"아직 없음\")");
  });
  st.setFrozenRows(2);
}

/* ---------- 시트 도우미 ---------- */

function sheet_() {
  const ss = SpreadsheetApp.openById(CFG.SHEET_ID);
  return ss.getSheets().filter(s => s.getSheetId() === CFG.SHEET_GID)[0] || ss.getSheets()[0];
}

// 첫 줄 제목 읽기. write면 없는 칸(예: purged_at)을 뒤에 추가해요.
function header_(sh, write) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  let head = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(String);
  if (head.length === 1 && !head[0]) head = [];
  const missing = COLS.filter(c => head.indexOf(c) < 0);
  if (missing.length && write) {
    sh.getRange(1, head.length + 1, 1, missing.length).setValues([missing]);
    head = head.concat(missing);
  }
  return head;
}

function addRow_(obj) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_();
    const head = header_(sh, true);
    const row = head.map(h => (obj[h] == null ? '' : String(obj[h])));
    sh.getRange(sh.getLastRow() + 1, 1, 1, head.length).setNumberFormat('@').setValues([row]);
  } finally {
    lock.releaseLock();
  }
}

function findRow_(sh, head, id) {
  const col = head.indexOf('id') + 1, last = sh.getLastRow();
  if (!col || last < 2) return 0;
  const cell = sh.getRange(2, col, last - 1, 1).createTextFinder(id).matchEntireCell(true).findNext();
  return cell ? cell.getRow() : 0;
}

function setCells_(sh, head, r, obj) {
  Object.keys(obj).forEach(k => {
    const c = head.indexOf(k) + 1;
    if (c) sh.getRange(r, c).setNumberFormat('@').setValue(String(obj[k]));
  });
}

/* ---------- 공통 ---------- */

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(err, route) {
  const code = (err && err.code) || 'server_error';
  if (!err || !err.code) console.error(route, err && err.stack || err);
  return out_({ error: code });
}

function err_(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}

function inFolder_(file) {
  const ps = file.getParents();
  while (ps.hasNext()) if (ps.next().getId() === CFG.FOLDER_ID) return true;
  return false;
}

// 시간당 횟수 제한 (스크립트 전체 기준)
function limit_(kind, max) {
  const cache = CacheService.getScriptCache();
  const k = kind + '|' + Math.floor(Date.now() / 3600000);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let n;
  try {
    n = Number(cache.get(k) || 0) + 1;
    cache.put(k, String(n), 3700);
  } finally {
    lock.releaseLock();
  }
  if (n > max) throw err_('too_many_requests');
}

function prop_(k) {
  return PropertiesService.getScriptProperties().getProperty(k);
}

function s_(v, max) {
  return String(v == null ? '' : v).slice(0, max || 2000);
}

function kst_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
}

function parseKst_(raw, disp) {
  if (raw instanceof Date) return raw;
  const m = String(disp || raw || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5])) : null;
}

function col_(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
