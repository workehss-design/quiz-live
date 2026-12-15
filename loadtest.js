// จำลองผู้เล่นพร้อมกัน:  node loadtest.js [URL] [จำนวนคน] [รหัสผู้จัด]
// ตัวอย่าง: node loadtest.js https://quiz-live.onrender.com 270 1234
const BASE = process.argv[2] || 'http://localhost:3000';
const N = +process.argv[3] || 270;
const KEY = process.argv[4] || '1234';
const mod = BASE.startsWith('https') ? require('https') : require('http');
const agent = new mod.Agent({ keepAlive: true, maxSockets: 2000 });

function post(path, body, headers = {}) {
  return new Promise((ok, bad) => {
    const data = JSON.stringify(body);
    const t0 = Date.now();
    const req = mod.request(BASE + path, { method: 'POST', agent, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => ok({ code: res.statusCode, ms: Date.now() - t0, body: b }));
    });
    req.on('error', bad); req.end(data);
  });
}
const host = action => post('/api/host', { action }, { 'X-Key': KEY });

const players = [];
let phaseSeen = {};
function listen(p) {
  return new Promise(ok => {
    const req = mod.get(BASE + '/api/events?role=player&id=' + p.id, { agent }, res => {
      let buf = '';
      res.on('data', c => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!line.startsWith('data: ')) continue;
          const d = JSON.parse(line.slice(6));
          p.s = d.s; p.me = d.me; p.msgs++;
          const k = d.s.phase + d.s.qi;
          if (!p.seen.has(k)) { p.seen.add(k); phaseSeen[k] = (phaseSeen[k] || 0) + 1; p.onPhase && p.onPhase(d.s); }
        }
      });
      ok();
    });
    p.req = req;
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log(`จำลอง ${N} คน -> ${BASE}`);
  await host('clearPlayers');
  let t0 = Date.now();
  const joinMs = [];
  await Promise.all(Array.from({ length: N }, async (_, i) => {
    const p = { id: 'lt' + i + Math.random().toString(36).slice(2, 7), msgs: 0, seen: new Set(), ansMs: null };
    players.push(p);
    await listen(p);
    const r = await post('/api/join', { id: p.id, name: 'ทดสอบ' + (i + 1), av: { c: i % 10, b: i % 6, e: i % 6, m: (i >> 1) % 6, h: i % 8, a: i % 5 } });
    joinMs.push(r.ms);
  }));
  console.log(`เข้าร่วมครบใน ${Date.now() - t0} ms (ช้าสุด ${Math.max(...joinMs)} ms)`);
  await sleep(800);

  const ansTimes = [];
  for (const p of players) p.onPhase = s => {
    if (s.phase === 'answering') {
      setTimeout(async () => {
        const q = s.q, k = q.choices ? q.choices.filter(Boolean).length : 0, rnd = n => Math.floor(Math.random() * n);
        const v = q.type === 'multi' ? [rnd(k)] : q.type === 'order' ? [...Array(q.choices.length).keys()].sort(() => Math.random() - .5) : q.type === 'text' ? 'โตเกียว' : q.type === 'slider' ? q.min + Math.random() * (q.max - q.min) : rnd(k);
        const r = await post('/api/answer', { id: p.id, qi: s.qi, v, x2: Math.random() < .1 });
        ansTimes.push(r.ms);
        if (r.code !== 200) p.ansErr = r.body;
      }, 300 + Math.random() * 3000);
    }
  };

  const NQ = +process.argv[5] || 8;
  for (let q = 0; q < NQ; q++) {
    ansTimes.length = 0;
    t0 = Date.now();
    await host('next'); // -> ready
    while (!players.every(p => p.s && p.s.phase === 'reveal' && p.s.qi === q)) {
      await sleep(100);
      if (Date.now() - t0 > 60000) { console.log('timeout รอเฉลย'); break; }
    }
    const errs = players.filter(p => p.ansErr).length;
    ansTimes.sort((a, b) => a - b);
    console.log(`ข้อ ${q + 1}: ส่งคำตอบ ${ansTimes.length}/${N}, ผิดพลาด ${errs}, เวลาตอบกลับ median ${ansTimes[ansTimes.length >> 1]} ms, p95 ${ansTimes[Math.floor(ansTimes.length * .95)]} ms; ทุกคนเห็นเฉลยภายใน ${Date.now() - t0} ms`);
    const withRank = players.filter(p => p.me && p.me.rank > 0).length;
    console.log(`   ผู้เล่นที่ได้อันดับส่วนตัว: ${withRank}/${N}`);
    if (q === NQ - 1) break;
    await host('next'); // leaderboard
    await sleep(500);
    console.log(`   เห็นกระดานคะแนน: ${phaseSeen['leaderboard' + q] || 0}/${N}`);
    players.forEach(p => p.ansErr = null);
  }
  await host('end'); await sleep(500);
  console.log(`เห็นหน้าผู้ชนะ: ${phaseSeen['final' + (NQ - 1)] || 0}/${N}`);
  const top = players.map(p => p.me).filter(Boolean).sort((a, b) => a.rank - b.rank).slice(0, 3);
  console.log('Top 3:', top.map(m => `${m.rank}.${m.name} ${m.score}`).join(' | '));
  await host('clearPlayers');
  players.forEach(p => p.req.destroy());
  process.exit(0);
})();
