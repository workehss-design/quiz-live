// Quiz Live - เกมตอบคำถามแบบ Kahoot
// รัน: node server.js   (Node.js 18+, ไม่ต้อง npm install)
// ตั้งค่า: PORT (3000), ADMIN_KEY (รหัสผู้จัด ค่าเริ่มต้น 1234)
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || '1234';
const PUB = path.join(__dirname, 'public');
const QUIZ_FILE = path.join(__dirname, 'quiz.json');
const READY_MS = 4000;      // โชว์คำถามก่อนให้ตอบ
const MAX_PLAYERS = 400;

// ---------- ชุดคำถาม ----------
let quiz = { title: 'ควิซสนุกท้ายปี', questions: [] };
try { quiz = JSON.parse(fs.readFileSync(QUIZ_FILE, 'utf8')); } catch (e) {
  try { quiz = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample-quiz.json'), 'utf8')); } catch (e2) {}
}
function cleanQuiz(q) {
  if (!q || !Array.isArray(q.questions)) return null;
  return {
    title: String(q.title || 'ควิซ').slice(0, 80),
    questions: q.questions.slice(0, 100).map(x => ({
      q: String(x.q || '').slice(0, 240),
      choices: [0, 1, 2, 3].map(i => String((x.choices || [])[i] || '').slice(0, 90)),
      correct: [0, 1, 2, 3].includes(+x.correct) ? +x.correct : 0,
      time: Math.max(5, Math.min(120, Math.floor(+x.time || 20))),
      fact: String(x.fact || '').slice(0, 160),
      img: typeof x.img === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(x.img) && x.img.length < 1.6e6 ? x.img : ''
    })).filter(x => x.q && x.choices.filter(Boolean).length >= 2)
  };
}

// ---------- ตัวละคร ----------
const AV_N = { c: 10, b: 6, e: 6, m: 6, h: 8, a: 5 };
function cleanAv(a) {
  const o = {};
  for (const k in AV_N) { const v = Math.floor(+((a || {})[k])); o[k] = v >= 0 && v < AV_N[k] ? v : Math.floor(Math.random() * AV_N[k]); }
  return o;
}

// ---------- สถานะเกม ----------
// phase: lobby | ready | answering | reveal | leaderboard | final
let game = { phase: 'lobby', qi: -1, startAt: 0, endAt: 0, readyAt: 0 };
let players = {};   // id -> {name, score, streak, rank, prevRank, last, joinedAt}
let answers = {};   // id -> {c, t}
let reveal = null;  // {counts, correct}
let board = [];     // top list ตอน leaderboard
let history = [];   // ผลรายข้อ เก็บไว้ทำ CSV
let timer = null;

const conns = new Map(); // res -> {role, id}

function curQ() { return quiz.questions[game.qi]; }
function ranked() {
  return Object.entries(players).sort((a, b) => b[1].score - a[1].score || a[1].joinedAt - b[1].joinedAt);
}
function rerank() {
  ranked().forEach(([id, p], i) => { p.prevRank = p.rank || i + 1; p.rank = i + 1; });
}

function publicState(forScreen) {
  const q = curQ();
  const s = {
    phase: game.phase, now: Date.now(), title: quiz.title,
    qi: game.qi, total: quiz.questions.length,
    readyAt: game.readyAt, startAt: game.startAt, endAt: game.endAt,
    count: Object.keys(players).length,
    answered: Object.keys(answers).length
  };
  if (q && game.phase !== 'lobby' && game.phase !== 'final') {
    s.q = { q: q.q, choices: q.choices, time: q.time };
    if (forScreen && q.img) s.q.img = q.img; // รูปส่งเฉพาะจอใหญ่ ไม่ส่งไปมือถือ
  }
  if (game.phase === 'reveal' && reveal) { s.counts = reveal.counts; s.correct = reveal.correct; s.fast = reveal.fast; s.right = reveal.right; s.n = reveal.n; s.fact = reveal.fact; }
  if (forScreen && (game.phase === 'leaderboard' || game.phase === 'final')) s.board = board;
  if (forScreen && game.phase === 'lobby') {
    s.names = Object.values(players).sort((a, b) => b.joinedAt - a.joinedAt).slice(0, 60).map(p => ({ n: p.name, av: p.av }));
  }
  return s;
}

function personal(id, R) {
  const p = players[id];
  if (!p) return null;
  const o = { name: p.name, av: p.av, score: p.score, rank: p.rank || 0, streak: p.streak, answered: !!answers[id] };
  if (game.phase === 'reveal' || game.phase === 'leaderboard' || game.phase === 'final') {
    o.last = p.last;
    if (p.rank > 1) {
      const above = (R || ranked())[p.rank - 2];
      if (above) o.behind = { name: above[1].name, gap: above[1].score - p.score };
    }
  }
  return o;
}

// ส่งข้อมูลให้ทุกคน (ผู้เล่นได้ข้อมูลส่วนตัวด้วย)
let pendAll = false, pendScreen = false;
function broadcast(screensOnly) {
  if (screensOnly) { if (pendScreen || pendAll) return; pendScreen = true; setTimeout(flushScreens, 300); return; }
  if (pendAll) return;
  pendAll = true;
  setTimeout(() => {
    pendAll = false; pendScreen = false;
    const pub = JSON.stringify(publicState(false));
    const scr = JSON.stringify(publicState(true));
    const R = ranked();
    for (const [res, c] of conns) {
      if (c.role === 'player') res.write(`data: {"s":${pub},"me":${JSON.stringify(personal(c.id, R))}}\n\n`);
      else res.write(`data: {"s":${scr}}\n\n`);
    }
  }, 60);
}
function flushScreens() {
  pendScreen = false;
  const scr = JSON.stringify(publicState(true));
  for (const [res, c] of conns) if (c.role !== 'player') res.write(`data: {"s":${scr}}\n\n`);
}
setInterval(() => { for (const res of conns.keys()) res.write(': ping\n\n'); }, 20000);

// ---------- ผู้เล่นทดสอบ (บอท) ----------
const BOT_NAMES = ['ต้น','ฝน','บอส','มิว','เบลล์','ฟ้า','โอ๊ต','แนน','บีม','อาร์ม','กิ๊ฟ','ตูน','ปาล์ม','น้ำ','เจมส์','ข้าวหอม','มะปราง','กาย','โบ๊ท','ปุ๊ก','แพร','ภูมิ','ไอซ์','จูน','เต้','หมิว','พลอย','ต่อ','นัท','แบม'];
let botTimers = [];
function addBots(n) {
  const taken = new Set(Object.values(players).map(x => x.name));
  let made = 0, i = 0;
  while (made < n && Object.keys(players).length < MAX_PLAYERS) {
    i++;
    let name = BOT_NAMES[i % BOT_NAMES.length] + ' ' + Math.ceil(i / BOT_NAMES.length);
    if (taken.has(name)) continue;
    taken.add(name);
    const id = 'bot_' + Math.random().toString(36).slice(2, 10);
    players[id] = { name, av: cleanAv(null), score: 0, streak: 0, rank: 0, prevRank: 0, last: null, joinedAt: Date.now() + made, bot: true, skill: .35 + Math.random() * .55 };
    made++;
  }
  broadcast();
  return made;
}
function removeBots() {
  for (const id of Object.keys(players)) if (players[id].bot) { delete players[id]; delete answers[id]; }
  broadcast();
}
function botsAnswer() {
  botTimers.forEach(clearTimeout); botTimers = [];
  const q = curQ(), T = q.time * 1000, qi = game.qi;
  const valid = q.choices.map((c, i) => c ? i : -1).filter(i => i >= 0);
  for (const [id, p] of Object.entries(players)) {
    if (!p.bot || Math.random() < .04) continue; // บางตัวไม่ทันตอบ
    const delay = 600 + Math.pow(Math.random(), 1.6) * T * .9;
    botTimers.push(setTimeout(() => {
      if (game.phase !== 'answering' || game.qi !== qi || answers[id] || !players[id]) return;
      const c = Math.random() < p.skill ? q.correct : valid[Math.floor(Math.random() * valid.length)];
      answers[id] = { c, t: Math.max(0, Date.now() - game.startAt) };
      if (Object.keys(answers).length >= Object.keys(players).length) setTimer(400, doReveal);
      else broadcast(true);
    }, delay));
  }
}

// ---------- จังหวะเกม ----------
function setTimer(ms, fn) { clearTimeout(timer); timer = setTimeout(fn, ms); }

function startQuestion(i) {
  const q = quiz.questions[i];
  if (!q) return showFinal();
  game.qi = i; answers = {}; reveal = null;
  game.readyAt = Date.now();
  game.startAt = game.readyAt + READY_MS;
  game.endAt = game.startAt + q.time * 1000;
  game.phase = 'ready';
  setTimer(READY_MS, () => { game.phase = 'answering'; broadcast(); botsAnswer(); setTimer(q.time * 1000 + 300, doReveal); });
  broadcast();
}

function doReveal() {
  if (game.phase !== 'answering' && game.phase !== 'ready') return;
  clearTimeout(timer);
  const q = curQ();
  const counts = [0, 0, 0, 0];
  const T = q.time * 1000;
  const row = { qi: game.qi, q: q.q, correct: q.choices[q.correct], res: {} };
  let fast = null, right = 0, n = 0;
  for (const [id, p] of Object.entries(players)) {
    const a = answers[id];
    if (a) { counts[a.c]++; n++; }
    if (a && a.c === q.correct) { right++; if (!fast || a.t < fast.t) fast = { name: p.name, av: p.av, t: a.t }; }
    if (a && a.c === q.correct) {
      p.streak++;
      const base = Math.round(1000 * (1 - Math.min(1, a.t / T) / 2));
      const bonus = Math.min(p.streak - 1, 5) * 100;
      p.score += base + bonus;
      p.last = { ok: true, pts: base + bonus, bonus, c: a.c, t: a.t };
    } else {
      p.streak = 0;
      p.last = { ok: false, pts: 0, c: a ? a.c : -1, t: a ? a.t : null };
    }
    row.res[id] = { c: a ? a.c : -1, ok: p.last.ok, pts: p.last.pts, t: a ? a.t : '' };
  }
  history[game.qi] = row;
  rerank();
  reveal = { counts, correct: q.correct, fast, right, n, fact: q.fact || '' };
  game.phase = 'reveal';
  broadcast();
}

function showBoard() {
  board = ranked().map(([id, p]) => ({ name: p.name, av: p.av, score: p.score, rank: p.rank, prev: p.prevRank, streak: p.streak, gain: p.last && p.last.pts || 0 }));
  game.phase = 'leaderboard';
  broadcast();
}
function showFinal() {
  clearTimeout(timer);
  board = ranked().map(([id, p]) => ({ name: p.name, av: p.av, score: p.score, rank: p.rank }));
  game.phase = 'final';
  broadcast();
}

function next() {
  switch (game.phase) {
    case 'lobby': if (!quiz.questions.length) return 'ยังไม่มีคำถาม'; rerank(); startQuestion(0); break;
    case 'ready': case 'answering': doReveal(); break;
    case 'reveal': showBoard(); break;
    case 'leaderboard': game.qi + 1 < quiz.questions.length ? startQuestion(game.qi + 1) : showFinal(); break;
    case 'final': break;
  }
  return null;
}

// ---------- HTTP ----------
function body(req, max = 4000) {
  return new Promise(r => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > max) req.destroy(); });
    req.on('end', () => { try { r(JSON.parse(b)); } catch (e) { r(null); } });
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const isHost = (req, u) => (req.headers['x-key'] || u.searchParams.get('key')) === ADMIN_KEY;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const role = ['player', 'screen', 'host'].includes(u.searchParams.get('role')) ? u.searchParams.get('role') : 'screen';
    const id = String(u.searchParams.get('id') || '').slice(0, 20);
    conns.set(res, { role, id });
    if (role === 'player') res.write(`data: {"s":${JSON.stringify(publicState(false))},"me":${JSON.stringify(personal(id))}}\n\n`);
    else res.write(`data: {"s":${JSON.stringify(publicState(true))}}\n\n`);
    req.on('close', () => conns.delete(res));
    return;
  }

  if (p === '/api/join' && req.method === 'POST') {
    const d = await body(req);
    if (!d || typeof d.id !== 'string' || !d.id || d.id.length > 20) return json(res, 400, { error: 'bad' });
    let name = String(d.name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!name) return json(res, 400, { error: 'กรุณาใส่ชื่อ' });
    if (players[d.id]) {
      if (players[d.id].name !== name && game.phase === 'lobby') {
        const taken = new Set(Object.entries(players).filter(([k]) => k !== d.id).map(([, x]) => x.name));
        if (taken.has(name)) { let n = 2; while (taken.has(`${name} ${n}`)) n++; name = `${name} ${n}`; }
        players[d.id].name = name;
      }
      if (d.av) players[d.id].av = cleanAv(d.av);
      broadcast();
      broadcast(true);
      return json(res, 200, { ok: true, name: players[d.id].name });
    }
    if (Object.keys(players).length >= MAX_PLAYERS) return json(res, 409, { error: 'ห้องเต็มแล้ว' });
    const taken = new Set(Object.values(players).map(x => x.name));
    if (taken.has(name)) { let n = 2; while (taken.has(`${name} ${n}`)) n++; name = `${name} ${n}`; }
    players[d.id] = { name, av: cleanAv(d.av), score: 0, streak: 0, rank: 0, prevRank: 0, last: null, joinedAt: Date.now() };
    if (game.phase !== 'lobby') rerank();
    broadcast(true);
    return json(res, 200, { ok: true, name });
  }

  if (p === '/api/answer' && req.method === 'POST') {
    const now = Date.now();
    const d = await body(req);
    if (!d || !players[d.id]) return json(res, 400, { error: 'ยังไม่ได้เข้าร่วม' });
    if (game.phase !== 'answering' || now > game.endAt + 300) return json(res, 409, { error: 'หมดเวลาแล้ว' });
    if (answers[d.id]) return json(res, 409, { error: 'ตอบไปแล้ว' });
    if (d.qi !== game.qi) return json(res, 409, { error: 'ข้อไม่ตรง' });
    const c = +d.c;
    if (![0, 1, 2, 3].includes(c) || !curQ().choices[c]) return json(res, 400, { error: 'bad' });
    answers[d.id] = { c, t: Math.max(0, now - game.startAt) };
    json(res, 200, { ok: true });
    if (Object.keys(answers).length >= Object.keys(players).length) setTimer(400, doReveal);
    else broadcast(true);
    return;
  }

  // ---- ผู้จัด ----
  if (p === '/api/host/check') return json(res, isHost(req, u) ? 200 : 403, {});
  if (p === '/api/quiz' && req.method === 'GET') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    return json(res, 200, quiz);
  }
  if (p === '/api/quiz' && req.method === 'POST') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    if (game.phase !== 'lobby' && game.phase !== 'final') return json(res, 409, { error: 'แก้คำถามระหว่างเล่นไม่ได้' });
    const q = cleanQuiz(await body(req, 40e6));
    if (!q) return json(res, 400, { error: 'ข้อมูลคำถามไม่ถูกต้อง' });
    quiz = q;
    fs.writeFile(QUIZ_FILE, JSON.stringify(quiz), () => {});
    broadcast();
    return json(res, 200, { ok: true, count: quiz.questions.length });
  }
  if (p === '/api/host' && req.method === 'POST') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    const d = await body(req) || {};
    if (d.action === 'next') { const e = next(); if (e) return json(res, 409, { error: e }); }
    else if (d.action === 'end') showFinal();
    else if (d.action === 'bots') {
      if (game.phase !== 'lobby') return json(res, 409, { error: 'เพิ่มผู้เล่นทดสอบได้เฉพาะตอนอยู่ห้องรอ' });
      const n = addBots(Math.max(1, Math.min(400, Math.floor(+d.n || 250))));
      return json(res, 200, { ok: true, added: n });
    }
    else if (d.action === 'removeBots') removeBots();
    else if (d.action === 'restart') {
      clearTimeout(timer);
      for (const pl of Object.values(players)) Object.assign(pl, { score: 0, streak: 0, rank: 0, prevRank: 0, last: null });
      answers = {}; reveal = null; board = []; history = [];
      game = { phase: 'lobby', qi: -1, startAt: 0, endAt: 0, readyAt: 0 };
      broadcast();
    } else if (d.action === 'clearPlayers') {
      if (game.phase !== 'lobby' && game.phase !== 'final') return json(res, 409, { error: 'ทำได้เฉพาะตอนอยู่ห้องรอ' });
      players = {}; answers = {}; history = []; board = [];
      game = { phase: 'lobby', qi: -1, startAt: 0, endAt: 0, readyAt: 0 };
      broadcast();
    }
    return json(res, 200, { ok: true, phase: game.phase });
  }
  if (p === '/api/results.csv') {
    if (!isHost(req, u)) { res.writeHead(403); return res.end('wrong key'); }
    const head = ['อันดับ', 'ชื่อ', 'คะแนนรวม', 'ตอบถูก'];
    history.forEach((h, i) => head.push(`ข้อ ${i + 1}`));
    const rows = [head];
    for (const [id, pl] of ranked()) {
      const r = [pl.rank, pl.name, pl.score, history.filter(h => h && h.res[id] && h.res[id].ok).length];
      history.forEach(h => { const x = h && h.res[id]; r.push(x ? (x.ok ? `ถูก +${x.pts}` : x.c < 0 ? 'ไม่ตอบ' : 'ผิด') : '-'); });
      rows.push(r);
    }
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="quiz-results.csv"' });
    return res.end('﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'));
  }
  if (p === '/api/info') {
    const ips = Object.values(os.networkInterfaces()).flat()
      .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}/`);
    return json(res, 200, { urls: ips });
  }

  const files = { '/': 'index.html', '/screen': 'screen.html', '/host': 'host.html', '/avatar.js': 'avatar.js' };
  const file = files[p];
  if (!file) { res.writeHead(404); return res.end('not found'); }
  fs.readFile(path.join(PUB, file), (err, buf) => {
    if (err) { res.writeHead(500); return res.end('error'); }
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}).listen(PORT, () => {
  console.log('\n  Quiz Live พร้อมแล้ว!');
  for (const i of Object.values(os.networkInterfaces()).flat())
    if (i && i.family === 'IPv4' && !i.internal) {
      console.log(`  จอใหญ่:  http://${i.address}:${PORT}/screen`);
      console.log(`  ผู้จัด:   http://${i.address}:${PORT}/host`);
    }
  console.log(`  รหัสผู้จัด: ${ADMIN_KEY}\n`);
});
