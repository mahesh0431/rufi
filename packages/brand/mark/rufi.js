// The Rufi mark. Not under the Apache License: the Rufi name and everything in
// packages/brand/mark/ belong to mahesh0431. All rights reserved. See TRADEMARKS.md.

// Rufi, the living page: a sheet of paper that rises from the bottom edge, its top right corner folded over, with two calm eyes.
// The one source for the mark: palette, expression, size and ground are options; nothing is drawn twice.
// A plain ES module with no dependencies: the website, the app and the build script all import it.
// The moving page is on a 120 grid. A pose is a few numbers, shape() turns them into paths, and live() moves the numbers with springs.

// ---- palettes: the ground (bg), the page (paper), the fold (accent), the eyes (ink); rim: how strong the pale line at the ground's edge is;
// line, lineAt: the fine line around a page with no ground, and how strong it is; cast, castAt, foldAt: the app icon's soft shadow, how
// strong it is under the page, and under the fold ----
const PALETTES = {
  light: { name: 'Midnight & Marigold', bg: '#1E2638', paper: '#FAF5EB', accent: '#F2AC3B', ink: '#1B2028', line: '#D2C5A9', lineAt: 1, cast: '#060912', castAt: 0.34, foldAt: 0.26 },
  dark:  { name: 'Quiet Paper',         bg: '#10141C', paper: '#DFD7C8', accent: '#EDA434', ink: '#1B2028', rim: 0.1, line: '#F0E9DC', lineAt: 0.35, cast: '#000000', castAt: 0.5, foldAt: 0.3 },
};

// the app icon's light from above: a palette's colour and the two it runs between, top to bottom; any other colour stays flat
const TONES = {
  '#1E2638': ['#4DB8FF', '#1878F2'], '#FAF5EB': ['#FFFEFA', '#F7F0E3'], '#F2AC3B': ['#FFD257', '#F79A17'],
  '#10141C': ['#103463', '#060D1C'], '#DFD7C8': ['#F7F1E6', '#DCD3C4'], '#EDA434': ['#FBC552', '#EC9420'],
  '#F2F2F2': ['#FAFAFA', '#DEDEDE'], '#A6A6A6': ['#A9A9A9', '#8C8C8C'],   // the greys iOS tints
};

// ---- the shape ----
const G = {
  left: 26, right: 94,      // the page's sides
  corner: 17,               // the rounding of its free corner
  end: 5,                   // the rounding of the crease's two ends
  tip: 12,                  // the rounding of the folded corner's tip
  bow: 0.95,                // how far the crease curves out
  eyesX: 57, eyesApart: 11.5 * (1 + 0.24 * 0.35),
  eyeWide: 1.24, eyeTall: 0.97,
  stroke: 1.4,              // a line of the eyes' own colour around them, so a closed eye keeps a soft edge
};

// ---- eyes: each is five numbers, so any form can turn smoothly into any other ----
// w: half the width; t, b: how far the top and the bottom are from the middle; d: how far the sides' middle sits below it; lid: how flat the top is
const EYE = {
  open:   { w: 3.6, t: 8.3, b: 8.3, d: 0, lid: 0 },
  tall:   { w: 3.8, t: 10.6, b: 8.7, d: 0, lid: 0 },     // the nearer eye of a tilted head
  calm:   { w: 3.6, t: 7.7, b: 8.2, d: 0, lid: 0.12 },
  soft:   { w: 3.8, t: 5.4, b: 8.1, d: 0.5, lid: 0.5 },   // the lid a little down: reading, sorry
  shut:   { w: 4.2, t: -4.6, b: 5.8, d: 5, lid: 0.9 },    // a blink, at its closed moment
  closed: { w: 4.9, t: -3.5, b: 4.9, d: 1.8, lid: 0 },    // asleep: a flat slit
  happy:  { w: 4.8, t: 4.4, b: -2.7, d: 2.8, lid: 0 },    // ^ ^, for a moment only
};

// ---- expressions ----
// The pose: h: how far the page stands out of the edge; s: the fold's size; lift: how far the fold turns up; ey: the eyes below the
// page's top; tilt, x: the lean; el: each eye's own height; look: where the eyes look. eye: an EYE form, or [left, right].
// then: the form the eyes settle in after `after` ms, so ^ ^ never stays. motion: the CSS moves (motion.css) when live() is not running.
// live() also uses gaze, blink, twitch, enter (a first beat of the fold) and quiet (nothing but a blink).
const BASE = { h: 86, s: 23, lift: 0, ey: 42, tilt: 0, x: 0, el: [0, 0], look: [0, 0], eye: 'open' };
const EXPRESSIONS = {
  calm:      { name: 'Calm',            motion: 'blink twitch', gaze: 'follow', blink: 1, twitch: 1, use: 'The logo; idle' },
  hello:     { name: 'Hello',           motion: 'blink perk rise', h: 98, s: 26, lift: 0.05, ey: 45, gaze: 'follow', blink: 1, enter: 'perk', use: 'First run, a new chat' },
  listening: { name: 'Listening',       motion: 'blink voice rise', h: 101, s: 28, lift: 0.13, ey: 46, tilt: 4.6, eye: ['open', 'tall'], el: [0.5, -0.9], look: [1.4, -1.4], gaze: 'voice', blink: 1, enter: 'perk', use: 'You are speaking' },
  typing:    { name: 'You are typing',  motion: 'blink type rise', h: 92, ey: 43, look: [-2, 3], gaze: 'type', blink: 1, use: 'You are typing' },
  thinking:  { name: 'Thinking',        motion: 'blink think rise', h: 95, lift: 0.02, ey: 44, tilt: -4.4, eye: ['tall', 'open'], el: [-0.9, 0.5], gaze: 'think', blink: 1, use: 'The AI is working' },
  reading:   { name: 'Reading',         motion: 'blink read rise', h: 100, ey: 44, eye: 'soft', look: [0, 3], gaze: 'read', blink: 1, use: 'Reading a report you added' },
  found:     { name: 'Found something', motion: 'blink moment flutter rise', h: 102, s: 26, lift: 0.04, ey: 44, tilt: -4.4, x: -3, eye: 'happy', then: 'open', after: 1000, look: [1.5, 0], blink: 1, enter: 'flutter', use: 'Found the page: curious, not alarmed' },
  question:  { name: 'Question',        motion: 'blink perk rise', h: 97, s: 26, lift: 0.08, ey: 45, tilt: 5.5, eye: ['open', 'tall'], el: [0.5, -0.9], look: [2, -2], gaze: 'follow', blink: 1, enter: 'perk', use: 'Rufi needs you to decide' },
  done:      { name: 'Done',            motion: 'blink moment flutter hop', h: 97, s: 25, lift: 0.05, ey: 44, eye: 'happy', then: 'open', after: 1500, blink: 1, enter: 'hop', use: 'A job is finished' },
  playful:   { name: 'Playful',         motion: 'blink moment flutter rise', h: 98, s: 27, lift: 0.08, ey: 45, tilt: 4.6, eye: 'happy', then: 'open', after: 1200, gaze: 'follow', blink: 1, twitch: 1, enter: 'flutter', use: 'A light moment; rarely' },
  tip:       { name: 'Tip',             motion: 'blink perk rise', h: 94, s: 27, lift: 0.1, ey: 44, look: [4, -3], blink: 1, enter: 'perk', use: 'A hint' },
  steady:    { name: 'Steady',          motion: 'blink', s: 22, eye: 'calm', blink: 1, quiet: 1, use: 'A serious topic, a result: the same for every number' },
  sorry:     { name: 'Sorry',           motion: 'blink', h: 76, s: 20, ey: 40, eye: 'soft', look: [-2, 3], blink: 1, quiet: 1, use: 'Rufi could not do it' },
  sleepy:    { name: 'Sleepy',          motion: 'breathe', h: 60, s: 20, ey: 35, eye: 'closed', gaze: 'sleep', quiet: 1, use: 'About to pause' },
  resting:   { name: 'Resting',         motion: 'breathe', h: 37, s: 20, ey: 21, eye: 'closed', gaze: 'sleep', quiet: 1, use: 'Paused or offline' },
  alert:     { name: 'Alert',           motion: 'blink perk rise', h: 97, s: 26, lift: 0.05, ey: 44, eye: 'tall', then: 'open', after: 900, gaze: 'follow', blink: 1, enter: 'perk', use: 'Something new came in' },
};
// ---- peeks: the poses behind an edge of the screen, for peek(): a message box, a card, the top of the phone. The edge meets the
//      page at EDGE, so every expression the AI can choose fits there too ----
const EDGE = 96;
const PEEKS = {
  ducked:       { name: 'Ducked',        motion: '', h: 0, eye: 'calm', quiet: 1, use: 'Down behind the edge' },
  greeting:     { ...EXPRESSIONS.hello, name: 'Greeting', use: 'Behind the box of an empty chat, or the pairing card' },
  asking:       { ...EXPRESSIONS.question, name: 'Asking', h: 92, tilt: 4, lift: 0.12, use: 'Over the rim of its own question' },
  scanning:     { ...EXPRESSIONS.reading, name: 'Scanning', h: 96, gaze: 'scan', use: 'Behind the box while the AI works' },
  tucked:       { ...EXPRESSIONS.resting, name: 'Tucked', h: 57, use: 'Behind the box while Rufi can\'t be reached' },
  waiting:      { ...EXPRESSIONS.hello, name: 'Waiting', h: 95, tilt: 3, look: [1, 4], use: 'Behind the card that waits for a first document' },
  reaching:     { ...EXPRESSIONS.hello, name: 'Reaching', h: 102, s: 28, lift: 0.14, tilt: 7, eye: 'tall', look: [7, 1], gaze: undefined, use: 'A file comes in on the right' },
  reachingLeft: { ...EXPRESSIONS.hello, name: 'Reaching left', h: 102, s: 28, lift: 0.14, tilt: -7, eye: 'tall', look: [-7, 1], gaze: undefined, use: 'A file comes in on the left' },
  hanging:      { ...EXPRESSIONS.calm, name: 'Hanging', s: 25, ey: 41, use: 'Down from the top of the phone, with hang' },
};
const ALL = { ...EXPRESSIONS, ...PEEKS };
const poseOf = (x) => ({ ...BASE, ...x });

// ---- helpers ----
let uid = 0;
const f = (n) => +n.toFixed(2);
const at = (x, y) => f(x) + ' ' + f(y);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const toward = ([ax, ay], [bx, by], r) => { const l = Math.hypot(bx - ax, by - ay) || 1; return [ax + (bx - ax) / l * r, ay + (by - ay) / l * r]; };
const formsOf = (e) => (Array.isArray(e) ? e : [e, e]).map((k) => EYE[k]);
// a box's four corners as smooth curves with no kink where they start, clockwise from the top right; r: the radius. Fitted to Apple's icon shape
function corners(left, top, right, bottom, r) {
  const reach = r * 1.336, steps = 48, ease = (n) => reach * (1 - n ** (2 / 2.8));
  const turn = (x, y, sx, sy, across) => {
    let d = '';
    for (let i = 0; i <= steps; i++) {
      const t = i / steps * Math.PI / 2, u = ease(Math.sin(t)), v = ease(Math.cos(t));
      d += 'L' + (across ? at(x + sx * u, y + sy * v) : at(x + sx * v, y + sy * u));
    }
    return d;
  };
  return [turn(right, top, -1, 1, true), turn(right, bottom, -1, -1, false), turn(left, bottom, 1, -1, true), turn(left, top, 1, 1, false)];
}
const SQUIRCLE = 'M' + corners(0, 0, 120, 120, 30.5).join('').slice(1) + 'Z';
const CIRCLE = 'M60 0A60 60 0 0 1 60 120A60 60 0 0 1 60 0Z';

// a pill with straight sides and round caps; a lid flattens the top cap
function eyePath(cx, cy, { w, t, b, d, lid }) {
  const ey = cy + d, q = 0.4477;
  const cap = (y, rx, s) => {
    const H = y - ey, ry = Math.sign(H) * Math.min(rx, Math.abs(H)), e = y - ry;
    return `L${at(cx - s * w, e)}C${at(cx - s * w, y - ry * q)} ${at(cx - s * (w - rx * q), y)} ${at(cx - s * (w - rx), y)}`
      + `L${at(cx + s * (w - rx), y)}C${at(cx + s * (w - rx * q), y)} ${at(cx + s * w, y - ry * q)} ${at(cx + s * w, e)}L${at(cx + s * w, ey)}`;
  };
  return `M${at(cx - w, ey)}` + cap(cy - t, w * (1 - 0.6 * clamp(lid, 0, 1)), 1) + cap(cy + b, w, -1) + 'Z';
}

// ---- a pose's numbers as paths ----
// n: the pose's h, s, lift, ey, tilt and x, with dx, dy (the look), el, forms (the eyes' numbers), and in live() turn (the fold
// trailing a move, in degrees) and stretch (1: none)
function shape(n) {
  const { left: L, right: R } = G, { h, s, turn = 0, stretch = 1 } = n, y = 120 - h, small = clamp(s / 23, 0.3, 1);
  const A = [R - s, y], B = [R, y + s], M = [R - s / 2, y + s / 2];   // the crease's ends and its middle
  const K = [M[0] + Math.SQRT2 * G.bow, M[1] - Math.SQRT2 * G.bow], end = G.end * small, tip = G.tip * small;
  // the page is one outline, with the crease as part of it
  const crease = `${at(A[0] - end, y)}Q${at(...A)} ${at(...toward(A, K, end))}Q${at(...K)} ${at(...toward(B, K, end))}Q${at(...B)} ${at(R, B[1] + end)}`;
  const page = `M${L} 240V${f(y + G.corner)}Q${at(L, y)} ${at(L + G.corner, y)}L${crease}V240Z`;
  // the fold is the page's own corner turned over the crease. It is cut by the page's outline, so it never sticks out
  const lift = clamp(n.lift, -0.03, 0.45), up = Math.max(0, lift), a = turn * Math.PI / 180, r = s / 2 * (1 - 2 * lift);
  const T = [M[0] - r * Math.cos(a) - r * Math.sin(a), M[1] - r * Math.sin(a) + r * Math.cos(a)];
  const fold = (X, Y) => {
    const cut = (P) => { const l = Math.hypot(P[0] - X, P[1] - Y) || 1, k = Math.min(tip / l, 0.5); return [X + (P[0] - X) * k, Y + (P[1] - Y) * k]; };
    const a1 = cut(A), b1 = cut(B), bow = up * s * 0.2;
    return `M${at(...A)}L${at(R + 4, y - 4)}L${at(...B)}Q${at((B[0] + b1[0]) / 2, (B[1] + b1[1]) / 2 + bow)} ${at(...b1)}`
      + `Q${at(X, Y)} ${at(...a1)}Q${at((A[0] + a1[0]) / 2 - bow, (A[1] + a1[1]) / 2)} ${at(...A)}Z`;
  };
  // looking to a side, both eyes get a little narrower, the far one more
  const u = clamp(n.dx / 8, -1, 1);
  const eyes = n.forms.map((e, i) => {
    const tall = 1 + (G.eyeTall - 1) * clamp(Math.min(e.t, e.b) / 7, 0, 1), far = i ? u > 0 : u < 0;
    const w = e.w * G.eyeWide * (1 - 0.07 * Math.abs(u) - (far ? 0.06 * Math.abs(u) : 0));
    return eyePath(G.eyesX + (i ? 1 : -1) * G.eyesApart + n.dx, y + n.ey + n.dy + n.el[i], { ...e, w, t: e.t * tall, b: e.b * tall });
  });
  const wide = 1 / Math.sqrt(stretch);
  const move = (n.x || n.tilt ? `translate(${f(n.x)} 0) rotate(${f(n.tilt)} 60 130)` : '')
    + (stretch === 1 ? '' : ` translate(60 120) scale(${wide.toFixed(4)} ${stretch.toFixed(4)}) translate(-60 -120)`);
  return { page, fold: fold(...T), shade: fold(T[0] - 1 - up * 4, T[1] + 1 + up * 6), shadeOpacity: f(0.14 + up * 0.08), eyes, move, middle: M };
}
const shapeOf = (p, eye = p.eye) => shape({ ...p, dx: p.look[0], dy: p.look[1], forms: formsOf(eye) });

// ---- the mark ----
function mark(p, P, id) {
  const s = shapeOf(p), [mx, my] = s.middle;
  const eyes = (paths, cls, hidden) => `<g class="eyes${cls}"${hidden ? ' opacity="0"' : ''}>${paths.map((d) => `<path class="eye" d="${d}"/>`).join('')}</g>`;
  // the CSS moves turn the fold about its crease: inside .flap, x runs along the crease and y across it
  return `<g class="page"${s.move ? ` transform="${s.move}"` : ''}><g class="all"><path class="sheet" d="${s.page}" fill="${P.paper}"/>`
    + `<g class="folded" clip-path="url(#${id}p)"><g transform="translate(${at(mx, my)}) rotate(45)"><g class="flap"><g transform="rotate(-45) translate(${at(-mx, -my)})">`
    + `<path class="shade" d="${s.shade}" fill="${P.ink}" opacity="${s.shadeOpacity}"/><path class="fold" d="${s.fold}" fill="${P.accent}"/></g></g></g></g>`
    + `<g fill="${P.ink}" stroke="${P.ink}" stroke-width="${G.stroke}" stroke-linejoin="round">`
    + eyes(s.eyes, p.then ? ' moment' : '') + (p.then ? eyes(shapeOf(p, p.then).eyes, ' settled', true) : '') + `</g></g></g>`;
}

// The still icon uses a 1024 grid. The paper ends inside the glass, so the sky shows through below it.
function icon(P, id, tile) {
  const dark = P.bg === PALETTES.dark.bg, tinted = P.bg === 'none';
  const page = 'M182 950V346.2C182 245.164 255.164 172 356.2 172H602.44Q630 172 657.56 194.048Q748.72 265.28 819.952 356.44Q842 384 842 411.56V950Z';
  const fold = 'M621.732 132V303.228C621.732 361.104 652.896 392.268 710.772 392.268H882V132Z';
  const gradient = (key, [x1, y1, x2, y2], stops) => {
    const colours = stops.map(([colour, opacity = 1, offset], i) =>
      `<stop offset="${offset ?? i / (stops.length - 1)}" stop-color="${colour}" stop-opacity="${opacity}"/>`);
    return `<linearGradient id="${id}${key}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${colours.join('')}</linearGradient>`;
  };
  const light = (key, line, colour) => gradient(key, line, (TONES[colour.toUpperCase()] || [colour, colour]).map((c) => [c]));
  const filter = (key, effect) => `<filter id="${id}${key}" filterUnits="userSpaceOnUse" x="-300" y="-300" width="1624" height="1700" color-interpolation-filters="sRGB">${effect}</filter>`;
  const shadow = (key, dy, blur, colour, opacity) => filter(key, `<feDropShadow dx="0" dy="${dy}" stdDeviation="${blur}" flood-color="${colour}" flood-opacity="${opacity}"/>`);
  const ref = (key) => `url(#${id}${key})`;
  const glow = dark ? '#3E9BFF' : '#D8F2FF';
  const sky = (key) => `<rect x="-200" y="-200" width="1424" height="1424" fill="${ref(key)}"/>`;
  const defs = [
    light('paper', [0, 172, 0, 792], P.paper), light('fold', [757.2, 235.6, 621.732, 392.268], P.accent),
    `<clipPath id="${id}page"><path d="${page}"/></clipPath>`,
    shadow('corner', 9, 11, tinted ? P.cast : '#6B4300', 0.3),
  ];
  if (!tinted) defs.push(
    light('sky', [0, 0, 0, 1024], P.bg),
    `<radialGradient id="${id}glow" gradientUnits="userSpaceOnUse" cx="512" cy="60" r="760"><stop stop-color="${glow}" stop-opacity="${dark ? 0.3 : 0.55}"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>`,
    shadow('shadow', 14, 26, dark ? '#000612' : '#083A8C', dark ? 0.6 : 0.3),
    filter('cast', '<feGaussianBlur stdDeviation="26"/>'),
  );
  const scene = (tinted ? '' : sky('sky') + sky('glow'))
    + `<path d="${page}" fill="${ref('paper')}"${tinted ? '' : ` filter="${ref('shadow')}"`}/>`
    + `<g clip-path="${ref('page')}"><path d="${fold}" fill="${ref('fold')}" filter="${ref('corner')}"/></g>`;
  const calm = poseOf(EXPRESSIONS.calm), eyes = shapeOf(calm).eyes;
  const face = `<g transform="translate(512 582) scale(9.7) translate(${-G.eyesX} ${calm.h - 120 - calm.ey})" fill="${P.ink}" stroke="${P.ink}" stroke-width="${G.stroke}" stroke-linejoin="round">`
    + eyes.map((d) => `<path d="${d}"/>`).join('') + '</g>';

  // The glass casts a shadow above its rim. Below it, blur a slightly wider copy of the scene without the eyes.
  const cast = tinted ? '' : `<rect x="-60" y="708" width="1144" height="400" fill="${dark ? '#000A1E' : '#0A3C92'}" opacity=".36" filter="${ref('cast')}"/>`;
  const pane = tinted ? [['#EAEAEA', 0.65], ['#ACACAC', 0.6], ['#777777', 0.55]]
    : dark ? [['#62AEFF', 0.52], ['#2F78D6', 0.58], ['#164A94', 0.7]] : [['#DCEBFF', 0.62], ['#96CAFF', 0.6], ['#3E9BFB', 0.62]];
  const band = (height, key) => `<rect x="-60" y="712" width="1144" height="${height}" fill="${ref(key)}"/>`;
  const side = dark ? 0.55 : 0.9, centre = dark ? 0.95 : 1;
  defs.push(
    `<clipPath id="${id}glass"><rect x="-60" y="712" width="1144" height="400"/></clipPath>`,
    filter('frost', '<feGaussianBlur stdDeviation="46"/>'),
    gradient('tint', [0, 712, 0, 1024], pane),
    gradient('sheen', [0, 712, 0, 832], [['#fff', dark ? 0.3 : 0.6], ['#fff', dark ? 0.1 : 0.22, 0.34], ['#fff', 0]]),
    gradient('lip', [0, 0, 1024, 0], [['#fff', side], ['#fff', centre, 0.3], ['#fff', centre, 0.7], ['#fff', side]]),
  );
  const glass = `<g clip-path="${ref('glass')}"><g filter="${ref('frost')}"><g transform="translate(512 712) scale(1.07 1) translate(-512 -712)">${scene}</g></g>`
    + band(400, 'tint') + band(120, 'sheen') + band(12, 'lip')
    + `<rect x="-60" y="724" width="1144" height="5" fill="${tinted ? '#888888' : dark ? '#0B3A78' : '#4FA9F5'}" opacity=".28"/></g>`;
  // With no sky the blurred copy is translucent. Stop the sharp paper at the rim.
  if (tinted) defs.push(`<clipPath id="${id}above"><rect width="1024" height="712"/></clipPath>`);
  const above = tinted ? `<g clip-path="${ref('above')}">${scene}</g>` : scene;
  let art = above + cast + face + glass;
  if (tile) {
    const edge = 'M' + corners(0, 0, 1024, 1024, 260).join('').slice(1) + 'Z';
    defs.push(`<clipPath id="${id}tile"><path d="${edge}"/></clipPath>`,
      gradient('rim', [0, 0, 0, 1024], [['#fff'], ['#888'], ['#fff']]));
    art = `<g clip-path="${ref('tile')}">${art}<path d="${edge}" fill="none" stroke="${ref('rim')}" stroke-opacity=".28" stroke-width="10"/></g>`;
  }
  return `<defs>${defs.join('')}</defs>${art}`;
}
const palette = (p) => ({ ...PALETTES.light, ...(typeof p === 'string' ? PALETTES[p] : p) });

// ---- a complete <svg>. opts: { palette, expression, size, ground: 'none'|'tile'|'circle'|'square', motion }
//      motion: false = still; a string of class names (e.g. 'blink perk') = your own motion; omitted = the expression's.
//      The calm mark on a tile or a square is the app icon: behind frosted glass, always still ----
function svg({ palette: colours = 'light', expression = 'calm', size = 256, ground = 'none', motion } = {}) {
  const x = EXPRESSIONS[expression] || EXPRESSIONS.calm, p = poseOf(x), P = palette(colours), id = 'rufi' + uid++;
  const isIcon = x === EXPRESSIONS.calm && (ground === 'tile' || ground === 'square');
  const moves = motion === false || isIcon ? '' : typeof motion === 'string' ? motion : x.motion;
  const cls = ['rufi', ...moves.split(' ').filter(Boolean).map((m) => 'm-' + m)].join(' ');
  const open = (box, w) => `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" viewBox="${box}" width="${w}" height="${size}" role="img" aria-label="Rufi">`;
  if (isIcon) return open('0 0 1024 1024', size) + icon(P, id, ground === 'tile') + '</svg>';
  const inner = mark(p, P, id), page = `<clipPath id="${id}p"><path class="cut" d="${shapeOf(p).page}"/></clipPath>`;
  if (ground === 'none') {
    // the page alone, cut straight below the eyes; the box holds the whole pose, a leaning one too
    const y = 120 - p.h, side = 4 + Math.abs(p.tilt) * 2 + Math.abs(p.x), top = f(Math.min(30, y - 4 - Math.abs(p.tilt) / 2)), low = f(Math.max(106, y + p.ey + 12));
    const left = f(G.left - side), w = f(G.right - G.left + 2 * side), h = f(low - top);
    return open(`${left} ${top} ${w} ${h}`, Math.round(size * w / h)) + `<defs>${page}</defs>${inner}</svg>`;
  }
  const edge = ground === 'circle' ? CIRCLE : ground === 'square' ? 'M0 0H120V120H0Z' : SQUIRCLE;
  // the rim stays at least a pixel wide, so a small dark mark keeps its edge too; a system that cuts a square one draws its own
  const rim = P.rim && ground !== 'square' ? `<path class="rim" d="${edge}" fill="none" stroke="#FFFFFF" stroke-opacity="${P.rim}" stroke-width="${f(Math.max(2, 240 / size))}"/>` : '';
  const cut = `<clipPath id="${id}"><path d="${edge}"/></clipPath>`;
  return open('0 0 120 120', size) + `<defs>${cut}${page}</defs>`
    + `<g clip-path="url(#${id})"><path class="ground" d="M0 0H120V120H0Z" fill="${P.bg}"/>${inner}${rim}</g></svg>`;
}

// ---- the page behind an edge of the screen. Put the drawing so its bottom (its top, when it hangs) is `depth` pixels behind the
//      edge: the edge covers the cut. opts: { palette, expression (EXPRESSIONS or PEEKS), width: the page's own width in pixels,
//      depth, hang: down from a top edge, its fold on the free lower corner and its eyes the right way up, part: 'page' (no eyes)
//      or 'eyes' alone, for a screen that moves them itself }. It doesn't move without live() ----
function peek({ palette: colours = 'light', expression = 'greeting', width = 176, depth = 20, hang = false, part } = {}) {
  const x = ALL[expression] || PEEKS.greeting, p = poseOf(x), P = palette(colours), id = 'rufi' + uid++, scale = width / (G.right - G.left);
  // a hanging page is drawn whole, down from its own cut
  const top = hang ? 120 - p.h - 14 : -14, low = hang ? 130 : EDGE + depth / scale, w = 136, tall = low - top;
  let inner = mark(p, P, id);
  const at0 = inner.indexOf('<g fill='), faceless = inner.slice(0, at0), face = inner.slice(at0);
  const cy = 120 - p.h + p.ey, eyes = hang ? `<g transform="translate(0 ${f(2 * cy)}) scale(1 -1)">${face.replace('</g></g></g>', '</g></g></g></g>')}` : face;
  // the edge's soft shade on the paper, just above it
  const shade = hang ? '' : `<rect x="-20" y="${EDGE - 8}" width="160" height="60" fill="url(#${id}s)"/>`;
  const page = faceless.replace('<path class="sheet"', `<path class="sheet" stroke="${P.line}" stroke-opacity="${P.lineAt}" stroke-width="${f(1.3 / scale)}"`)
    .replace(/(<g class="folded"[^>]*>)/, `$1${shade}`);
  inner = part === 'page' ? page + '</g></g>' : part === 'eyes' ? faceless.slice(0, faceless.indexOf('<path class="sheet"')) + eyes : page + eyes;
  const drawn = hang ? `<g transform="translate(0 ${f(top + low)}) scale(1 -1)">${inner}</g>` : inner;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="rufi" viewBox="-8 ${f(top)} ${w} ${f(tall)}" width="${f(w * scale)}" height="${f(tall * scale)}" role="img" aria-label="Rufi">`
    + `<defs><clipPath id="${id}p"><path class="cut" d="${shapeOf(p).page}"/></clipPath>`
    + `<linearGradient id="${id}s" x1="0" y1="${EDGE - 8}" x2="0" y2="${EDGE}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${P.ink}" stop-opacity="0"/><stop offset="1" stop-color="${P.ink}" stop-opacity="${P.rim ? 0.17 : 0.1}"/></linearGradient></defs>`
    + drawn + '</svg>';
}

// ---- the stencil: Rufi in one colour on an 18 px grid, for a menu bar or a control. state: 'ready', 'working' or 'asleep' ----
function stencil(state = 'ready', size = 18) {
  const y = { ready: 1.5, working: 0.5, asleep: 7.5 }[state], s = state === 'asleep' ? 3.5 : 4, low = state === 'working' ? 13.5 : 14.5;
  const box = (x, top, w, h) => {
    const q = Math.min(0.8, w / 2, h / 2);
    return `M${f(x + q)} ${top}h${f(w - 2 * q)}q${q} 0 ${q} ${q}v${f(h - 2 * q)}q0 ${q} ${-q} ${q}h${f(2 * q - w)}q${-q} 0 ${-q} ${-q}v${f(2 * q - h)}q0 ${-q} ${q} ${-q}z`;
  };
  const eyes = { ready: [6, 7.5, 2, 4], working: [7, 7.5, 2, 3], asleep: [5.5, 12, 2.5, 1] }[state], [ex, ...rest] = eyes;
  const page = `M7 ${y}H${14 - s}V${y + s}H14V${low}H4V${y + 3}Q4 ${y} 7 ${y}Z` + box(ex, ...rest) + box(ex + 4, ...rest);
  const fold = `M${15 - s} ${y}Q${15 - s / 2} ${y + s / 2 - 1} 14 ${y + s - 1}H${16 - s}q-1 0 -1 -1Z`;
  const ground = state === 'working' ? 'M1 15.5H5V17H1ZM7 15.5H11V17H7ZM13 15.5H17V17H13Z' : 'M1 15.5H17V17H1Z';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="${size}" height="${size}" fill="currentColor" role="img" aria-label="Rufi">`
    + `<path fill-rule="evenodd" d="${page}"/><path d="${fold}"/><path d="${ground}"/></svg>`;
}

// ---- the eyes follow the pointer: live() for the expression the mark was drawn with. follow(svgElement) starts it and
//      returns a function that stops it. Still under reduced motion. ----
function follow(svgEl, { max, expression = 'calm' } = {}) {
  if (!svgEl) return () => {};
  const r = live(svgEl, { expression, max });
  return () => r.stop();
}

// ---- live: one page that moves from expression to expression without a jump ----
// Use it on an <svg> made by svg() or peek(): const r = live(el, { expression: 'calm' }); r.set('thinking'); r.stop().
// Every number of the pose is a spring that moves toward its target, so a change of expression, a blink or a look at the pointer can
// start at any moment and still look smooth. With reduced motion Rufi goes straight to the settled pose (^ ^ is a moment, so it is
// left out) and does nothing by itself, also when the setting changes while it is shown. stop() leaves it in that pose.
const FORM = ['w', 't', 'b', 'd', 'lid'];
function live(svgEl, { expression = 'calm', pointer = true, max = 7 } = {}) {
  const part = (q) => svgEl.querySelector(q);
  const el = { page: part('.page'), sheet: part('.sheet'), cut: part('.cut'), folded: part('.folded'), fold: part('.fold'), shade: part('.shade') };
  const lids = [...svgEl.querySelectorAll('.eyes:not(.settled) .eye')];
  if (Object.values(el).some((e) => !e) || lids.length !== 2) return { set() {}, stop() {}, expression: undefined };
  part('.settled')?.remove();
  // the same drawing can be on the page twice; the outline that moves here is this one's own
  const id = 'rufi' + uid++ + 'p';
  el.cut.parentNode.id = id; el.folded.setAttribute('clip-path', `url(#${id})`);
  const reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
  let still = reduce?.matches ?? false;

  const spring = (x, w = 12, z = 1) => ({ x, v: 0, to: x, w, z });   // one number; w: how fast, z: damping (1 = no overshoot)
  const go = (c, to, w = c.w, z = c.z) => Object.assign(c, { to, w, z });
  const c = {
    h: spring(0, 10, 0.62), s: spring(23, 15, 0.5), lift: spring(0, 20, 0.42), ey: spring(42, 12, 0.9), tilt: spring(0, 8.5, 0.52), x: spring(0, 8, 0.8),
    dx: spring(0, 17), dy: spring(0, 17), turn: spring(0, 11, 0.34), stretch: spring(1, 19, 0.38), el0: spring(0, 11, 0.7), el1: spring(0, 11, 0.7),
  };
  const eyes = [0, 1].map(() => Object.fromEntries(FORM.map((k) => [k, spring(EYE.open[k], 17, 0.9)])));
  const all = [...Object.values(c), ...eyes.flatMap(Object.values)];
  let name, x, p, eye, shut = false, timers = [], raf, last, began = 0, ptrAt = -1e9;
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  const quit = () => { timers.forEach(clearTimeout); timers = []; shut = false; };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const look = (dx, dy, w = 17) => { go(c.dx, dx, w); go(c.dy, dy, w); };
  const idle = () => performance.now() - ptrAt > 2500;

  const eyesTo = (forms, w, z) => eyes.forEach((e, i) => FORM.forEach((k) => go(e[k], forms[i][k], w, z)));
  // the lids shut fast and open slower, with a little spring, into whatever form the eyes have by then
  function close(back) {
    shut = true; eyesTo(formsOf('shut'), 55, 1);
    later(95, () => { shut = false; eyesTo(formsOf(eye), back, 0.72); });
  }
  // smiling or sleeping eyes open through a blink, never by un-bending
  function setEye(next, w = 17) {
    const bent = eye === 'happy' || eye === 'closed', changed = eye !== next; eye = next;
    if (bent && changed && !still) close(26); else if (!shut) eyesTo(formsOf(next), w, 0.9);
  }
  function blink(n = 1) {
    if (shut || eye === 'closed' || eye === 'happy') return;
    close(27); if (!x.quiet) c.stretch.v -= 0.5;
    if (n > 1) later(240, () => blink(n - 1));
  }
  const blinks = () => later(rnd(2400, 5400), () => { blink(!x.quiet && Math.random() < 0.2 ? 2 : 1); blinks(); });

  // the fold turns up and settles; the crease stays where it is
  function flick(peak, ms, more = 4) {
    go(c.lift, peak, 32, 0.62); c.s.to = p.s + more;
    later(ms, () => { go(c.lift, p.lift, 21, 0.4); c.s.to = p.s; });
  }
  const flutter = () => { flick(0.42, 120, 5); later(285, () => flick(0.36, 110)); };
  const twitch = () => later(rnd(4200, 8600), () => { flick(0.13, 90, 1.5); twitch(); });
  const THINK = [[4.8, -4.2], [-4.8, -3.8], [2.5, -4.7]];
  const think = (n = 0) => { look(...THINK[n % 3], 11); if (n % 2) blink(); later(rnd(1100, 1600), () => think(n + 1)); };
  // a small glance now and then while the pointer rests
  const glance = () => later(rnd(2800, 5600), () => {
    if (idle()) { look(p.look[0] + rnd(-4, 4), p.look[1] + rnd(-2.5, 1.5)); later(rnd(700, 1300), () => { if (idle()) look(...p.look); }); }
    glance();
  });

  // the pose, then the moves Rufi makes by itself: none while still
  function settle() {
    const nap = x.gaze === 'sleep';
    for (const k of ['h', 's', 'lift', 'ey', 'tilt', 'x']) c[k].to = p[k];
    go(c.h, p.h, nap ? 5 : 10, nap ? 1 : x.quiet ? 0.95 : 0.62); go(c.lift, p.lift, x.quiet ? 9 : 20, x.quiet ? 1 : 0.42);
    c.tilt.w = nap ? 5 : 8.5; c.el0.to = p.el[0]; c.el1.to = p.el[1]; c.turn.to = 0; c.stretch.to = 1;
    look(...p.look); began = performance.now();
  }
  function moves() {
    if (still) return;
    if (x.blink) blinks();
    if (x.twitch) twitch();
    if (x.gaze === 'think') think();
    if (x.gaze === 'follow') glance();
  }
  function set(next) {
    const woke = eye === 'closed';
    name = ALL[next] ? next : 'calm'; x = ALL[name]; p = poseOf(x);
    quit(); settle(); setEye(still && x.then ? x.then : p.eye, woke || x.gaze === 'sleep' ? 9 : 17);
    if (still) return;
    if (x.then) later(x.after, () => setEye(x.then));
    if (x.enter === 'perk') flick(0.37, 130, 5);
    if (x.enter === 'flutter') flutter();
    if (x.enter === 'hop') { c.h.v += 150; c.stretch.v += 0.8; flutter(); }
    moves();
  }

  function step(k, dt) {
    if (still) { k.x = k.to; k.v = 0; return; }
    if (k.v === 0 && k.x === k.to) return;
    for (let n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n; n--;) { k.v += (k.w * k.w * (k.to - k.x) - 2 * k.z * k.w * k.v) * h; k.x += k.v * h; }
    if (Math.abs(k.v) < 1e-4 && Math.abs(k.to - k.x) < 1e-4) { k.x = k.to; k.v = 0; }
  }
  function draw() {
    const s = shape({
      h: c.h.x, s: c.s.x, lift: c.lift.x, ey: c.ey.x, tilt: c.tilt.x, x: c.x.x, dx: c.dx.x, dy: c.dy.x + clamp(c.h.v * 0.011, -2, 2),
      turn: c.turn.x, stretch: c.stretch.x, el: [c.el0.x, c.el1.x], forms: eyes.map((e) => Object.fromEntries(FORM.map((k) => [k, e[k].x]))),
    });
    el.page.setAttribute('transform', s.move); el.sheet.setAttribute('d', s.page); el.cut.setAttribute('d', s.page);
    el.fold.setAttribute('d', s.fold); el.shade.setAttribute('d', s.shade); el.shade.setAttribute('opacity', s.shadeOpacity);
    lids.forEach((e, i) => e.setAttribute('d', s.eyes[i]));
  }
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, now - (last ?? now - 16)) / 1000); last = now;
    if (!still) {
      let voice = 0;
      // reading: the eyes go along a line, then quickly back, one line lower; scanning: the same, slower; typing: the same, short
      const along = { read: [1080, 230, -5, 8], scan: [2100, 420, -5, 8], type: [900, 240, -4, 1] }[x.gaze];
      if (along) {
        const [line, back, from, to] = along, t = Math.max(0, now - began - 420);
        const n = Math.floor(t / (line + back)), u = (t % (line + back)) / line;
        c.dx.to = u < 1 ? from + (to - from) * u : from; c.dy.to = p.look[1] - 0.8 + (n % 3) * 0.9;
      }
      if (x.gaze === 'voice') voice = Math.sin(now / 173) * Math.sin(now / 457) * 4;
      c.stretch.to = x.gaze === 'sleep' ? 1 + Math.sin((now - began) / 620) * 0.05 : 1 + clamp(c.h.v * 0.0002, -0.035, 0.045);
      // the fold trails the eyes, the rise and the lean; quiet ones keep it still
      c.turn.to = x.quiet ? 0 : clamp(c.dx.x * 0.55 - c.dy.x * 0.3, -3.5, 3.5) + clamp(-c.h.v * 0.055, -6, 6) + clamp(-c.tilt.v * 0.14, -6, 6) + voice;
    }
    if (all.some((k) => k.v !== 0 || k.x !== k.to)) { all.forEach((k) => step(k, dt)); draw(); }
    raf = requestAnimationFrame(frame);
  }
  // the settled pose at once: when reduced motion turns on, and for stop()
  function land() {
    quit(); settle(); eye = x.then || p.eye; eyesTo(formsOf(eye));
    for (const k of all) { k.x = k.to; k.v = 0; }
    draw();
  }

  const move = (ev) => {
    if (x.gaze !== 'follow' || still) return;
    const [a, b] = lids.map((e) => e.getBoundingClientRect()), dx = ev.clientX - (a.left + b.right) / 2, dy = ev.clientY - (a.top + a.bottom) / 2;
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 280) * max;
    look(dx / d * k, dy / d * k * 0.7); ptrAt = performance.now();
    clearTimeout(move.t); move.t = setTimeout(() => look(...p.look), 2500);
  };
  const onReduce = () => { still = reduce.matches; clearTimeout(move.t); land(); moves(); };
  reduce?.addEventListener('change', onReduce);
  if (pointer) addEventListener('pointermove', move, { passive: true });

  // start from the page as it is drawn, so there is no jump; from here the springs do every move, not the CSS
  svgEl.setAttribute('class', 'rufi');
  set(expression);
  for (const k of ['h', 's', 'ey', 'tilt', 'x', 'dx', 'dy', 'el0', 'el1']) c[k].x = c[k].to;
  c.lift.x = p.lift; for (const e of eyes) for (const k of FORM) e[k].x = e[k].to;
  draw();
  raf = requestAnimationFrame(frame);
  return {
    set,
    get expression() { return name; },
    stop() { cancelAnimationFrame(raf); clearTimeout(move.t); removeEventListener('pointermove', move); reduce?.removeEventListener('change', onReduce); land(); },
  };
}

export { PALETTES, EXPRESSIONS, PEEKS, svg, peek, stencil, follow, live };
