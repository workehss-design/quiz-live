// ตัวละครของผู้เล่น (SVG) ใช้ร่วมกันทุกหน้า
(function () {
  const BODY = ['#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#748ffc', '#da77f2', '#f783ac', '#a1887f'];
  const BG = ['#fff3bf', '#d3f9d8', '#d0ebff', '#f3d9fa', '#ffe3e3', '#e9ecef'];
  const OPTS = {
    c: { label: 'สีตัว', n: BODY.length },
    b: { label: 'พื้นหลัง', n: BG.length },
    e: { label: 'ตา', n: 6 },
    m: { label: 'ปาก', n: 6 },
    h: { label: 'หมวก', n: 8 },
    a: { label: 'เครื่องประดับ', n: 5 }
  };
  const K = Object.keys(OPTS);

  function clean(a) {
    const o = {};
    for (const k of K) { const v = Math.floor(+((a || {})[k])); o[k] = v >= 0 && v < OPTS[k].n ? v : 0; }
    return o;
  }
  function random() { const o = {}; for (const k of K) o[k] = Math.floor(Math.random() * OPTS[k].n); return o; }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
    return `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, b)})`;
  }

  const EYES = [
    '<circle cx="39" cy="52" r="4.5" fill="#222"/><circle cx="61" cy="52" r="4.5" fill="#222"/>',
    '<circle cx="39" cy="51" r="9" fill="#fff"/><circle cx="61" cy="51" r="9" fill="#fff"/><circle cx="41" cy="53" r="4.5" fill="#222"/><circle cx="63" cy="53" r="4.5" fill="#222"/><circle cx="42.5" cy="51" r="1.5" fill="#fff"/><circle cx="64.5" cy="51" r="1.5" fill="#fff"/>',
    '<path d="M32 54q7-9 14 0M54 54q7-9 14 0" stroke="#222" stroke-width="3.5" fill="none" stroke-linecap="round"/>',
    '<circle cx="39" cy="52" r="5" fill="#222"/><path d="M55 52h12" stroke="#222" stroke-width="3.5" stroke-linecap="round"/>',
    '<path d="M33 49l11 6M44 49l-11 6M56 49l11 6M67 49l-11 6" stroke="#222" stroke-width="3" stroke-linecap="round"/>',
    '<path d="M39 45l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7zM61 45l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" fill="#f59f00" stroke="#222" stroke-width="1.2"/>'
  ];
  const MOUTH = [
    '<path d="M41 66q9 8 18 0" stroke="#222" stroke-width="3.5" fill="none" stroke-linecap="round"/>',
    '<path d="M39 64h22q0 13-11 13t-11-13z" fill="#5c1a1a"/><path d="M44 72q6-4 12 0q-2 5-6 5t-6-5z" fill="#ff8787"/>',
    '<path d="M41 66q9 6 18 0" stroke="#222" stroke-width="3.5" fill="none" stroke-linecap="round"/><path d="M47 69q3 8 6 0z" fill="#ff6b81"/>',
    '<ellipse cx="50" cy="69" rx="5" ry="6" fill="#5c1a1a"/>',
    '<path d="M42 68h16" stroke="#222" stroke-width="3.5" stroke-linecap="round"/>',
    '<path d="M40 65q10 10 20 0" stroke="#222" stroke-width="3.5" fill="#fff" stroke-linecap="round"/><path d="M45 66v4M50 67v4.5M55 66v4" stroke="#222" stroke-width="1.5"/>'
  ];
  const HAT = [
    '',
    '<path d="M50 4 36 30h28z" fill="#e64980"/><path d="M40 22h20M43 14h14" stroke="#ffd43b" stroke-width="3"/><circle cx="50" cy="5" r="4" fill="#ffd43b"/>',
    '<path d="M30 30l4-17 8 9 8-13 8 13 8-9 4 17z" fill="#fcc419" stroke="#e67700" stroke-width="2" stroke-linejoin="round"/><circle cx="50" cy="22" r="2.5" fill="#e03131"/>',
    '<path d="M24 31q0-19 26-19t26 19z" fill="#1c7ed6"/><path d="M60 31h26q0 5-8 5H60z" fill="#1864ab"/><circle cx="50" cy="12" r="3" fill="#1864ab"/>',
    '<path d="M24 32q0-22 26-22t26 22z" fill="#d6336c"/><rect x="22" y="28" width="56" height="8" rx="4" fill="#a61e4d"/><circle cx="50" cy="9" r="6" fill="#fff"/>',
    '<path d="M50 24l-14-9v18zM50 24l14-9v18z" fill="#f03e3e"/><circle cx="50" cy="24" r="4.5" fill="#c92a2a"/>',
    '<path d="M30 30q-6-14 4-22 0 12 6 18zM70 30q6-14-4-22 0 12-6 18z" fill="#c92a2a"/>',
    '<path d="M26 32h48l-5-16H31z" fill="#212529"/><rect x="22" y="30" width="56" height="5" rx="2" fill="#212529"/><rect x="31" y="22" width="38" height="4" fill="#e03131"/>'
  ];
  const ACC = [
    '',
    '<g fill="none" stroke="#222" stroke-width="2.5"><circle cx="39" cy="52" r="10"/><circle cx="61" cy="52" r="10"/><path d="M49 52h2M29 50l-6-2M71 50l6-2"/></g>',
    '<ellipse cx="32" cy="63" rx="6" ry="3.5" fill="#ff8fab" opacity=".75"/><ellipse cx="68" cy="63" rx="6" ry="3.5" fill="#ff8fab" opacity=".75"/>',
    '<path d="M50 62q-8-4-15 2 7 3 15-1 8 4 15 1-7-6-15-2z" fill="#3b2314"/>',
    '<path d="M28 47h44v9q-6 5-14 0l-2-4h-4l-2 4q-8 5-14 0z" fill="#111"/><path d="M33 49h8" stroke="#fff" stroke-width="2" opacity=".6"/>'
  ];

  function svg(a, size) {
    a = clean(a);
    const body = BODY[a.c];
    return `<svg viewBox="0 0 100 100" width="${size || 64}" height="${size || 64}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
      `<circle cx="50" cy="52" r="48" fill="${BG[a.b]}"/>` +
      `<path d="M50 22c22 0 34 16 34 38 0 20-14 32-34 32S16 80 16 60c0-22 12-38 34-38z" fill="${body}"/>` +
      `<path d="M24 74c5 11 14 18 26 18s21-7 26-18c-6 8-15 12-26 12s-20-4-26-12z" fill="${shade(body, .82)}"/>` +
      `<ellipse cx="38" cy="34" rx="8" ry="4" fill="#fff" opacity=".35"/>` +
      EYES[a.e] + MOUTH[a.m] + ACC[a.a] + HAT[a.h] + `</svg>`;
  }

  window.Avatar = { OPTS, KEYS: K, clean, random, svg };
  if (typeof module !== 'undefined') module.exports = window.Avatar;
})();
