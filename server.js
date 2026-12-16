
// ================= BINGO ITD: 75-ball bingo for 250+ phones =================
const http = require('http'), crypto = require('crypto'), os = require('os'), fs = require('fs'), path = require('path');

const { THEMES, lab } = require('./public/themes.js');
const LINES = [];
for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map(c => r * 5 + c));
for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map(r => r * 5 + c));
LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
const ALL = [...Array(25).keys()];
// patterns: either "lines" (need k complete lines) or a fixed set of cells
const PATTERNS = {
  line: { name: 'แถวเดียว', hint: 'แนวนอน แนวตั้ง หรือแนวทแยง 1 แถว', lines: 1 },
  two: { name: '2 แถว', hint: 'แถวไหนก็ได้ 2 แถว', lines: 2 },
  corners: { name: '4 มุม', hint: 'ครบ 4 มุมของการ์ด', cells: [0, 4, 20, 24] },
  x: { name: 'ตัว X', hint: 'ทแยงทั้ง 2 เส้น', cells: [...new Set([...LINES[10], ...LINES[11]])] },
  plus: { name: 'เครื่องหมาย +', hint: 'แถวกลาง + แนวตั้งกลาง', cells: [...new Set([...LINES[2], ...LINES[7]])] },
  frame: { name: 'กรอบรูป', hint: 'ขอบรอบนอกครบทั้งกรอบ', cells: ALL.filter(i => i < 5 || i > 19 || i % 5 === 0 || i % 5 === 4) },
  full: { name: 'เต็มแผ่น', hint: 'ครบทุกช่องบนการ์ด', cells: ALL },
};
const PAIRS = []; for (let a = 0; a < LINES.length; a++) for (let b = a + 1; b < LINES.length; b++) PAIRS.push([...new Set([...LINES[a], ...LINES[b]])]);
const BOT_NAMES = ['ไข่ต้ม', 'ก้อนเมฆ', 'ส้มโอ', 'ชาเย็น', 'ข้าวปั้น', 'มะม่วง', 'ปลาทู', 'ขนมครก', 'ลูกชิ้น', 'แตงโม', 'กะทิ', 'บัวลอย', 'ทองหยิบ', 'ฝอยทอง', 'มะพร้าว', 'ขนุน', 'น้ำแข็ง', 'ถั่วงอก', 'ข้าวเหนียว', 'เจ้าตูบ'];
const rnd = n => crypto.randomInt(n);

class Bingo {
  constructor(toPhone, toHost) {
    this.toPhone = toPhone; this.toHost = toHost;
    this.players = new Map(); this.next = 1; this.ver = 0; this.dirty = true; this.bots = 0;
    this.title = 'BINGO งานเลี้ยงปีใหม่'; this.theme = 'num'; this.mode = 'manual'; // manual = ผู้เล่นแตะการ์ดเอง
    this.newGame();
    setInterval(() => this.beat(), 250);
  }
  static clean(s, n = 18) { return String(s ?? '').replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim().slice(0, n); }
  get N() { return THEMES[this.theme].n; }
  card() { // ตัวเลข: B 1-15, I 16-30, N 31-45 (กลาง FREE), G 46-60, O 61-75 · ธีมอื่น: สุ่ม 24 จากทั้งหมด
    const card = Array(25).fill(0);
    if (this.theme !== 'num') { const pool = [...Array(this.N).keys()].map(i => i + 1); for (let i = 0; i < 25; i++) if (i !== 12) card[i] = pool.splice(rnd(pool.length), 1)[0]; return card; }
    for (let c = 0; c < 5; c++) {
      const pool = [...Array(15).keys()].map(i => c * 15 + i + 1);
      for (let r = 0; r < 5; r++) { if (c === 2 && r === 2) continue; card[r * 5 + c] = pool.splice(rnd(pool.length), 1)[0]; }
    }
    return card;
  }
  freshCard() { const used = new Set([...this.players.values()].filter(p => p.card).map(p => p.card.join())); let c; do c = this.card(); while (used.has(c.join())); return c; }
  newGame() { // keeps players, gives everyone a new card
    this.called = []; this.set = new Set(); this.round = 1; this.pattern = this.pattern || 'line'; this.need = this.need || 1;
    this.winners = []; this.lastWin = []; this.phase = 'lobby'; this.auto = 0; this.autoAt = 0; this.lastAt = 0;
    for (const p of this.players.values()) p.card = null; for (const p of this.players.values()) { p.card = this.freshCard(); p.won = 0; p.miss = 25; p.marks = new Set(); }
    this.dirty = true;
  }
  // ---------- players ----------
  join(name, token) {
    let p = token && [...this.players.values()].find(x => x.token === token);
    name = Bingo.clean(name);
    if (!p) {
      if (!name || this.players.size >= 1000) return null;
      p = { id: this.next++, name, token: crypto.randomBytes(16).toString('hex'), card: this.freshCard(), won: 0, miss: 25, marks: new Set() };
      this.players.set(p.id, p); this.scoreOne(p);
    } else if (name && this.phase === 'lobby') p.name = name;
    p.on = true; this.dirty = true; return p;
  }
  leave(id) { const p = this.players.get(id); if (p && !p.bot) { p.on = false; this.dirty = true; } }
  kick(id) { if (!this.players.has(id)) return; this.toPhone(id, { t: 'kicked' }); this.unbind(id); this.players.delete(id); this.dirty = true; this.tell(); }
  addBots(n) {
    n = Math.max(1, Math.min(500, +n || 0));
    for (let i = 0; i < n && this.players.size < 1000; i++) { this.bots++; const p = this.join('บอท' + BOT_NAMES[(this.bots - 1) % BOT_NAMES.length] + (Math.floor((this.bots - 1) / BOT_NAMES.length) + 1), ''); p.bot = true; p.on = true; }
    this.tell();
  }
  removeBots() { for (const [id, p] of this.players) if (p.bot) this.players.delete(id); this.winners = this.winners.filter(w => this.players.has(w.id)); this.dirty = true; this.tell(); }
  resetPlayers() { const ids = [...this.players.keys()]; for (const id of ids) { this.toPhone(id, { t: 'kicked' }); this.unbind(id); } this.players.clear(); this.next = 1; this.bots = 0; this.newGame(); this.tell(); }
  // ---------- scoring ----------
  marked(p, i) { return i === 12 || (this.mode === 'auto' ? this.set.has(p.card[i]) : p.marks.has(i)); }
  missing(p, pat = this.pattern) {
    const P = PATTERNS[pat], cnt = cells => cells.reduce((a, i) => a + (this.marked(p, i) ? 0 : 1), 0);
    if (P.lines === 1) return Math.min(...LINES.map(cnt));
    if (P.lines === 2) return Math.min(...PAIRS.map(cnt));
    return cnt(P.cells);
  }
  scoreOne(p) { p.miss = this.missing(p); }
  // ---------- calling numbers ----------
  canCall() { return this.phase === 'play' && this.called.length < this.N; }
  draw() { if (!this.canCall() || Date.now() - this.lastAt < 1900) return; const left = []; for (let n = 1; n <= this.N; n++) if (!this.set.has(n)) left.push(n); this.call(left[rnd(left.length)], 'draw'); }
  pick(n) { n = Math.round(+n); if (!this.canCall() || Date.now() - this.lastAt < 800 || !(n >= 1 && n <= this.N) || this.set.has(n)) return; this.call(n, 'pick'); }
  call(n, how) {
    this.called.push(n); this.set.add(n); this.lastAt = Date.now(); this.how = how; this.lastWin = [];
    const roundWins = this.winners.filter(w => w.round === this.round).length;
    if (this.mode === 'manual') { this.botsMark(n); if (this.auto) this.autoAt = Date.now() + this.auto * 1000; return this.tell(); }
    for (const p of this.players.values()) {
      p.miss = p.won ? p.miss : this.missing(p);
      if (!p.won && p.miss === 0) { p.won = this.round; const w = { id: p.id, name: p.name, round: this.round, pattern: this.pattern, ball: n, nth: this.called.length, at: new Date().toISOString() }; this.winners.push(w); this.lastWin.push(w); }
    }
    if (this.lastWin.length) { this.phase = 'win'; this.roundDone = roundWins + this.lastWin.length >= this.need; this.autoAt = 0; }
    else if (this.auto) this.autoAt = Date.now() + this.auto * 1000;
    this.tell();
  }
  // ---------- ผู้เล่นแตะการ์ดเอง แล้วกด BINGO ----------
  mark(id, i) {
    const p = this.players.get(id); i = Math.round(+i);
    if (!p || this.mode !== 'manual' || !['play', 'win'].includes(this.phase) || !(i >= 0 && i < 25) || i === 12 || p.marks.has(i) || !this.set.has(p.card[i])) return false;
    p.marks.add(i); if (!p.won) p.miss = this.missing(p); this.nearDirty = true; return true;
  }
  unmark(id, i) { const p = this.players.get(id); if (!p || this.mode !== 'manual' || !p.marks.has(+i)) return; p.marks.delete(+i); if (!p.won) p.miss = this.missing(p); this.nearDirty = true; }
  claim(id) {
    const p = this.players.get(id);
    if (!p || this.mode !== 'manual' || p.won || this.missing(p) !== 0) return 'no';
    if (!['play', 'win'].includes(this.phase) || (this.phase === 'win' && this.roundDone)) return 'late';
    const roundWins = this.winners.filter(w => w.round === this.round).length;
    if (this.phase !== 'win') this.lastWin = [];
    p.won = this.round; const w = { id: p.id, name: p.name, round: this.round, pattern: this.pattern, ball: this.called[this.called.length - 1] || 0, nth: this.called.length, at: new Date().toISOString() };
    this.winners.push(w); this.lastWin.push(w); this.phase = 'win'; this.roundDone = roundWins + 1 >= this.need; this.autoAt = 0; this.tell(); return 'ok';
  }
  botsMark(n) { // บอทค่อยๆ หาแล้วแตะ 1.5-7 วิ, ครบแล้วกด BINGO
    for (const p of this.players.values()) {
      if (!p.bot) continue; const i = p.card.indexOf(n); if (i < 0) continue;
      setTimeout(() => { if (this.set.has(n) && this.mark(p.id, i) && !p.won && p.miss === 0) setTimeout(() => this.claim(p.id), 400 + Math.random() * 1600); }, 1500 + Math.random() * 5500);
    }
  }
  undo() {
    if (!this.called.length || !['play', 'win'].includes(this.phase)) return;
    const n = this.called.pop(); this.set.delete(n); this.lastAt = 0;
    for (const p of this.players.values()) { const i = p.card.indexOf(n); if (i >= 0) p.marks.delete(i); }
    const back = this.winners.filter(w => w.nth === this.called.length + 1 && w.round === this.round);
    for (const w of back) { const p = this.players.get(w.id); if (p) p.won = 0; }
    this.winners = this.winners.filter(w => !back.includes(w)); this.lastWin = []; this.phase = 'play';
    for (const p of this.players.values()) if (!p.won) p.miss = this.missing(p);
    this.tell();
  }
  start() { if (this.phase !== 'lobby' || ![...this.players.values()].some(p => p.on)) return; this.phase = 'play'; this.tell(); }
  cont() { if (this.phase !== 'win') return; if (this.roundDone) return this.nextRound(this.pattern, this.need); this.phase = 'play'; this.lastWin = []; this.tell(); }
  nextRound(pat, need) { // same cards, same called numbers, new pattern
    if (!['win', 'play'].includes(this.phase)) return;
    if (PATTERNS[pat]) this.pattern = pat; this.need = Math.max(1, Math.min(20, Math.round(+need) || this.need));
    if (this.phase === 'win' || this.winners.some(w => w.round === this.round)) this.round++;
    this.phase = 'play'; this.lastWin = []; this.roundDone = false;
    for (const p of this.players.values()) if (!p.won) p.miss = this.missing(p);
    // someone may already have the new pattern (โหมดติดให้อัตโนมัติเท่านั้น; โหมดแตะเองต้องกด BINGO เอง)
    const now = this.mode === 'auto' ? [...this.players.values()].filter(p => !p.won && p.miss === 0) : [];
    if (now.length) { for (const p of now) { p.won = this.round; const w = { id: p.id, name: p.name, round: this.round, pattern: this.pattern, ball: this.called[this.called.length - 1] || 0, nth: this.called.length, at: new Date().toISOString() }; this.winners.push(w); this.lastWin.push(w); } this.phase = 'win'; this.roundDone = now.length >= this.need; }
    this.tell();
  }
  setup(pat, need, theme, mode) { if (this.phase !== 'lobby') return this.nextRound(pat, need);
    if (mode === 'auto' || mode === 'manual') this.mode = mode;
    if (THEMES[theme] && theme !== this.theme) { this.theme = theme; this.newGame(); } if (PATTERNS[pat]) this.pattern = pat; this.need = Math.max(1, Math.min(20, Math.round(+need) || this.need)); for (const p of this.players.values()) p.miss = this.missing(p); this.tell(); }
  setAuto(sec) { this.auto = [0, 10, 15, 20, 30].includes(+sec) ? +sec : 0; this.autoAt = this.auto && this.phase === 'play' ? Date.now() + 1500 : 0; this.tell(); }
  beat() {
    const now = Date.now(); this.k = (this.k || 0) + 1;
    if (this.dirty && this.k % 2 === 0) { this.dirty = false; this.toHost(this.list()); }
    if (this.auto && this.autoAt && this.phase === 'play' && now >= this.autoAt) { this.autoAt = 0; this.draw(); if (this.phase === 'play' && this.auto) this.autoAt = Date.now() + this.auto * 1000; }
    if (this.phase === 'play' && this.called.length >= this.N) this.auto = 0;
    if (this.nearDirty && this.k % 4 === 0) { this.nearDirty = false; const [n1, n2] = this.near(); this.toHost({ t: 'near', near1: n1, near2: n2 }); }
  }
  // ---------- what each screen sees ----------
  pat() { const P = PATTERNS[this.pattern]; return { key: this.pattern, name: P.name, hint: P.hint, cells: P.cells || null, lines: P.lines || 0 }; }
  near() { let n1 = 0, n2 = 0; for (const p of this.players.values()) if (!p.won) { if (p.miss === 1) n1++; else if (p.miss === 2) n2++; } return [n1, n2]; }
  phoneState(p) {
    return { t: 'phase', phase: this.phase, ver: this.ver, theme: this.theme, mode: this.mode, marks: [...p.marks], round: this.round, pat: this.pat(), need: this.need, called: this.called, how: this.how, card: p.card, miss: p.miss, won: p.won,
      lastWin: this.lastWin.map(w => w.name), winSeq: this.winSeq || 0, roundDone: !!this.roundDone, n: this.players.size };
  }
  hostState() {
    const [n1, n2] = this.near();
    return { t: 'phase', phase: this.phase, ver: this.ver, title: this.title, theme: this.theme, mode: this.mode, N: this.N, themes: Object.fromEntries(Object.entries(THEMES).map(([k, v]) => [k, { name: v.name, icon: v.icon }])), round: this.round, pat: this.pat(), pats: Object.fromEntries(Object.entries(PATTERNS).map(([k, v]) => [k, { name: v.name, hint: v.hint, cells: v.cells || null, lines: v.lines || 0 }])),
      need: this.need, called: this.called, how: this.how, auto: this.auto, autoAt: this.autoAt ? this.autoAt - Date.now() : 0, n: this.players.size, on: [...this.players.values()].filter(p => p.on).length, near1: n1, near2: n2,
      winners: this.winners, winSeq: this.winSeq || 0, lastWin: this.lastWin.map(w => { const p = this.players.get(w.id); return { ...w, card: p?.card, marks: p ? [...p.marks] : [] }; }), roundDone: !!this.roundDone };
  }
  list() { return { t: 'players', list: [...this.players.values()].map(p => [p.id, p.name, p.on ? 1 : 0, p.won, p.bot ? 1 : 0]) }; }
  tell() { if (this.lastWin.length && (this.lastWin !== this._lw || this.lastWin.length !== this._lwn)) { this._lw = this.lastWin; this._lwn = this.lastWin.length; this.winSeq = (this.winSeq || 0) + 1; } this.ver++; this.dirty = true; this.toHost(this.hostState()); for (const p of this.players.values()) if (p.on && !p.bot) this.toPhone(p.id, this.phoneState(p)); }
  hello(p) { this.toPhone(p.id, { t: 'me', id: p.id, name: p.name, token: p.token }); this.toPhone(p.id, this.phoneState(p)); }
  // ---------- backup (Render Free forgets everything on restart) ----------
  dump() {
    return { v: 2, theme: this.theme, mode: this.mode, next: this.next, bots: this.bots, phase: this.phase, called: this.called, round: this.round, pattern: this.pattern, need: this.need, roundDone: !!this.roundDone, how: this.how,
      winners: this.winners, lastWin: this.lastWin, players: [...this.players.values()].map(({ id, name, token, card, won, bot, marks }) => ({ id, name, token, card, won, bot, marks: [...marks] })) };
  }
  restore(d) {
    if (!d || !Array.isArray(d.players) || !Array.isArray(d.called)) return false;
    this.players.clear(); if (THEMES[d.theme]) this.theme = d.theme; if (d.mode === 'auto' || d.mode === 'manual') this.mode = d.mode;
    for (const x of d.players) if (Number.isInteger(x.id) && x.token && Array.isArray(x.card) && x.card.length === 25) this.players.set(x.id, { ...x, marks: new Set(Array.isArray(x.marks) ? x.marks : []), on: !!x.bot, miss: 25 });
    this.next = Math.max(d.next || 1, ...[...this.players.keys()].map(k => k + 1)); this.bots = d.bots || 0;
    this.called = d.called.filter(n => Number.isInteger(n) && n >= 1 && n <= this.N); this.set = new Set(this.called);
    this.round = d.round || 1; this.pattern = PATTERNS[d.pattern] ? d.pattern : 'line'; this.need = d.need || 1; this.roundDone = !!d.roundDone; this.how = d.how;
    this.winners = Array.isArray(d.winners) ? d.winners : []; this.lastWin = Array.isArray(d.lastWin) ? d.lastWin : [];
    this.phase = ['lobby', 'play', 'win'].includes(d.phase) ? d.phase : 'lobby'; this.auto = 0; this.autoAt = 0;
    for (const p of this.players.values()) p.miss = this.missing(p);
    this.dirty = true; this.tell(); return true;
  }
  csv() {
    const safe = s => '"' + String(s).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"';
    return '﻿รอบ,รูปแบบ,ชื่อ,เลขล่าสุดตอนบิงโก,เรียกไปแล้ว (ลูก),เวลา\r\n' + this.winners.map(w => [w.round, safe(PATTERNS[w.pattern]?.name || w.pattern), safe(w.name), safe(w.ball ? lab(this.theme, w.ball).short : '-'), w.nth, w.at].join(',')).join('\r\n');
  }
}
// QR code maker: QRCode for JavaScript, Copyright (c) 2009 Kazuhiko Arase, MIT license, http://www.d-project.com/
const QRCode=(()=>{const m={'./QR8bitByte':(module,exports,require)=>{var QRMode = require('./QRMode');

function QR8bitByte(data) {
	this.mode = QRMode.MODE_8BIT_BYTE;
	this.data = data;
}

QR8bitByte.prototype = {

	getLength : function() {
		return this.data.length;
	},
	
	write : function(buffer) {
		for (var i = 0; i < this.data.length; i++) {
			// not JIS ...
			buffer.put(this.data.charCodeAt(i), 8);
		}
	}
};

module.exports = QR8bitByte;

},
'./QRBitBuffer':(module,exports,require)=>{function QRBitBuffer() {
	this.buffer = [];
	this.length = 0;
}

QRBitBuffer.prototype = {

	get : function(index) {
		var bufIndex = Math.floor(index / 8);
		return ( (this.buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
	},
	
	put : function(num, length) {
		for (var i = 0; i < length; i++) {
			this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
		}
	},
	
	getLengthInBits : function() {
		return this.length;
	},
	
	putBit : function(bit) {
	
		var bufIndex = Math.floor(this.length / 8);
		if (this.buffer.length <= bufIndex) {
			this.buffer.push(0);
		}
	
		if (bit) {
			this.buffer[bufIndex] |= (0x80 >>> (this.length % 8) );
		}
	
		this.length++;
	}
};

module.exports = QRBitBuffer;

},
'./QRErrorCorrectLevel':(module,exports,require)=>{module.exports = {
	L : 1,
	M : 0,
	Q : 3,
	H : 2
};


},
'./QRMaskPattern':(module,exports,require)=>{module.exports = {
	PATTERN000 : 0,
	PATTERN001 : 1,
	PATTERN010 : 2,
	PATTERN011 : 3,
	PATTERN100 : 4,
	PATTERN101 : 5,
	PATTERN110 : 6,
	PATTERN111 : 7
};

},
'./QRMath':(module,exports,require)=>{var QRMath = {

	glog : function(n) {
	
		if (n < 1) {
			throw new Error("glog(" + n + ")");
		}
		
		return QRMath.LOG_TABLE[n];
	},
	
	gexp : function(n) {
	
		while (n < 0) {
			n += 255;
		}
	
		while (n >= 256) {
			n -= 255;
		}
	
		return QRMath.EXP_TABLE[n];
	},
	
	EXP_TABLE : new Array(256),
	
	LOG_TABLE : new Array(256)

};
	
for (var i = 0; i < 8; i++) {
	QRMath.EXP_TABLE[i] = 1 << i;
}
for (var i = 8; i < 256; i++) {
	QRMath.EXP_TABLE[i] = QRMath.EXP_TABLE[i - 4]
		^ QRMath.EXP_TABLE[i - 5]
		^ QRMath.EXP_TABLE[i - 6]
		^ QRMath.EXP_TABLE[i - 8];
}
for (var i = 0; i < 255; i++) {
	QRMath.LOG_TABLE[QRMath.EXP_TABLE[i] ] = i;
}

module.exports = QRMath;

},
'./QRMode':(module,exports,require)=>{module.exports = {
    MODE_NUMBER :       1 << 0,
    MODE_ALPHA_NUM :    1 << 1,
    MODE_8BIT_BYTE :    1 << 2,
    MODE_KANJI :        1 << 3
};

},
'./QRPolynomial':(module,exports,require)=>{var QRMath = require('./QRMath');

function QRPolynomial(num, shift) {
	if (num.length === undefined) {
		throw new Error(num.length + "/" + shift);
	}

	var offset = 0;

	while (offset < num.length && num[offset] === 0) {
		offset++;
	}

	this.num = new Array(num.length - offset + shift);
	for (var i = 0; i < num.length - offset; i++) {
		this.num[i] = num[i + offset];
	}
}

QRPolynomial.prototype = {

	get : function(index) {
		return this.num[index];
	},
	
	getLength : function() {
		return this.num.length;
	},
	
	multiply : function(e) {
	
		var num = new Array(this.getLength() + e.getLength() - 1);
	
		for (var i = 0; i < this.getLength(); i++) {
			for (var j = 0; j < e.getLength(); j++) {
				num[i + j] ^= QRMath.gexp(QRMath.glog(this.get(i) ) + QRMath.glog(e.get(j) ) );
			}
		}
	
		return new QRPolynomial(num, 0);
	},
	
	mod : function(e) {
	
		if (this.getLength() - e.getLength() < 0) {
			return this;
		}
	
		var ratio = QRMath.glog(this.get(0) ) - QRMath.glog(e.get(0) );
	
		var num = new Array(this.getLength() );
		
		for (var i = 0; i < this.getLength(); i++) {
			num[i] = this.get(i);
		}
		
		for (var x = 0; x < e.getLength(); x++) {
			num[x] ^= QRMath.gexp(QRMath.glog(e.get(x) ) + ratio);
		}
	
		// recursive call
		return new QRPolynomial(num, 0).mod(e);
	}
};

module.exports = QRPolynomial;

},
'./QRRSBlock':(module,exports,require)=>{var QRErrorCorrectLevel = require('./QRErrorCorrectLevel');

function QRRSBlock(totalCount, dataCount) {
	this.totalCount = totalCount;
	this.dataCount  = dataCount;
}

QRRSBlock.RS_BLOCK_TABLE = [

	// L
	// M
	// Q
	// H

	// 1
	[1, 26, 19],
	[1, 26, 16],
	[1, 26, 13],
	[1, 26, 9],
	
	// 2
	[1, 44, 34],
	[1, 44, 28],
	[1, 44, 22],
	[1, 44, 16],

	// 3
	[1, 70, 55],
	[1, 70, 44],
	[2, 35, 17],
	[2, 35, 13],

	// 4		
	[1, 100, 80],
	[2, 50, 32],
	[2, 50, 24],
	[4, 25, 9],
	
	// 5
	[1, 134, 108],
	[2, 67, 43],
	[2, 33, 15, 2, 34, 16],
	[2, 33, 11, 2, 34, 12],
	
	// 6
	[2, 86, 68],
	[4, 43, 27],
	[4, 43, 19],
	[4, 43, 15],
	
	// 7		
	[2, 98, 78],
	[4, 49, 31],
	[2, 32, 14, 4, 33, 15],
	[4, 39, 13, 1, 40, 14],
	
	// 8
	[2, 121, 97],
	[2, 60, 38, 2, 61, 39],
	[4, 40, 18, 2, 41, 19],
	[4, 40, 14, 2, 41, 15],
	
	// 9
	[2, 146, 116],
	[3, 58, 36, 2, 59, 37],
	[4, 36, 16, 4, 37, 17],
	[4, 36, 12, 4, 37, 13],
	
	// 10		
	[2, 86, 68, 2, 87, 69],
	[4, 69, 43, 1, 70, 44],
	[6, 43, 19, 2, 44, 20],
	[6, 43, 15, 2, 44, 16],

	// 11
	[4, 101, 81],
	[1, 80, 50, 4, 81, 51],
	[4, 50, 22, 4, 51, 23],
	[3, 36, 12, 8, 37, 13],

	// 12
	[2, 116, 92, 2, 117, 93],
	[6, 58, 36, 2, 59, 37],
	[4, 46, 20, 6, 47, 21],
	[7, 42, 14, 4, 43, 15],

	// 13
	[4, 133, 107],
	[8, 59, 37, 1, 60, 38],
	[8, 44, 20, 4, 45, 21],
	[12, 33, 11, 4, 34, 12],

	// 14
	[3, 145, 115, 1, 146, 116],
	[4, 64, 40, 5, 65, 41],
	[11, 36, 16, 5, 37, 17],
	[11, 36, 12, 5, 37, 13],

	// 15
	[5, 109, 87, 1, 110, 88],
	[5, 65, 41, 5, 66, 42],
	[5, 54, 24, 7, 55, 25],
	[11, 36, 12],

	// 16
	[5, 122, 98, 1, 123, 99],
	[7, 73, 45, 3, 74, 46],
	[15, 43, 19, 2, 44, 20],
	[3, 45, 15, 13, 46, 16],

	// 17
	[1, 135, 107, 5, 136, 108],
	[10, 74, 46, 1, 75, 47],
	[1, 50, 22, 15, 51, 23],
	[2, 42, 14, 17, 43, 15],

	// 18
	[5, 150, 120, 1, 151, 121],
	[9, 69, 43, 4, 70, 44],
	[17, 50, 22, 1, 51, 23],
	[2, 42, 14, 19, 43, 15],

	// 19
	[3, 141, 113, 4, 142, 114],
	[3, 70, 44, 11, 71, 45],
	[17, 47, 21, 4, 48, 22],
	[9, 39, 13, 16, 40, 14],

	// 20
	[3, 135, 107, 5, 136, 108],
	[3, 67, 41, 13, 68, 42],
	[15, 54, 24, 5, 55, 25],
	[15, 43, 15, 10, 44, 16],

	// 21
	[4, 144, 116, 4, 145, 117],
	[17, 68, 42],
	[17, 50, 22, 6, 51, 23],
	[19, 46, 16, 6, 47, 17],

	// 22
	[2, 139, 111, 7, 140, 112],
	[17, 74, 46],
	[7, 54, 24, 16, 55, 25],
	[34, 37, 13],

	// 23
	[4, 151, 121, 5, 152, 122],
	[4, 75, 47, 14, 76, 48],
	[11, 54, 24, 14, 55, 25],
	[16, 45, 15, 14, 46, 16],

	// 24
	[6, 147, 117, 4, 148, 118],
	[6, 73, 45, 14, 74, 46],
	[11, 54, 24, 16, 55, 25],
	[30, 46, 16, 2, 47, 17],

	// 25
	[8, 132, 106, 4, 133, 107],
	[8, 75, 47, 13, 76, 48],
	[7, 54, 24, 22, 55, 25],
	[22, 45, 15, 13, 46, 16],

	// 26
	[10, 142, 114, 2, 143, 115],
	[19, 74, 46, 4, 75, 47],
	[28, 50, 22, 6, 51, 23],
	[33, 46, 16, 4, 47, 17],

	// 27
	[8, 152, 122, 4, 153, 123],
	[22, 73, 45, 3, 74, 46],
	[8, 53, 23, 26, 54, 24],
	[12, 45, 15, 28, 46, 16],

	// 28
	[3, 147, 117, 10, 148, 118],
	[3, 73, 45, 23, 74, 46],
	[4, 54, 24, 31, 55, 25],
	[11, 45, 15, 31, 46, 16],

	// 29
	[7, 146, 116, 7, 147, 117],
	[21, 73, 45, 7, 74, 46],
	[1, 53, 23, 37, 54, 24],
	[19, 45, 15, 26, 46, 16],

	// 30
	[5, 145, 115, 10, 146, 116],
	[19, 75, 47, 10, 76, 48],
	[15, 54, 24, 25, 55, 25],
	[23, 45, 15, 25, 46, 16],

	// 31
	[13, 145, 115, 3, 146, 116],
	[2, 74, 46, 29, 75, 47],
	[42, 54, 24, 1, 55, 25],
	[23, 45, 15, 28, 46, 16],

	// 32
	[17, 145, 115],
	[10, 74, 46, 23, 75, 47],
	[10, 54, 24, 35, 55, 25],
	[19, 45, 15, 35, 46, 16],

	// 33
	[17, 145, 115, 1, 146, 116],
	[14, 74, 46, 21, 75, 47],
	[29, 54, 24, 19, 55, 25],
	[11, 45, 15, 46, 46, 16],

	// 34
	[13, 145, 115, 6, 146, 116],
	[14, 74, 46, 23, 75, 47],
	[44, 54, 24, 7, 55, 25],
	[59, 46, 16, 1, 47, 17],

	// 35
	[12, 151, 121, 7, 152, 122],
	[12, 75, 47, 26, 76, 48],
	[39, 54, 24, 14, 55, 25],
	[22, 45, 15, 41, 46, 16],

	// 36
	[6, 151, 121, 14, 152, 122],
	[6, 75, 47, 34, 76, 48],
	[46, 54, 24, 10, 55, 25],
	[2, 45, 15, 64, 46, 16],

	// 37
	[17, 152, 122, 4, 153, 123],
	[29, 74, 46, 14, 75, 47],
	[49, 54, 24, 10, 55, 25],
	[24, 45, 15, 46, 46, 16],

	// 38
	[4, 152, 122, 18, 153, 123],
	[13, 74, 46, 32, 75, 47],
	[48, 54, 24, 14, 55, 25],
	[42, 45, 15, 32, 46, 16],

	// 39
	[20, 147, 117, 4, 148, 118],
	[40, 75, 47, 7, 76, 48],
	[43, 54, 24, 22, 55, 25],
	[10, 45, 15, 67, 46, 16],

	// 40
	[19, 148, 118, 6, 149, 119],
	[18, 75, 47, 31, 76, 48],
	[34, 54, 24, 34, 55, 25],
	[20, 45, 15, 61, 46, 16]
];

QRRSBlock.getRSBlocks = function(typeNumber, errorCorrectLevel) {
	
	var rsBlock = QRRSBlock.getRsBlockTable(typeNumber, errorCorrectLevel);
	
	if (rsBlock === undefined) {
		throw new Error("bad rs block @ typeNumber:" + typeNumber + "/errorCorrectLevel:" + errorCorrectLevel);
	}

	var length = rsBlock.length / 3;
	
	var list = [];
	
	for (var i = 0; i < length; i++) {

		var count = rsBlock[i * 3 + 0];
		var totalCount = rsBlock[i * 3 + 1];
		var dataCount  = rsBlock[i * 3 + 2];

		for (var j = 0; j < count; j++) {
			list.push(new QRRSBlock(totalCount, dataCount) );	
		}
	}
	
	return list;
};

QRRSBlock.getRsBlockTable = function(typeNumber, errorCorrectLevel) {

	switch(errorCorrectLevel) {
	case QRErrorCorrectLevel.L :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
	case QRErrorCorrectLevel.M :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
	case QRErrorCorrectLevel.Q :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
	case QRErrorCorrectLevel.H :
		return QRRSBlock.RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
	default :
		return undefined;
	}
};

module.exports = QRRSBlock;

},
'./QRUtil':(module,exports,require)=>{var QRMode = require('./QRMode');
var QRPolynomial = require('./QRPolynomial');
var QRMath = require('./QRMath');
var QRMaskPattern = require('./QRMaskPattern');

var QRUtil = {

    PATTERN_POSITION_TABLE : [
        [],
        [6, 18],
        [6, 22],
        [6, 26],
        [6, 30],
        [6, 34],
        [6, 22, 38],
        [6, 24, 42],
        [6, 26, 46],
        [6, 28, 50],
        [6, 30, 54],        
        [6, 32, 58],
        [6, 34, 62],
        [6, 26, 46, 66],
        [6, 26, 48, 70],
        [6, 26, 50, 74],
        [6, 30, 54, 78],
        [6, 30, 56, 82],
        [6, 30, 58, 86],
        [6, 34, 62, 90],
        [6, 28, 50, 72, 94],
        [6, 26, 50, 74, 98],
        [6, 30, 54, 78, 102],
        [6, 28, 54, 80, 106],
        [6, 32, 58, 84, 110],
        [6, 30, 58, 86, 114],
        [6, 34, 62, 90, 118],
        [6, 26, 50, 74, 98, 122],
        [6, 30, 54, 78, 102, 126],
        [6, 26, 52, 78, 104, 130],
        [6, 30, 56, 82, 108, 134],
        [6, 34, 60, 86, 112, 138],
        [6, 30, 58, 86, 114, 142],
        [6, 34, 62, 90, 118, 146],
        [6, 30, 54, 78, 102, 126, 150],
        [6, 24, 50, 76, 102, 128, 154],
        [6, 28, 54, 80, 106, 132, 158],
        [6, 32, 58, 84, 110, 136, 162],
        [6, 26, 54, 82, 110, 138, 166],
        [6, 30, 58, 86, 114, 142, 170]
    ],

    G15 : (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0),
    G18 : (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0),
    G15_MASK : (1 << 14) | (1 << 12) | (1 << 10)    | (1 << 4) | (1 << 1),

    getBCHTypeInfo : function(data) {
        var d = data << 10;
        while (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G15) >= 0) {
            d ^= (QRUtil.G15 << (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G15) ) );    
        }
        return ( (data << 10) | d) ^ QRUtil.G15_MASK;
    },

    getBCHTypeNumber : function(data) {
        var d = data << 12;
        while (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G18) >= 0) {
            d ^= (QRUtil.G18 << (QRUtil.getBCHDigit(d) - QRUtil.getBCHDigit(QRUtil.G18) ) );    
        }
        return (data << 12) | d;
    },

    getBCHDigit : function(data) {

        var digit = 0;

        while (data !== 0) {
            digit++;
            data >>>= 1;
        }

        return digit;
    },

    getPatternPosition : function(typeNumber) {
        return QRUtil.PATTERN_POSITION_TABLE[typeNumber - 1];
    },

    getMask : function(maskPattern, i, j) {
        
        switch (maskPattern) {
            
        case QRMaskPattern.PATTERN000 : return (i + j) % 2 === 0;
        case QRMaskPattern.PATTERN001 : return i % 2 === 0;
        case QRMaskPattern.PATTERN010 : return j % 3 === 0;
        case QRMaskPattern.PATTERN011 : return (i + j) % 3 === 0;
        case QRMaskPattern.PATTERN100 : return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 === 0;
        case QRMaskPattern.PATTERN101 : return (i * j) % 2 + (i * j) % 3 === 0;
        case QRMaskPattern.PATTERN110 : return ( (i * j) % 2 + (i * j) % 3) % 2 === 0;
        case QRMaskPattern.PATTERN111 : return ( (i * j) % 3 + (i + j) % 2) % 2 === 0;

        default :
            throw new Error("bad maskPattern:" + maskPattern);
        }
    },

    getErrorCorrectPolynomial : function(errorCorrectLength) {

        var a = new QRPolynomial([1], 0);

        for (var i = 0; i < errorCorrectLength; i++) {
            a = a.multiply(new QRPolynomial([1, QRMath.gexp(i)], 0) );
        }

        return a;
    },

    getLengthInBits : function(mode, type) {

        if (1 <= type && type < 10) {

            // 1 - 9

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 10;
            case QRMode.MODE_ALPHA_NUM  : return 9;
            case QRMode.MODE_8BIT_BYTE  : return 8;
            case QRMode.MODE_KANJI      : return 8;
            default :
                throw new Error("mode:" + mode);
            }

        } else if (type < 27) {

            // 10 - 26

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 12;
            case QRMode.MODE_ALPHA_NUM  : return 11;
            case QRMode.MODE_8BIT_BYTE  : return 16;
            case QRMode.MODE_KANJI      : return 10;
            default :
                throw new Error("mode:" + mode);
            }

        } else if (type < 41) {

            // 27 - 40

            switch(mode) {
            case QRMode.MODE_NUMBER     : return 14;
            case QRMode.MODE_ALPHA_NUM  : return 13;
            case QRMode.MODE_8BIT_BYTE  : return 16;
            case QRMode.MODE_KANJI      : return 12;
            default :
                throw new Error("mode:" + mode);
            }

        } else {
            throw new Error("type:" + type);
        }
    },

    getLostPoint : function(qrCode) {
        
        var moduleCount = qrCode.getModuleCount();
        var lostPoint = 0;
        var row = 0; 
        var col = 0;

        
        // LEVEL1
        
        for (row = 0; row < moduleCount; row++) {

            for (col = 0; col < moduleCount; col++) {

                var sameCount = 0;
                var dark = qrCode.isDark(row, col);

                for (var r = -1; r <= 1; r++) {

                    if (row + r < 0 || moduleCount <= row + r) {
                        continue;
                    }

                    for (var c = -1; c <= 1; c++) {

                        if (col + c < 0 || moduleCount <= col + c) {
                            continue;
                        }

                        if (r === 0 && c === 0) {
                            continue;
                        }

                        if (dark === qrCode.isDark(row + r, col + c) ) {
                            sameCount++;
                        }
                    }
                }

                if (sameCount > 5) {
                    lostPoint += (3 + sameCount - 5);
                }
            }
        }

        // LEVEL2

        for (row = 0; row < moduleCount - 1; row++) {
            for (col = 0; col < moduleCount - 1; col++) {
                var count = 0;
                if (qrCode.isDark(row,     col    ) ) count++;
                if (qrCode.isDark(row + 1, col    ) ) count++;
                if (qrCode.isDark(row,     col + 1) ) count++;
                if (qrCode.isDark(row + 1, col + 1) ) count++;
                if (count === 0 || count === 4) {
                    lostPoint += 3;
                }
            }
        }

        // LEVEL3

        for (row = 0; row < moduleCount; row++) {
            for (col = 0; col < moduleCount - 6; col++) {
                if (qrCode.isDark(row, col) && 
                        !qrCode.isDark(row, col + 1) && 
                         qrCode.isDark(row, col + 2) && 
                         qrCode.isDark(row, col + 3) && 
                         qrCode.isDark(row, col + 4) && 
                        !qrCode.isDark(row, col + 5) && 
                         qrCode.isDark(row, col + 6) ) {
                    lostPoint += 40;
                }
            }
        }

        for (col = 0; col < moduleCount; col++) {
            for (row = 0; row < moduleCount - 6; row++) {
                if (qrCode.isDark(row, col) &&
                        !qrCode.isDark(row + 1, col) &&
                         qrCode.isDark(row + 2, col) &&
                         qrCode.isDark(row + 3, col) &&
                         qrCode.isDark(row + 4, col) &&
                        !qrCode.isDark(row + 5, col) &&
                         qrCode.isDark(row + 6, col) ) {
                    lostPoint += 40;
                }
            }
        }

        // LEVEL4
        
        var darkCount = 0;

        for (col = 0; col < moduleCount; col++) {
            for (row = 0; row < moduleCount; row++) {
                if (qrCode.isDark(row, col) ) {
                    darkCount++;
                }
            }
        }
        
        var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
        lostPoint += ratio * 10;

        return lostPoint;       
    }

};

module.exports = QRUtil;

},
'./index':(module,exports,require)=>{//---------------------------------------------------------------------
// QRCode for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//   http://www.opensource.org/licenses/mit-license.php
//
// The word "QR Code" is registered trademark of 
// DENSO WAVE INCORPORATED
//   http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------
// Modified to work in node for this project (and some refactoring)
//---------------------------------------------------------------------

var QR8bitByte = require('./QR8bitByte');
var QRUtil = require('./QRUtil');
var QRPolynomial = require('./QRPolynomial');
var QRRSBlock = require('./QRRSBlock');
var QRBitBuffer = require('./QRBitBuffer');

function QRCode(typeNumber, errorCorrectLevel) {
	this.typeNumber = typeNumber;
	this.errorCorrectLevel = errorCorrectLevel;
	this.modules = null;
	this.moduleCount = 0;
	this.dataCache = null;
	this.dataList = [];
}

QRCode.prototype = {
	
	addData : function(data) {
		var newData = new QR8bitByte(data);
		this.dataList.push(newData);
		this.dataCache = null;
	},
	
	isDark : function(row, col) {
		if (row < 0 || this.moduleCount <= row || col < 0 || this.moduleCount <= col) {
			throw new Error(row + "," + col);
		}
		return this.modules[row][col];
	},

	getModuleCount : function() {
		return this.moduleCount;
	},
	
	make : function() {
		// Calculate automatically typeNumber if provided is < 1
		if (this.typeNumber < 1 ){
			var typeNumber = 1;
			for (typeNumber = 1; typeNumber < 40; typeNumber++) {
				var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, this.errorCorrectLevel);

				var buffer = new QRBitBuffer();
				var totalDataCount = 0;
				for (var i = 0; i < rsBlocks.length; i++) {
					totalDataCount += rsBlocks[i].dataCount;
				}

				for (var x = 0; x < this.dataList.length; x++) {
					var data = this.dataList[x];
					buffer.put(data.mode, 4);
					buffer.put(data.getLength(), QRUtil.getLengthInBits(data.mode, typeNumber) );
					data.write(buffer);
				}
				if (buffer.getLengthInBits() <= totalDataCount * 8)
					break;
			}
			this.typeNumber = typeNumber;
		}
		this.makeImpl(false, this.getBestMaskPattern() );
	},
	
	makeImpl : function(test, maskPattern) {
		
		this.moduleCount = this.typeNumber * 4 + 17;
		this.modules = new Array(this.moduleCount);
		
		for (var row = 0; row < this.moduleCount; row++) {
			
			this.modules[row] = new Array(this.moduleCount);
			
			for (var col = 0; col < this.moduleCount; col++) {
				this.modules[row][col] = null;//(col + row) % 3;
			}
		}
	
		this.setupPositionProbePattern(0, 0);
		this.setupPositionProbePattern(this.moduleCount - 7, 0);
		this.setupPositionProbePattern(0, this.moduleCount - 7);
		this.setupPositionAdjustPattern();
		this.setupTimingPattern();
		this.setupTypeInfo(test, maskPattern);
		
		if (this.typeNumber >= 7) {
			this.setupTypeNumber(test);
		}
	
		if (this.dataCache === null) {
			this.dataCache = QRCode.createData(this.typeNumber, this.errorCorrectLevel, this.dataList);
		}
	
		this.mapData(this.dataCache, maskPattern);
	},

	setupPositionProbePattern : function(row, col)  {
		
		for (var r = -1; r <= 7; r++) {
			
			if (row + r <= -1 || this.moduleCount <= row + r) continue;
			
			for (var c = -1; c <= 7; c++) {
				
				if (col + c <= -1 || this.moduleCount <= col + c) continue;
				
				if ( (0 <= r && r <= 6 && (c === 0 || c === 6) ) || 
                     (0 <= c && c <= 6 && (r === 0 || r === 6) ) || 
                     (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
					this.modules[row + r][col + c] = true;
				} else {
					this.modules[row + r][col + c] = false;
				}
			}		
		}		
	},
	
	getBestMaskPattern : function() {
	
		var minLostPoint = 0;
		var pattern = 0;
	
		for (var i = 0; i < 8; i++) {
			
			this.makeImpl(true, i);
	
			var lostPoint = QRUtil.getLostPoint(this);
	
			if (i === 0 || minLostPoint >  lostPoint) {
				minLostPoint = lostPoint;
				pattern = i;
			}
		}
	
		return pattern;
	},
	
	createMovieClip : function(target_mc, instance_name, depth) {
	
		var qr_mc = target_mc.createEmptyMovieClip(instance_name, depth);
		var cs = 1;
	
		this.make();

		for (var row = 0; row < this.modules.length; row++) {
			
			var y = row * cs;
			
			for (var col = 0; col < this.modules[row].length; col++) {
	
				var x = col * cs;
				var dark = this.modules[row][col];
			
				if (dark) {
					qr_mc.beginFill(0, 100);
					qr_mc.moveTo(x, y);
					qr_mc.lineTo(x + cs, y);
					qr_mc.lineTo(x + cs, y + cs);
					qr_mc.lineTo(x, y + cs);
					qr_mc.endFill();
				}
			}
		}
		
		return qr_mc;
	},

	setupTimingPattern : function() {
		
		for (var r = 8; r < this.moduleCount - 8; r++) {
			if (this.modules[r][6] !== null) {
				continue;
			}
			this.modules[r][6] = (r % 2 === 0);
		}
	
		for (var c = 8; c < this.moduleCount - 8; c++) {
			if (this.modules[6][c] !== null) {
				continue;
			}
			this.modules[6][c] = (c % 2 === 0);
		}
	},
	
	setupPositionAdjustPattern : function() {
	
		var pos = QRUtil.getPatternPosition(this.typeNumber);
		
		for (var i = 0; i < pos.length; i++) {
		
			for (var j = 0; j < pos.length; j++) {
			
				var row = pos[i];
				var col = pos[j];
				
				if (this.modules[row][col] !== null) {
					continue;
				}
				
				for (var r = -2; r <= 2; r++) {
				
					for (var c = -2; c <= 2; c++) {
					
						if (Math.abs(r) === 2 || 
                            Math.abs(c) === 2 ||
                            (r === 0 && c === 0) ) {
							this.modules[row + r][col + c] = true;
						} else {
							this.modules[row + r][col + c] = false;
						}
					}
				}
			}
		}
	},
	
	setupTypeNumber : function(test) {
	
		var bits = QRUtil.getBCHTypeNumber(this.typeNumber);
        var mod;
	
		for (var i = 0; i < 18; i++) {
			mod = (!test && ( (bits >> i) & 1) === 1);
			this.modules[Math.floor(i / 3)][i % 3 + this.moduleCount - 8 - 3] = mod;
		}
	
		for (var x = 0; x < 18; x++) {
			mod = (!test && ( (bits >> x) & 1) === 1);
			this.modules[x % 3 + this.moduleCount - 8 - 3][Math.floor(x / 3)] = mod;
		}
	},
	
	setupTypeInfo : function(test, maskPattern) {
	
		var data = (this.errorCorrectLevel << 3) | maskPattern;
		var bits = QRUtil.getBCHTypeInfo(data);
        var mod;
	
		// vertical		
		for (var v = 0; v < 15; v++) {
	
			mod = (!test && ( (bits >> v) & 1) === 1);
	
			if (v < 6) {
				this.modules[v][8] = mod;
			} else if (v < 8) {
				this.modules[v + 1][8] = mod;
			} else {
				this.modules[this.moduleCount - 15 + v][8] = mod;
			}
		}
	
		// horizontal
		for (var h = 0; h < 15; h++) {
	
			mod = (!test && ( (bits >> h) & 1) === 1);
			
			if (h < 8) {
				this.modules[8][this.moduleCount - h - 1] = mod;
			} else if (h < 9) {
				this.modules[8][15 - h - 1 + 1] = mod;
			} else {
				this.modules[8][15 - h - 1] = mod;
			}
		}
	
		// fixed module
		this.modules[this.moduleCount - 8][8] = (!test);
	
	},
	
	mapData : function(data, maskPattern) {
		
		var inc = -1;
		var row = this.moduleCount - 1;
		var bitIndex = 7;
		var byteIndex = 0;
		
		for (var col = this.moduleCount - 1; col > 0; col -= 2) {
	
			if (col === 6) col--;
	
			while (true) {
	
				for (var c = 0; c < 2; c++) {
					
					if (this.modules[row][col - c] === null) {
						
						var dark = false;
	
						if (byteIndex < data.length) {
							dark = ( ( (data[byteIndex] >>> bitIndex) & 1) === 1);
						}
	
						var mask = QRUtil.getMask(maskPattern, row, col - c);
	
						if (mask) {
							dark = !dark;
						}
						
						this.modules[row][col - c] = dark;
						bitIndex--;
	
						if (bitIndex === -1) {
							byteIndex++;
							bitIndex = 7;
						}
					}
				}
								
				row += inc;
	
				if (row < 0 || this.moduleCount <= row) {
					row -= inc;
					inc = -inc;
					break;
				}
			}
		}
		
	}

};

QRCode.PAD0 = 0xEC;
QRCode.PAD1 = 0x11;

QRCode.createData = function(typeNumber, errorCorrectLevel, dataList) {
	
	var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectLevel);
	
	var buffer = new QRBitBuffer();
	
	for (var i = 0; i < dataList.length; i++) {
		var data = dataList[i];
		buffer.put(data.mode, 4);
		buffer.put(data.getLength(), QRUtil.getLengthInBits(data.mode, typeNumber) );
		data.write(buffer);
	}

	// calc num max data.
	var totalDataCount = 0;
	for (var x = 0; x < rsBlocks.length; x++) {
		totalDataCount += rsBlocks[x].dataCount;
	}

	if (buffer.getLengthInBits() > totalDataCount * 8) {
		throw new Error("code length overflow. (" + 
            buffer.getLengthInBits() + 
            ">" +  
            totalDataCount * 8 + 
            ")");
	}

	// end code
	if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
		buffer.put(0, 4);
	}

	// padding
	while (buffer.getLengthInBits() % 8 !== 0) {
		buffer.putBit(false);
	}

	// padding
	while (true) {
		
		if (buffer.getLengthInBits() >= totalDataCount * 8) {
			break;
		}
		buffer.put(QRCode.PAD0, 8);
		
		if (buffer.getLengthInBits() >= totalDataCount * 8) {
			break;
		}
		buffer.put(QRCode.PAD1, 8);
	}

	return QRCode.createBytes(buffer, rsBlocks);
};

QRCode.createBytes = function(buffer, rsBlocks) {

	var offset = 0;
	
	var maxDcCount = 0;
	var maxEcCount = 0;
	
	var dcdata = new Array(rsBlocks.length);
	var ecdata = new Array(rsBlocks.length);
	
	for (var r = 0; r < rsBlocks.length; r++) {

		var dcCount = rsBlocks[r].dataCount;
		var ecCount = rsBlocks[r].totalCount - dcCount;

		maxDcCount = Math.max(maxDcCount, dcCount);
		maxEcCount = Math.max(maxEcCount, ecCount);
		
		dcdata[r] = new Array(dcCount);
		
		for (var i = 0; i < dcdata[r].length; i++) {
			dcdata[r][i] = 0xff & buffer.buffer[i + offset];
		}
		offset += dcCount;
		
		var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
		var rawPoly = new QRPolynomial(dcdata[r], rsPoly.getLength() - 1);

		var modPoly = rawPoly.mod(rsPoly);
		ecdata[r] = new Array(rsPoly.getLength() - 1);
		for (var x = 0; x < ecdata[r].length; x++) {
            var modIndex = x + modPoly.getLength() - ecdata[r].length;
			ecdata[r][x] = (modIndex >= 0)? modPoly.get(modIndex) : 0;
		}

	}
	
	var totalCodeCount = 0;
	for (var y = 0; y < rsBlocks.length; y++) {
		totalCodeCount += rsBlocks[y].totalCount;
	}

	var data = new Array(totalCodeCount);
	var index = 0;

	for (var z = 0; z < maxDcCount; z++) {
		for (var s = 0; s < rsBlocks.length; s++) {
			if (z < dcdata[s].length) {
				data[index++] = dcdata[s][z];
			}
		}
	}

	for (var xx = 0; xx < maxEcCount; xx++) {
		for (var t = 0; t < rsBlocks.length; t++) {
			if (xx < ecdata[t].length) {
				data[index++] = ecdata[t][xx];
			}
		}
	}

	return data;

};

module.exports = QRCode;

}},c={};const r=n=>{if(!c[n]){const x={exports:{}};c[n]=x;m[n](x,x.exports,r)}return c[n].exports};return r("./index")})();

// ================= web server (no npm packages) =================
const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
// รหัสผู้จัด: HOST_KEY หรือ ADMIN_KEY (ชื่อเดิมของ service Quiz Live)
const KEY = process.env.HOST_KEY || process.env.ADMIN_KEY || crypto.randomBytes(3).toString('hex');
const lan = () => { for (const l of Object.values(os.networkInterfaces())) for (const a of l) if (a.family === 'IPv4' && !a.internal) return a.address; return 'localhost'; };
const okKey = k => { const a = Buffer.from(String(k || '')), b = Buffer.from(KEY); return a.length === b.length && crypto.timingSafeEqual(a, b); };
function joinUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const h = req.headers.host || '';
  if (/^(localhost|127\.)/.test(h)) return `http://${lan()}:${PORT}`;
  return `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${h}`;
}
function qr(text) {
  const q = new QRCode(-1, 0); q.addData(text); q.make();
  const n = q.getModuleCount(), rows = [];
  for (let r = 0; r < n; r++) { let s = ''; for (let c = 0; c < n; c++) s += q.isDark(r, c) ? 1 : 0; rows.push(s); }
  return rows;
}
const pages = {};
function page(res, name) {
  const send = buf => { res.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(buf); };
  if (pages[name] && !process.env.DEV) return send(pages[name]);
  fs.readFile(path.join(PUB, name), (e, b) => { if (e) { res.writeHead(500); return res.end('error'); } pages[name] = b; send(b); });
}
function json(res, code, o) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); }
function body(req, max, cb) {
  let b = '', big = false; req.setEncoding('utf8');
  req.on('data', d => { if (b.length < max) b += d; else big = true; });
  req.on('end', () => { if (big) return cb(null, 'ข้อมูลใหญ่เกินไป'); try { cb(JSON.parse(b || '{}')); } catch { cb(null, 'ข้อมูลไม่ถูกต้อง'); } });
}

const phones = new Map(), hosts = new Set(), all = new Set();
const game = new Bingo((id, m) => phones.get(id)?.send(m), m => { const s = JSON.stringify(m); for (const h of hosts) h.raw(s); });
game.unbind = id => { const c = phones.get(id); if (c) { phones.delete(id); c.id = 0; } };

// ---------- กันหลุด: จอใหญ่เก็บสำเนาไว้ แล้วส่งคืนเมื่อเซิร์ฟเวอร์รีสตาร์ต ----------
const BOOT = crypto.randomBytes(6).toString('hex');
let hold = true; // หลังเปิดเครื่องใหม่ รอจอใหญ่ส่งข้อมูลคืนก่อน (ไม่เกิน 20 วิ)
function release() { if (!hold) return; hold = false; for (const c of all) if (c.held) { const m = c.held; c.held = null; c.onmsg(m); } }
setTimeout(release, 20000);
const empty = () => ![...game.players.values()].some(p => !p.bot) && !game.called.length;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  if (p === '/') return page(res, 'phone.html');
  if (p === '/health' || p === '/healthz') return res.end('ok');
  if (p === '/themes.js') return page(res, 'themes.js');
  if (['/screen', '/caller', '/qr', '/winners.csv', '/api/backup', '/api/restore'].includes(p)) {
    if (!okKey(u.searchParams.get('key'))) {
      if (p.startsWith('/api')) return json(res, 403, { error: 'รหัสผู้จัดไม่ถูกต้อง' });
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('รหัสผู้จัดไม่ถูกต้อง: เปิดลิงก์แบบเต็ม เช่น /screen?key=รหัสผู้จัด');
    }
    if (p === '/screen') return page(res, 'screen.html');
    if (p === '/caller') return page(res, 'caller.html');
    if (p === '/qr') return json(res, 200, qr(String(u.searchParams.get('t') || '').slice(0, 300)));
    if (p === '/winners.csv') { res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="bingo-winners.csv"' }); return res.end(game.csv()); }
    if (p === '/api/backup') return json(res, 200, { boot: BOOT, g: empty() ? null : game.dump() });
    if (p === '/api/restore' && req.method === 'POST') return body(req, 4e6, (d, err) => {
      let done = false;
      if (!err && d && d.g && d.boot !== BOOT && empty() && game.restore(d.g)) {
        done = true; console.log('  กู้ข้อมูลจากจอใหญ่:', game.players.size, 'ผู้เล่น,', game.called.length, 'เลข');
        for (const c of all) if (!hosts.has(c) && c.id) { c.id = 0; c.send({ t: 're' }); }
      }
      release(); json(res, 200, { ok: true, restored: done, boot: BOOT });
    });
  }
  res.writeHead(404); res.end('Not found');
});

class Conn {
  constructor(sock) {
    this.s = sock; this.buf = Buffer.alloc(0); this.alive = true; this.id = 0; this.onmsg = () => {}; this.onclose = () => {};
    sock.setNoDelay(true); sock.setTimeout(0);
    sock.on('data', d => this.data(d)); sock.on('error', () => sock.destroy()); sock.on('close', () => this.onclose());
  }
  frame(op, data) {
    if (this.s.destroyed || this.s.writableLength > 4e6) return;
    const n = data.length;
    const h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
    this.s.write(Buffer.concat([h, data]));
  }
  raw(s) { this.frame(1, Buffer.from(s)); }
  send(m) { this.raw(JSON.stringify(m)); }
  data(d) {
    this.alive = true; this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 2) {
      const op = this.buf[0] & 15, fin = this.buf[0] & 128, masked = this.buf[1] & 128; let n = this.buf[1] & 127, o = 2;
      if (n === 126) { if (this.buf.length < 4) return; n = this.buf.readUInt16BE(2); o = 4; }
      if (n === 127 || n > 4096 || !masked || !fin) return this.s.destroy();
      if (this.buf.length < o + 4 + n) return;
      const k = this.buf.subarray(o, o + 4), p = Buffer.from(this.buf.subarray(o + 4, o + 4 + n));
      for (let i = 0; i < n; i++) p[i] ^= k[i & 3];
      this.buf = this.buf.subarray(o + 4 + n);
      if (op === 8) { this.frame(8, Buffer.alloc(0)); return this.s.end(); }
      if (op === 9) this.frame(10, p);
      if (op === 1) { let m; try { m = JSON.parse(p.toString()); } catch { continue; } if (m && typeof m === 'object') this.onmsg(m); }
    }
  }
}

server.on('upgrade', (req, sock) => {
  const u = new URL(req.url, 'http://x'), k = req.headers['sec-websocket-key'];
  if (u.pathname !== '/ws' || !k) return sock.destroy();
  const isHost = u.searchParams.has('key');
  if (isHost && !okKey(u.searchParams.get('key'))) return sock.destroy();
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
    crypto.createHash('sha1').update(k + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  const c = new Conn(sock); all.add(c);
  if (isHost) {
    hosts.add(c); const url = joinUrl(req);
    c.send({ t: 'info', url, qr: qr(url) }); c.send(game.list()); c.send(game.hostState());
    c.onmsg = m => {
      const v = m.ver === game.ver; // ver stops a double tap from calling two numbers
      if (m.t === 'start') game.start();
      if (m.t === 'draw' && v) game.draw();
      if (m.t === 'pick' && v) game.pick(m.n);
      if (m.t === 'undo' && v) game.undo();
      if (m.t === 'cont' && v) game.cont();
      if (m.t === 'round') game.nextRound(m.pat, m.need);
      if (m.t === 'setup') game.setup(m.pat, m.need, m.theme, m.mode);
      if (m.t === 'auto') game.setAuto(m.sec);
      if (m.t === 'newgame') { game.newGame(); game.tell(); }
      if (m.t === 'bots') game.addBots(m.n);
      if (m.t === 'nobots') game.removeBots();
      if (m.t === 'kick') game.kick(m.id);
      if (m.t === 'reset') game.resetPlayers();
    };
    c.onclose = () => { hosts.delete(c); all.delete(c); };
  } else {
    c.onmsg = m => {
      if (m.t === 'join' && !c.id && hold) { c.held = m; return; }
      if (m.t === 'join' && !c.id) {
        const p = game.join(m.name, typeof m.token === 'string' ? m.token : '');
        if (!p) return c.send({ t: 'again' });
        const old = phones.get(p.id); c.id = p.id; phones.set(p.id, c);
        if (old && old !== c) old.s.destroy();
        game.hello(p);
      }
      if (c.id && phones.get(c.id) === c && m.t === 'mark') { if (game.mark(c.id, m.i)) c.send({ t: 'marked', i: +m.i, miss: game.players.get(c.id).miss }); else c.send({ t: 'nomark', i: +m.i }); }
      if (c.id && phones.get(c.id) === c && m.t === 'unmark') { game.unmark(c.id, m.i); c.send({ t: 'marked', i: -1, miss: game.players.get(c.id)?.miss }); }
      if (c.id && phones.get(c.id) === c && m.t === 'bingo') { const r = game.claim(c.id); if (r !== 'ok') c.send({ t: 'claim', r }); }
      if (c.id && phones.get(c.id) === c && m.t === 'name' && game.phase === 'lobby') { const p = game.players.get(c.id), n = Bingo.clean(m.name); if (p && n) { p.name = n; game.dirty = true; game.hello(p); } }
    };
    c.onclose = () => { all.delete(c); if (c.id && phones.get(c.id) === c) { phones.delete(c.id); game.leave(c.id); } };
  }
});
setInterval(() => { for (const c of all) { if (!c.alive) { c.s.destroy(); continue; } c.alive = false; c.frame(9, Buffer.alloc(0)); } }, 20000);
setInterval(() => { const s = '{"t":"hb"}'; for (const c of all) if (!hosts.has(c)) c.raw(s); }, 10000);

server.listen(PORT, () => {
  console.log('\n  BINGO พร้อมแล้ว!\n');
  console.log(`  จอใหญ่        : http://localhost:${PORT}/screen?key=${KEY}`);
  console.log(`  รีโมตเรียกเลข  : http://localhost:${PORT}/caller?key=${KEY}`);
  console.log(`  ผู้เล่น        : http://${lan()}:${PORT}`);
  console.log(`  รหัสผู้จัด      : ${KEY}\n`);
});
