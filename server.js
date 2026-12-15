// Quiz Live - เกมตอบคำถามสดแบบ Kahoot (7 แบบคำถาม, การ์ด x2, เล่นอัตโนมัติ)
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
const READY_MS = 4000;          // โชว์คำถามก่อนให้ตอบ
const AUTO_REVEAL_MS = 8000;    // เล่นอัตโนมัติ: เฉลยค้างไว้กี่ ms
const AUTO_BOARD_MS = 9000;     // เล่นอัตโนมัติ: กระดานคะแนนค้างไว้กี่ ms
const MAX_PLAYERS = 400;
const BOOT = Math.random().toString(36).slice(2, 10); // เปลี่ยนทุกครั้งที่เซิร์ฟเวอร์เริ่มใหม่
const TYPES = ['pick', 'tf', 'multi', 'order', 'text', 'slider', 'poll'];

// ---------- ชุดคำถาม ----------
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
function cleanQ(x) {
  if (!x || typeof x !== 'object') return null;
  const type = TYPES.includes(x.type) ? x.type : 'pick';
  const q = { type, q: str(x.q, 240), time: Math.max(5, Math.min(120, Math.floor(+x.time || 20))), fact: str(x.fact, 160) };
  if (x.x2) q.x2 = 1;
  if (typeof x.img === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(x.img) && x.img.length < 1.6e6) q.img = x.img;
  if (!q.q) return null;
  const four = a => [0, 1, 2, 3].map(i => str((a || [])[i], 90));
  if (type === 'pick' || type === 'poll') {
    q.choices = four(x.choices);
    if (q.choices.filter(Boolean).length < 2) return null;
    if (type === 'pick') { q.correct = [0, 1, 2, 3].includes(+x.correct) && q.choices[+x.correct] ? +x.correct : q.choices.findIndex(Boolean); }
  } else if (type === 'tf') {
    q.choices = ['จริง', 'ไม่จริง', '', '']; q.correct = +x.correct === 1 ? 1 : 0;
  } else if (type === 'multi') {
    q.choices = four(x.choices);
    if (q.choices.filter(Boolean).length < 2) return null;
    q.correct = [...new Set([].concat(x.correct ?? []).map(Number))].filter(i => q.choices[i]).sort();
    if (!q.correct.length) return null;
  } else if (type === 'order') {
    q.items = (x.items || []).map(s => str(s, 90)).filter(Boolean).slice(0, 4);
    if (q.items.length < 3) return null;
  } else if (type === 'text') {
    q.answers = [].concat(x.answers ?? []).flatMap(s => String(s).split(',')).map(s => str(s, 40)).filter(Boolean).slice(0, 10);
    if (!q.answers.length) return null;
    q.show = str(x.show, 60) || q.answers[0];
  } else if (type === 'slider') {
    q.min = +x.min; q.max = +x.max; q.answer = +x.answer; q.unit = str(x.unit, 12);
    if (![q.min, q.max, q.answer].every(isFinite) || q.max <= q.min) return null;
    q.answer = Math.max(q.min, Math.min(q.max, q.answer));
  }
  return q;
}
function cleanQuiz(d) {
  if (!d || !Array.isArray(d.questions)) return null;
  // ไฟล์รุ่นเก่า (มีแต่ choices/correct) ใช้ได้ต่อ: ถือว่าเป็นแบบเลือกตอบ
  const questions = d.questions.slice(0, 100).map(cleanQ).filter(Boolean);
  if (!questions.length) return null;
  return { title: str(d.title, 80) || 'ควิซ', questions };
}
let quiz = { title: 'ควิซ', questions: [] };
for (const f of [QUIZ_FILE, path.join(__dirname, 'sample-quiz.json')]) {
  try { const c = cleanQuiz(JSON.parse(fs.readFileSync(f, 'utf8'))); if (c) { quiz = c; break; } } catch (e) {}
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
let game = { phase: 'lobby', qi: -1, startAt: 0, endAt: 0, readyAt: 0, auto: false };
let players = {};   // id -> {name, av, score, streak, rank, prevRank, last, joinedAt, card}
let answers = {};   // id -> {v, t, x2}
let shown = null;   // ลำดับที่โชว์ของข้อเรียงลำดับ (สลับแล้ว)
let reveal = null;
let board = [], lastLeader = null;
let history = [];
let timer = null, autoTimer = null;
const conns = new Map(); // res -> {role, id}

const curQ = () => quiz.questions[game.qi];
const ranked = () => Object.entries(players).sort((a, b) => b[1].score - a[1].score || a[1].joinedAt - b[1].joinedAt);
function rerank() { ranked().forEach(([, p], i) => { p.prevRank = p.rank || i + 1; p.rank = i + 1; }); }
const shuffle = a => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

// ข้อมูลคำถามที่ส่งออกไป (ไม่มีคำตอบ)
function pubQ(q, forScreen) {
  const o = { type: q.type, q: q.q, time: q.time, x2: !!q.x2 };
  if (q.choices) o.choices = q.choices;
  if (q.type === 'order') o.choices = shown.map(i => q.items[i]);
  if (q.type === 'slider') Object.assign(o, { min: q.min, max: q.max, unit: q.unit });
  if (forScreen && q.img) o.img = q.img; // รูปส่งเฉพาะจอใหญ่
  return o;
}
function publicState(forScreen) {
  const q = curQ();
  const s = {
    phase: game.phase, now: Date.now(), title: quiz.title, auto: game.auto, boot: BOOT,
    qi: game.qi, total: quiz.questions.length,
    readyAt: game.readyAt, startAt: game.startAt, endAt: game.endAt,
    count: Object.keys(players).length, answered: Object.keys(answers).length
  };
  if (q && game.phase !== 'lobby' && game.phase !== 'final') s.q = pubQ(q, forScreen);
  const nq = quiz.questions[game.qi + 1];
  if (game.phase === 'leaderboard' && nq) s.nextX2 = !!nq.x2, s.nextLast = game.qi + 1 === quiz.questions.length - 1;
  if (game.phase === 'reveal' && reveal) Object.assign(s, { rv: reveal });
  if (forScreen && (game.phase === 'leaderboard' || game.phase === 'final')) { s.board = board; s.lead = game.phase === 'leaderboard' ? reveal && reveal.lead : null; }
  if (forScreen && game.phase === 'lobby') s.names = Object.values(players).sort((a, b) => b.joinedAt - a.joinedAt).slice(0, 60).map(p => ({ n: p.name, av: p.av }));
  return s;
}
function personal(id, R) {
  const p = players[id];
  if (!p) return null;
  const o = { name: p.name, av: p.av, score: p.score, rank: p.rank || 0, streak: p.streak, card: p.card, answered: !!answers[id] };
  if (['reveal', 'leaderboard', 'final'].includes(game.phase)) {
    o.last = p.last;
    if (p.rank > 1) { const above = (R || ranked())[p.rank - 2]; if (above) o.behind = { name: above[1].name, gap: above[1].score - p.score }; }
  }
  return o;
}

let pendAll = false, pendScreen = false;
function broadcast(screensOnly) {
  if (screensOnly) { if (pendScreen || pendAll) return; pendScreen = true; setTimeout(flushScreens, 300); return; }
  if (pendAll) return;
  pendAll = true;
  setTimeout(() => {
    pendAll = false; pendScreen = false;
    const pub = JSON.stringify(publicState(false)), scr = JSON.stringify(publicState(true)), R = ranked();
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

// ---------- ตรวจคำตอบ ----------
const norm = s => String(s).normalize('NFC').toLowerCase().replace(/[\s.!?'"]/g, '');
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
  return d[b.length];
}
function textOk(q, v) { const w = norm(v); return q.answers.some(x => { const y = norm(x); return y === w || (y.length >= 4 && lev(y, w) <= (y.length >= 8 ? 2 : 1)); }); }
// คืนค่า 0..1 (null = โหวต ไม่มีถูกผิด)
function frac(q, v) {
  switch (q.type) {
    case 'pick': case 'tf': return v === q.correct ? 1 : 0;
    case 'multi': { const s = new Set(v), hit = q.correct.filter(i => s.has(i)).length, wrong = v.filter(i => !q.correct.includes(i)).length; return Math.max(0, (hit - wrong) / q.correct.length); }
    case 'order': { const seq = v.map(i => shown[i]); return seq.filter((it, k) => it === k).length / q.items.length; }
    case 'text': return textOk(q, v) ? 1 : 0;
    case 'slider': { const r = q.max - q.min, d = Math.abs(v - q.answer); return d <= r * .01 ? 1 : Math.max(0, 1 - d / (r * .2)); }
    case 'poll': return null;
  }
  return 0;
}
// แปลง/ตรวจคำตอบที่ส่งมา
function parseAnswer(q, d) {
  const v = d.v ?? d.c;
  switch (q.type) {
    case 'pick': case 'tf': case 'poll': { const c = +v; return [0, 1, 2, 3].includes(c) && q.choices[c] ? c : undefined; }
    case 'multi': { if (!Array.isArray(v)) return; const a = [...new Set(v.map(Number))].filter(i => q.choices[i]); return a.length ? a : undefined; }
    case 'order': { if (!Array.isArray(v)) return; const a = v.map(Number); return a.length === q.items.length && new Set(a).size === a.length && a.every(i => i >= 0 && i < a.length) ? a : undefined; }
    case 'text': { const s = str(v, 40); return s || undefined; }
    case 'slider': { const n = +v; return isFinite(n) ? Math.max(q.min, Math.min(q.max, n)) : undefined; }
  }
}

// ---------- ผู้เล่นทดสอบ (บอท) ----------
const BOT_NAMES = ['ต้น','ฝน','บอส','มิว','เบลล์','ฟ้า','โอ๊ต','แนน','บีม','อาร์ม','กิ๊ฟ','ตูน','ปาล์ม','น้ำ','เจมส์','ข้าวหอม','มะปราง','กาย','โบ๊ท','ปุ๊ก','แพร','ภูมิ','ไอซ์','จูน','เต้','หมิว','พลอย','ต่อ','นัท','แบม'];
let botTimers = [];
function addBots(n) {
  const taken = new Set(Object.values(players).map(x => x.name));
  let made = 0, i = 0;
  while (made < n && Object.keys(players).length < MAX_PLAYERS) {
    i++;
    const name = BOT_NAMES[i % BOT_NAMES.length] + ' ' + Math.ceil(i / BOT_NAMES.length);
    if (taken.has(name)) continue;
    taken.add(name);
    players['bot_' + Math.random().toString(36).slice(2, 10)] = { name, av: cleanAv(null), score: 0, streak: 0, rank: 0, prevRank: 0, last: null, joinedAt: Date.now() + made, card: true, bot: true, skill: .35 + Math.random() * .55 };
    made++;
  }
  broadcast();
  return made;
}
function removeBots() { for (const id of Object.keys(players)) if (players[id].bot) { delete players[id]; delete answers[id]; } broadcast(); }
function botGuess(q, good) {
  const r = k => Math.floor(Math.random() * k), valid = (q.choices || []).map((c, i) => c ? i : -1).filter(i => i >= 0);
  switch (q.type) {
    case 'pick': case 'tf': return good ? q.correct : valid[r(valid.length)];
    case 'poll': return valid[r(valid.length)];
    case 'multi': return good ? [...q.correct] : [valid[r(valid.length)]];
    case 'order': { const right = q.items.map((_, k) => shown.indexOf(k)); return good ? right : shuffle(right); }
    case 'text': return good ? q.answers[0] : 'ไม่รู้';
    case 'slider': { const s = (q.max - q.min) * (good ? .05 : .35); return Math.round(Math.max(q.min, Math.min(q.max, q.answer + (Math.random() * 2 - 1) * s))); }
  }
}
function botsAnswer() {
  botTimers.forEach(clearTimeout); botTimers = [];
  const q = curQ(), T = q.time * 1000, qi = game.qi;
  for (const [id, p] of Object.entries(players)) {
    if (!p.bot || Math.random() < .04) continue;
    const delay = 600 + Math.pow(Math.random(), 1.6) * T * .9;
    botTimers.push(setTimeout(() => {
      if (game.phase !== 'answering' || game.qi !== qi || answers[id] || !players[id]) return;
      const x2 = p.card && q.type !== 'poll' && Math.random() < .12;
      answers[id] = { v: botGuess(q, Math.random() < p.skill), t: Math.max(0, Date.now() - game.startAt), x2 };
      if (x2) p.card = false;
      afterAnswer();
    }, delay));
  }
}
function afterAnswer() {
  if (Object.keys(answers).length >= Object.keys(players).length) setTimer(400, doReveal);
  else broadcast(true);
}

// ---------- จังหวะเกม ----------
function setTimer(ms, fn) { clearTimeout(timer); timer = setTimeout(fn, ms); }
function setAuto(ms, fn) { clearTimeout(autoTimer); autoTimer = game.auto ? setTimeout(fn, ms) : null; }

function startQuestion(i) {
  const q = quiz.questions[i];
  if (!q) return showFinal();
  clearTimeout(autoTimer);
  game.qi = i; answers = {}; reveal = null;
  shown = q.type === 'order' ? (() => { let s; do s = shuffle(q.items.map((_, k) => k)); while (s.every((v, k) => v === k)); return s; })() : null;
  game.readyAt = Date.now();
  game.startAt = game.readyAt + READY_MS;
  game.endAt = game.startAt + q.time * 1000;
  game.phase = 'ready';
  setTimer(READY_MS, () => { game.phase = 'answering'; broadcast(); botsAnswer(); setTimer(q.time * 1000 + 300, doReveal); });
  broadcast();
}

function doReveal() {
  if (game.phase !== 'answering' && game.phase !== 'ready') return;
  clearTimeout(timer); botTimers.forEach(clearTimeout); botTimers = [];
  const q = curQ(), T = q.time * 1000, poll = q.type === 'poll';
  const counts = [0, 0, 0, 0], texts = {}, guesses = [];
  let fast = null, closest = null, right = 0, n = 0, full = 0;
  const leaderBefore = ranked()[0];
  const row = { qi: game.qi, q: q.q, type: q.type, res: {} };
  for (const [id, p] of Object.entries(players)) {
    const a = answers[id];
    let f = null, pts = 0, ok = false;
    if (a) {
      n++;
      if (q.choices && typeof a.v === 'number') counts[a.v]++;
      if (q.type === 'multi') a.v.forEach(i => counts[i]++);
      if (q.type === 'text') { const k = str(a.v, 40); texts[k] = (texts[k] || 0) + 1; }
      if (q.type === 'slider') guesses.push(a.v);
      f = frac(q, a.v);
      if (f !== null) {
        ok = q.type === 'slider' ? f >= .95 : f >= 1;
        if (f > 0) {
          pts = Math.round(1000 * (1 - Math.min(1, a.t / T) / 2) * f);
          if (ok) { p.streak++; pts += Math.min(p.streak - 1, 5) * 100; }
          if (q.x2) pts *= 2;
          if (a.x2) pts *= 2;
        }
        if (!ok) p.streak = 0;
        if (ok) { right++; if (!fast || a.t < fast.t) fast = { name: p.name, av: p.av, t: a.t }; }
        if (q.type === 'order' && f >= 1) full++;
        if (q.type === 'slider' && (!closest || Math.abs(a.v - q.answer) < Math.abs(closest.v - q.answer) || (Math.abs(a.v - q.answer) === Math.abs(closest.v - q.answer) && a.t < closest.t))) closest = { name: p.name, av: p.av, v: a.v, t: a.t };
      }
    } else if (!poll) p.streak = 0;
    p.score += pts;
    p.last = { ok, pts, f, poll, x2: !!(a && a.x2), none: !a, v: a ? a.v : null, t: a ? a.t : null };
    row.res[id] = { ok, pts, none: !a, v: a ? (Array.isArray(a.v) ? a.v.join('-') : a.v) : '' };
  }
  history[game.qi] = row;
  rerank();
  const top = ranked()[0];
  const rv = { type: q.type, fact: q.fact || '', fast, right, n, count: Object.keys(players).length, x2: !!q.x2 };
  if (q.choices) rv.counts = counts;
  if (q.type === 'pick' || q.type === 'tf') rv.correct = q.correct;
  if (q.type === 'multi') rv.correct = q.correct;
  if (q.type === 'poll') { const m = Math.max(...counts); rv.top = m > 0 ? counts.indexOf(m) : -1; }
  if (q.type === 'order') { rv.items = q.items; rv.full = full; }
  if (q.type === 'text') { rv.show = q.show; rv.top = Object.entries(texts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, c]) => ({ t, c, ok: textOk(q, t) })); }
  if (q.type === 'slider') {
    rv.answer = q.answer; rv.min = q.min; rv.max = q.max; rv.unit = q.unit; rv.closest = closest;
    rv.avg = guesses.length ? Math.round(guesses.reduce((a, b) => a + b, 0) / guesses.length * 10) / 10 : null;
    const bins = Array(20).fill(0); for (const g of guesses) bins[Math.min(19, Math.floor((g - q.min) / (q.max - q.min) * 20))]++; rv.bins = bins;
  }
  rv.lead = top && leaderBefore && top[0] !== leaderBefore[0] && top[1].score > 0 ? { name: top[1].name, av: top[1].av } : null;
  reveal = rv;
  game.phase = 'reveal';
  broadcast();
  setAuto(AUTO_REVEAL_MS, () => next());
}

function showBoard() {
  board = ranked().map(([, p]) => ({ name: p.name, av: p.av, score: p.score, rank: p.rank, prev: p.prevRank, streak: p.streak, gain: p.last && p.last.pts || 0, x2: !!(p.last && p.last.x2) }));
  game.phase = 'leaderboard';
  broadcast();
  setAuto(AUTO_BOARD_MS, () => next());
}
function showFinal() {
  clearTimeout(timer); clearTimeout(autoTimer);
  board = ranked().map(([, p]) => ({ name: p.name, av: p.av, score: p.score, rank: p.rank }));
  game.phase = 'final';
  broadcast();
}
function next() {
  switch (game.phase) {
    case 'lobby': if (!quiz.questions.length) return 'ยังไม่มีคำถาม'; if (!Object.keys(players).length) return 'ยังไม่มีผู้เล่น'; rerank(); startQuestion(0); break;
    case 'ready': case 'answering': doReveal(); break;
    case 'reveal': game.qi + 1 < quiz.questions.length ? showBoard() : showFinal(); break;
    case 'leaderboard': game.qi + 1 < quiz.questions.length ? startQuestion(game.qi + 1) : showFinal(); break;
  }
  return null;
}
function toLobby(keepPlayers) {
  clearTimeout(timer); clearTimeout(autoTimer); botTimers.forEach(clearTimeout);
  if (keepPlayers) for (const pl of Object.values(players)) Object.assign(pl, { score: 0, streak: 0, rank: 0, prevRank: 0, last: null, card: true });
  else players = {};
  answers = {}; reveal = null; board = []; history = [];
  game = { phase: 'lobby', qi: -1, startAt: 0, endAt: 0, readyAt: 0, auto: game.auto };
  broadcast();
}

// ---------- HTTP ----------
function body(req, max = 4000) {
  return new Promise(r => {
    let b = '', big = false;
    req.on('data', c => { if (b.length < max) b += c; else big = true; });
    req.on('end', () => { if (big) return r(null); try { r(JSON.parse(b)); } catch (e) { r(null); } });
  });
}
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
const csvCell = v => { const s = String(v ?? '').replace(/^([=+\-@])/, "'$1"); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const isHost = (req, u) => (req.headers['x-key'] || u.searchParams.get('key')) === ADMIN_KEY;
function uniqueName(name, selfId) {
  const taken = new Set(Object.entries(players).filter(([k]) => k !== selfId).map(([, x]) => x.name));
  if (!taken.has(name)) return name;
  let n = 2; while (taken.has(`${name} ${n}`)) n++; return `${name} ${n}`;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (p === '/healthz' || p === '/health') { res.writeHead(200); return res.end('ok'); }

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
    const name = str(d.name, 16);
    if (!name) return json(res, 400, { error: 'กรุณาใส่ชื่อ' });
    const pl = players[d.id];
    if (pl) {
      if (pl.name !== name && game.phase === 'lobby') pl.name = uniqueName(name, d.id);
      if (d.av) pl.av = cleanAv(d.av);
      broadcast();
      return json(res, 200, { ok: true, name: pl.name });
    }
    if (Object.keys(players).length >= MAX_PLAYERS) return json(res, 409, { error: 'ห้องเต็มแล้ว' });
    players[d.id] = { name: uniqueName(name), av: cleanAv(d.av), score: 0, streak: 0, rank: 0, prevRank: 0, last: null, joinedAt: Date.now(), card: true };
    if (game.phase !== 'lobby') rerank();
    broadcast();
    return json(res, 200, { ok: true, name: players[d.id].name });
  }

  if (p === '/api/answer' && req.method === 'POST') {
    const now = Date.now();
    const d = await body(req, 2000);
    if (!d || !players[d.id]) return json(res, 400, { error: 'ยังไม่ได้เข้าร่วม' });
    if (game.phase !== 'answering' || now > game.endAt + 300) return json(res, 409, { error: 'หมดเวลาแล้ว' });
    if (answers[d.id]) return json(res, 409, { error: 'ตอบไปแล้ว' });
    if (d.qi !== game.qi) return json(res, 409, { error: 'ข้อไม่ตรง' });
    const q = curQ(), v = parseAnswer(q, d);
    if (v === undefined) return json(res, 400, { error: 'คำตอบไม่ถูกต้อง' });
    const pl = players[d.id], x2 = !!d.x2 && pl.card && q.type !== 'poll';
    if (x2) pl.card = false;
    answers[d.id] = { v, t: Math.max(0, now - game.startAt), x2 };
    json(res, 200, { ok: true, x2 });
    afterAnswer();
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
    const raw = await body(req, 40e6);
    const q = cleanQuiz(raw);
    if (!q) return json(res, 400, { error: 'ข้อมูลคำถามไม่ถูกต้อง' });
    const dropped = raw.questions.length - q.questions.length;
    quiz = q;
    fs.writeFile(QUIZ_FILE, JSON.stringify(quiz), () => {});
    if (game.phase === 'final') toLobby(true); else broadcast();
    return json(res, 200, { ok: true, count: quiz.questions.length, dropped });
  }
  if (p === '/api/host' && req.method === 'POST') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    const d = await body(req) || {};
    if (d.action === 'next') { const e = next(); if (e) return json(res, 409, { error: e }); }
    else if (d.action === 'end') showFinal();
    else if (d.action === 'auto') {
      game.auto = !!d.on; broadcast();
      if (game.auto && game.phase === 'reveal') setAuto(AUTO_REVEAL_MS, () => next());
      if (game.auto && game.phase === 'leaderboard') setAuto(AUTO_BOARD_MS, () => next());
      if (!game.auto) clearTimeout(autoTimer);
    }
    else if (d.action === 'bots') {
      if (game.phase !== 'lobby') return json(res, 409, { error: 'เพิ่มผู้เล่นทดสอบได้เฉพาะตอนอยู่ห้องรอ' });
      return json(res, 200, { ok: true, added: addBots(Math.max(1, Math.min(400, Math.floor(+d.n || 250)))) });
    }
    else if (d.action === 'removeBots') removeBots();
    else if (d.action === 'restart') toLobby(true);
    else if (d.action === 'clearPlayers') {
      if (game.phase !== 'lobby' && game.phase !== 'final') return json(res, 409, { error: 'ทำได้เฉพาะตอนอยู่ห้องรอ' });
      toLobby(false);
    }
    return json(res, 200, { ok: true, phase: game.phase, auto: game.auto });
  }
  // ---- สำรอง/กู้คืนเกม (กันเซิร์ฟเวอร์ฟรีรีสตาร์ตกลางงาน) ----
  if (p === '/api/backup') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    const slim = { title: quiz.title, questions: quiz.questions.map(q => { const c = { ...q }; delete c.img; return c; }) };
    return json(res, 200, { at: Date.now(), boot: BOOT, quiz: slim, game: { phase: game.phase, qi: game.qi, auto: game.auto },
      players: Object.entries(players).map(([id, x]) => ({ id, name: x.name, av: x.av, score: x.score, streak: x.streak, card: x.card, joinedAt: x.joinedAt, bot: !!x.bot, skill: x.skill })), history });
  }
  if (p === '/api/restore' && req.method === 'POST') {
    if (!isHost(req, u)) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
    const d = await body(req, 8e6);
    if (!d || d.boot === BOOT || !Array.isArray(d.players)) return json(res, 409, { error: 'ไม่ต้องกู้คืน' });
    if (game.phase !== 'lobby' || Object.values(players).some(x => x.score > 0)) return json(res, 409, { error: 'เกมกำลังดำเนินอยู่ ไม่กู้คืนทับ' });
    const qz = cleanQuiz(d.quiz);
    if (qz && (/\(ตัวอย่าง\)/.test(quiz.title) || quiz.questions.length !== qz.questions.length)) quiz = qz;
    for (const b of d.players.slice(0, MAX_PLAYERS)) {
      if (typeof b.id !== 'string' || b.id.length > 20) continue;
      const cur = players[b.id];
      players[b.id] = { name: cur ? cur.name : uniqueName(str(b.name, 16) || 'ผู้เล่น', b.id), av: cleanAv(b.av), score: Math.max(0, Math.floor(+b.score || 0)), streak: Math.max(0, Math.floor(+b.streak || 0)), rank: 0, prevRank: 0, last: null, joinedAt: +b.joinedAt || Date.now(), card: b.card !== false, bot: !!b.bot, skill: +b.skill || .5 };
    }
    history = Array.isArray(d.history) ? d.history.slice(0, 100) : [];
    rerank();
    const g = d.game || {}, qi = Math.max(-1, Math.min(quiz.questions.length - 1, Math.floor(+g.qi)));
    game.auto = false;
    if (g.phase === 'final') showFinal();
    else if (qi >= 0) { game.qi = qi; showBoard(); } // กลับมาที่กระดานคะแนน แล้วผู้จัดกดข้อต่อไปได้เลย
    else broadcast();
    return json(res, 200, { ok: true, players: Object.keys(players).length, qi: game.qi });
  }

  if (p === '/api/results.csv') {
    if (!isHost(req, u)) { res.writeHead(403); return res.end('wrong key'); }
    const head = ['อันดับ', 'ชื่อ', 'คะแนนรวม', 'ตอบถูก (ข้อ)'];
    history.forEach((h, i) => head.push(`ข้อ ${i + 1}`));
    const rows = [head];
    for (const [id, pl] of ranked()) {
      const r = [pl.rank, pl.name, pl.score, history.filter(h => h && h.res[id] && h.res[id].ok).length];
      history.forEach(h => { const x = h && h.res[id]; r.push(!x ? '-' : x.none ? 'ไม่ตอบ' : h.type === 'poll' ? `โหวต ${+x.v + 1}` : x.ok ? `ถูก +${x.pts}` : x.pts ? `บางส่วน +${x.pts}` : 'ผิด'); });
      rows.push(r);
    }
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="quiz-results.csv"' });
    return res.end('﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'));
  }
  if (p === '/api/info') {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}/`);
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
