// Feel Special 서버 (Cloudflare Workers + D1)
// n8n 웹훅 4개를 그대로 대신해요: fs-ai, fs-create, fs-open, fs-reply
// 매일 새벽 4시(한국 시간)에 30일 지난 초대장의 사진·이름·메시지를 지워요.

const KEEP_DAYS = 30;
const DAY = 86400000;
const CHUNK = 600000; // 초대장 본문을 D1 한 줄에 다 못 넣을 때 나누는 크기 (글자 수)
const MAX_BODY = 8 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{2,120}$/;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      return admin(req, url, env).catch(err => {
        console.error('admin', err);
        return json({ error: 'server_error' }, 500);
      });
    }
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    // /fs-ai 와 /webhook/fs-ai 둘 다 받아요 (주소 앞부분만 바꿔 끼우면 되게)
    const route = url.pathname.replace(/\/+$/, '').split('/').pop();
    try {
      if (route === 'fs-ai' && req.method === 'POST') return await ai(req, env, cors);
      if (route === 'fs-create' && req.method === 'POST') return await create(req, env, cors);
      if (route === 'fs-open' && req.method === 'GET') return await open(url, env, cors);
      if (route === 'fs-reply' && req.method === 'POST') return await reply(req, env, cors);
      if (url.pathname === '/') return json({ ok: true, service: 'feel-special' }, 200, cors);
      return json({ error: 'not_found' }, 404, cors);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.code }, err.status, cors);
      console.error(route, err);
      return json({ error: 'server_error' }, 500, cors);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(purge(env));
  },
};

/* ---------- 공통 ---------- */

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (allowed.includes('*')) h['Access-Control-Allow-Origin'] = '*';
  else if (origin && allowed.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

// 한국 시간 yyyy-MM-dd HH:mm
function kst(ts = Date.now()) {
  const d = new Date(ts + 9 * 3600000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

// 추측하기 어려운 초대장 ID (영문·숫자 18자)
function newId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let s = '';
  for (const b of bytes) s += abc[b % abc.length];
  return s;
}

const str = (v, max = 2000) => String(v ?? '').slice(0, max);

async function readJson(req) {
  const len = Number(req.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'too_large');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too_large');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'bad_json'); }
}

/* ---------- fs-ai: AI 초대장 문구 ---------- */

async function ai(req, env, cors) {
  if (!env.GEMINI_API_KEY && !env.OPENAI_API_KEY) throw new HttpError(503, 'ai_not_configured');
  const body = await readJson(req);
  const prompt = str(body && body.prompt, 16000).trim();
  if (!prompt) throw new HttpError(400, 'no_prompt');

  // 같은 곳에서 너무 많이 부르지 않게 (시간당 제한)
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  const limit = Number(env.AI_PER_HOUR || 40);
  const hour = Math.floor(Date.now() / 3600000);
  const row = await env.DB.prepare(
    'INSERT INTO rate (k, n, exp) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n'
  ).bind(`ai|${ip}|${hour}`, (hour + 2) * 3600000).first();
  if (row && row.n > limit) throw new HttpError(429, 'too_many_requests');

  if (env.GEMINI_API_KEY) return json({ text: await gemini(prompt, env) }, 200, cors);

  const base = String(env.OPENAI_BASE || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const r = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || 'gpt-4o-mini',
      temperature: 0.9,
      max_tokens: 1800,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: '너는 초대장 문구를 쓰는 작가야. 요청에 맞춰 JSON 객체 하나로만 답해.' },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) {
    console.error('openai', r.status, (await r.text()).slice(0, 300));
    throw new HttpError(502, 'ai_failed');
  }
  const data = await r.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) throw new HttpError(502, 'ai_empty');
  return json({ text }, 200, cors);
}

// Google Gemini (무료 등급으로도 돌아가요). 모델 이름이 바뀌어도 되게 몇 개를 차례로 시도해요.
async function gemini(prompt, env) {
  const base = String(env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const models = String(env.GEMINI_MODEL || 'gemini-flash-latest,gemini-3.5-flash,gemini-2.5-flash').split(',').map(s => s.trim()).filter(Boolean);
  let last = '';
  for (const m of models) {
    const r = await fetch(`${base}/models/${encodeURIComponent(m)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: '너는 초대장 문구를 쓰는 작가야. 요청에 맞춰 JSON 객체 하나로만 답해.' }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.9, maxOutputTokens: 4096, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (r.status === 404 || r.status === 400) { last = m + ' ' + r.status + ' ' + (await r.text()).slice(0, 200); continue; }
    if (!r.ok) { console.error('gemini', m, r.status, (await r.text()).slice(0, 300)); throw new HttpError(r.status === 429 ? 429 : 502, 'ai_failed'); }
    const data = await r.json();
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const text = parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
    if (!text) throw new HttpError(502, 'ai_empty');
    return text;
  }
  console.error('gemini models failed', last);
  throw new HttpError(502, 'ai_failed');
}

/* ---------- fs-create: 초대장 저장 + 링크 ---------- */

async function create(req, env, cors) {
  const body = await readJson(req);
  const invite = body && body.invite;
  if (!invite || typeof invite !== 'object' || !invite.c) throw new HttpError(400, 'no_invite');
  const log = (body.log && typeof body.log === 'object') ? body.log : {};

  const id = newId();
  const now = Date.now();
  const site = str(env.SITE || body.site, 300);
  const link = site ? site + '#i-' + id : '';
  const text = JSON.stringify(invite);

  const stmts = [
    env.DB.prepare(`INSERT INTO invites
      (id, created_at, created_ts, status, sender, recipient, relation, age, call_name, occasion, template,
       date_mode, date_options, menu_options, gift_options, closing, link)
      VALUES (?1, ?2, ?3, '보냄', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`).bind(
      id, kst(now), now,
      str(log.from, 100), str(log.to, 100), str(log.relation, 50), str(log.age, 20), str(log.call, 100),
      str(log.occasion, 50), str(log.template, 50), str(log.date_mode, 50), str(log.date_options, 1000),
      str(log.menu_options, 1000), str(log.gift_options, 1000), str(log.closing, 2000), link,
    ),
  ];
  for (let i = 0, seq = 0; i < text.length; i += CHUNK, seq++) {
    stmts.push(env.DB.prepare('INSERT INTO invite_parts (id, seq, data) VALUES (?1, ?2, ?3)').bind(id, seq, text.slice(i, i + CHUNK)));
  }
  await env.DB.batch(stmts);
  return json({ id, link }, 200, cors);
}

/* ---------- fs-open: 초대장 불러오기 (+ 답장 있으면 같이) ---------- */

async function open(url, env, cors) {
  const id = url.searchParams.get('id') || '';
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_id');
  const [parts, row] = await env.DB.batch([
    env.DB.prepare('SELECT data FROM invite_parts WHERE id = ?1 ORDER BY seq').bind(id),
    env.DB.prepare('SELECT status, accepted_at, picked_date, picked_time, picked_place, picked_gift, reply_message FROM invites WHERE id = ?1').bind(id),
  ]);
  const chunks = (parts.results || []).map(r => r.data);
  if (!chunks.length) throw new HttpError(404, 'not_found');
  let text = chunks.join('');
  const r = row.results && row.results[0];
  if (r && r.status === '수락') {
    const reply = {
      date: str(r.picked_date), time: str(r.picked_time), place: str(r.picked_place),
      gift: str(r.picked_gift), message: str(r.reply_message), at: str(r.accepted_at),
    };
    const end = text.lastIndexOf('}');
    text = text.slice(0, end) + (end > 1 ? ',' : '') + '"reply":' + JSON.stringify(reply) + '}';
  }
  return new Response(text, {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

/* ---------- fs-reply: 받는 사람 수락 ---------- */

async function reply(req, env, cors) {
  const b = await readJson(req);
  const id = str(b && b.id, 200);
  if (!ID_RE.test(id)) throw new HttpError(400, 'bad_id');
  const res = await env.DB.prepare(`UPDATE invites SET status = '수락', accepted_at = ?2,
      picked_date = ?3, picked_time = ?4, picked_place = ?5, picked_gift = ?6, reply_message = ?7
      WHERE id = ?1 AND purged_at IS NULL`).bind(
    id, kst(), str(b.picked_date, 100), str(b.picked_time, 100), str(b.picked_place, 300),
    str(b.picked_gift, 300), str(b.reply_message, 1000),
  ).run();
  if (!res.meta || !res.meta.changes) throw new HttpError(404, 'not_found');
  return json({ ok: true }, 200, cors);
}

/* ---------- 매일 정리: 30일 지난 사진·이름·메시지 삭제 ---------- */

export async function purge(env, now = Date.now()) {
  const cutoff = now - KEEP_DAYS * DAY;
  const results = await env.DB.batch([
    env.DB.prepare('DELETE FROM invite_parts WHERE id IN (SELECT id FROM invites WHERE created_ts < ?1)').bind(cutoff),
    env.DB.prepare(`UPDATE invites SET sender = '', recipient = '', call_name = '', closing = '', reply_message = '', purged_at = ?2
      WHERE created_ts < ?1 AND purged_at IS NULL`).bind(cutoff, kst(now)),
    env.DB.prepare('DELETE FROM invite_parts WHERE id NOT IN (SELECT id FROM invites)'),
    env.DB.prepare('DELETE FROM rate WHERE exp < ?1').bind(now),
  ]);
  const summary = { partsDeleted: results[0].meta.changes, invitesPurged: results[1].meta.changes, at: kst(now) };
  console.log('purge', JSON.stringify(summary));
  return summary;
}

/* ---------- 관리자: 통계 + CSV ---------- */

const AGE_BAND = `CASE
  WHEN CAST(age AS INTEGER) <= 0 THEN '미입력'
  WHEN CAST(age AS INTEGER) < 20 THEN '10대 이하'
  WHEN CAST(age AS INTEGER) < 30 THEN '20대'
  WHEN CAST(age AS INTEGER) < 40 THEN '30대'
  WHEN CAST(age AS INTEGER) < 50 THEN '40대'
  WHEN CAST(age AS INTEGER) < 60 THEN '50대'
  ELSE '60대 이상' END`;

const COLS = ['id', 'created_at', 'status', 'sender', 'recipient', 'relation', 'age', 'call_name', 'occasion', 'template',
  'date_mode', 'date_options', 'menu_options', 'gift_options', 'closing', 'link', 'accepted_at', 'picked_date',
  'picked_time', 'picked_place', 'picked_gift', 'reply_message', 'purged_at'];

function adminOk(req, env) {
  const key = req.headers.get('X-Admin-Key') || '';
  const want = String(env.ADMIN_KEY || '');
  if (!want || key.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= key.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

async function admin(req, url, env) {
  if (url.pathname === '/admin' || url.pathname === '/admin/') {
    return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
  }
  if (!adminOk(req, env)) return json({ error: 'unauthorized' }, 401);
  if (url.pathname === '/admin/stats') return json(await stats(env));
  if (url.pathname === '/admin/export.csv') {
    const { results } = await env.DB.prepare(`SELECT ${COLS.join(', ')} FROM invites ORDER BY created_ts DESC`).all();
    const esc = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const csv = '﻿' + [COLS.join(','), ...results.map(r => COLS.map(c => esc(r[c])).join(','))].join('\r\n');
    return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="feel-special.csv"', 'Cache-Control': 'no-store' } });
  }
  if (url.pathname === '/admin/purge' && req.method === 'POST') return json(await purge(env));
  return json({ error: 'not_found' }, 404);
}

async function stats(env) {
  const since = Date.now() - 30 * DAY;
  const by = col => env.DB.prepare(`SELECT COALESCE(NULLIF(${col}, ''), '미입력') AS k, COUNT(*) AS n, SUM(status = '수락') AS a
    FROM invites GROUP BY k ORDER BY n DESC LIMIT 30`);
  const pick = col => env.DB.prepare(`SELECT ${AGE_BAND} AS band, ${col} AS k, COUNT(*) AS n
    FROM invites WHERE ${col} IS NOT NULL AND ${col} != '' GROUP BY band, k ORDER BY band, n DESC`);
  const [total, daily, occasion, template, relation, dateMode, age, occTpl, giftByAge, placeByAge] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(status = '수락'), 0) AS accepted,
      COALESCE(SUM(created_ts >= ?1), 0) AS last30 FROM invites`).bind(since),
    env.DB.prepare(`SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS n, SUM(status = '수락') AS a
      FROM invites WHERE created_ts >= ?1 GROUP BY d ORDER BY d`).bind(since),
    by('occasion'), by('template'), by('relation'), by('date_mode'),
    env.DB.prepare(`SELECT ${AGE_BAND} AS k, COUNT(*) AS n, SUM(status = '수락') AS a FROM invites GROUP BY k ORDER BY k`),
    env.DB.prepare(`SELECT occasion || ' · ' || template AS k, COUNT(*) AS n, SUM(status = '수락') AS a
      FROM invites GROUP BY occasion, template ORDER BY n DESC LIMIT 20`),
    pick('picked_gift'), pick('picked_place'),
  ]);
  return {
    total: total.results[0], daily: daily.results,
    occasion: occasion.results, template: template.results, relation: relation.results, dateMode: dateMode.results,
    age: age.results, occasionTemplate: occTpl.results,
    giftByAge: giftByAge.results, placeByAge: placeByAge.results,
  };
}

const ADMIN_HTML = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Feel Special 통계</title>
<style>
:root{--bg:#0f1115;--card:#171a21;--line:#262a34;--ink:#eef0f5;--sub:#9aa1b2;--gold:#e8c77a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,'Pretendard','Apple SD Gothic Neo',sans-serif;letter-spacing:-.01em}
main{max-width:1080px;margin:0 auto;padding:32px 20px 80px}
h1{margin:0 0 4px;font-size:26px}h1 em{font-style:normal;color:var(--gold)}
.top{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:22px}
.sub{color:var(--sub);margin:0}
button,input{font:inherit}
.btn{background:var(--gold);color:#1b1608;border:0;border-radius:10px;padding:9px 14px;font-weight:700;cursor:pointer}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.kpi b{display:block;font-size:30px;line-height:1.2}.kpi span{color:var(--sub);font-size:13px}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;min-width:0}
.card h2{margin:0 0 10px;font-size:16px}
.row{display:grid;grid-template-columns:minmax(0,1.2fr) 2fr 64px;align-items:center;gap:10px;padding:4px 0}
.row .k{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar{height:10px;border-radius:5px;background:#232733;overflow:hidden}.bar i{display:block;height:100%;background:var(--gold);border-radius:5px}
.row .n{text-align:right;color:var(--sub);font-variant-numeric:tabular-nums}
.band{margin:10px 0 2px;color:var(--gold);font-weight:700;font-size:14px}
.empty{color:var(--sub)}
.days{display:flex;align-items:flex-end;gap:3px;height:120px;padding-top:8px}
.days div{flex:1;min-width:4px;background:var(--gold);border-radius:3px 3px 0 0;position:relative}
.days div:hover::after{content:attr(data-t);position:absolute;bottom:100%;left:50%;transform:translateX(-50%);white-space:nowrap;background:#000;padding:3px 6px;border-radius:6px;font-size:12px}
#login{max-width:360px;margin:18vh auto 0;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px}
#login input{width:100%;margin:12px 0;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:#0c0e12;color:var(--ink)}
.err{color:#ff8a8a;min-height:1.2em;margin:0}
@media(max-width:760px){.kpis{grid-template-columns:repeat(2,1fr)}.grid{grid-template-columns:1fr}}
</style></head><body>
<form id="login" hidden><h1>Feel Special <em>통계</em></h1><p class="sub">관리자 키를 입력하세요.</p><input type="password" id="key" autocomplete="current-password" placeholder="ADMIN_KEY"><button class="btn" style="width:100%">보기</button><p class="err" id="err"></p></form>
<main id="app" hidden>
<div class="top"><div><h1>Feel Special <em>통계</em></h1><p class="sub" id="upd"></p></div>
<div style="display:flex;gap:8px"><button class="btn ghost" id="csv">CSV 받기</button><button class="btn ghost" id="out">나가기</button></div></div>
<div class="kpis" id="kpis"></div>
<div class="card" style="margin-bottom:12px"><h2>최근 30일 만든 초대장</h2><div class="days" id="days"></div></div>
<div class="grid" id="grid"></div>
</main>
<script>
const $=s=>document.querySelector(s);let KEY=sessionStorage.getItem('fsk')||'';
const api=p=>fetch(p,{headers:{'X-Admin-Key':KEY}});
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function list(title,rows,acc){const max=Math.max(1,...rows.map(r=>r.n));const body=rows.length?rows.map(r=>'<div class="row"><span class="k" title="'+esc(r.k)+'">'+esc(r.k)+'</span><span class="bar"><i style="width:'+(r.n/max*100)+'%"></i></span><span class="n">'+r.n+(acc?' · '+(r.a||0):'')+'</span></div>').join(''):'<p class="empty">아직 없어요</p>';return '<div class="card"><h2>'+title+(acc?' <span class="sub" style="font-weight:400;font-size:13px">(만든 수 · 수락)</span>':'')+'</h2>'+body+'</div>'}
function byBand(title,rows){const g={};rows.forEach(r=>{(g[r.band]=g[r.band]||[]).push(r)});const ks=Object.keys(g);if(!ks.length)return '<div class="card"><h2>'+title+'</h2><p class="empty">아직 없어요</p></div>';const max=Math.max(1,...rows.map(r=>r.n));return '<div class="card"><h2>'+title+'</h2>'+ks.map(b=>'<p class="band">'+esc(b)+'</p>'+g[b].slice(0,5).map(r=>'<div class="row"><span class="k">'+esc(r.k)+'</span><span class="bar"><i style="width:'+(r.n/max*100)+'%"></i></span><span class="n">'+r.n+'</span></div>').join('')).join('')+'</div>'}
async function load(){const r=await api('/admin/stats');if(r.status===401){sessionStorage.removeItem('fsk');KEY='';show(false);$('#err').textContent='키가 맞지 않아요.';return}
if(!r.ok){show(false);$('#err').textContent='통계를 못 불러왔어요 ('+r.status+'). 잠시 뒤 다시 해 주세요.';return}const d=await r.json();show(true);const t=d.total||{};const rate=t.total?Math.round((t.accepted||0)/t.total*100):0;
$('#kpis').innerHTML=[['전체 초대장',t.total||0],['수락',t.accepted||0],['수락률',rate+'%'],['최근 30일',t.last30||0]].map(([a,b])=>'<div class="kpi"><b>'+b+'</b><span>'+a+'</span></div>').join('');
const mx=Math.max(1,...d.daily.map(x=>x.n));$('#days').innerHTML=d.daily.length?d.daily.map(x=>'<div style="height:'+(x.n/mx*100)+'%" data-t="'+x.d+' · '+x.n+'장"></div>').join(''):'<p class="empty">아직 없어요</p>';
$('#grid').innerHTML=list('어떤 날',d.occasion,1)+list('템플릿',d.template,1)+list('관계',d.relation,1)+list('받는 사람 나이대',d.age,1)+list('어떤 날 × 템플릿',d.occasionTemplate,1)+list('날짜 정하는 방식',d.dateMode,1)+byBand('나이대별 고른 선물',d.giftByAge)+byBand('나이대별 고른 메뉴·장소',d.placeByAge);
$('#upd').textContent='불러온 시각 '+new Date().toLocaleString('ko-KR')}
function show(ok){$('#app').hidden=!ok;$('#login').hidden=ok}
$('#login').onsubmit=e=>{e.preventDefault();KEY=$('#key').value.trim();sessionStorage.setItem('fsk',KEY);$('#err').textContent='';load()};
$('#out').onclick=()=>{sessionStorage.removeItem('fsk');KEY='';show(false)};
$('#csv').onclick=async()=>{const r=await api('/admin/export.csv');if(!r.ok)return;const b=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='feel-special-'+new Date().toISOString().slice(0,10)+'.csv';a.click()};
KEY?load():show(false);
</script></body></html>`;
