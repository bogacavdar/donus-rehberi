// Saf hesap katmanı: tarayıcıya bağlı hiçbir şey yok, node ile denenebilir.
// Noktalar her yerde [lat, lon].

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export const APPROACH_M = 40;

export const MODES = {
  car: { alerts: [400, 150, 50], offRoute: 50, label: 'Araç' },
  foot: { alerts: [60, 20], offRoute: 35, label: 'Yürüyüş' },
};

export function dist(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) -
    Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Rota çizgisi + her noktanın baştan uzaklığı. */
export function makeLine(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + dist(points[i - 1], points[i]));
  return { points, cum, length: cum[cum.length - 1] };
}

/** Çizgi üzerinde baştan d metre ilerideki nokta. */
export function pointAt(line, d) {
  const { points, cum, length } = line;
  if (d <= 0) return points[0];
  if (d >= length) return points[points.length - 1];
  let i = 1;
  while (cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1];
  const t = seg ? (d - cum[i - 1]) / seg : 0;
  const a = points[i - 1], b = points[i];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Konumu çizginin [from, to] metre aralığına izdüşürür. */
export function snap(line, p, from = 0, to = Infinity) {
  const { points, cum } = line;
  const kx = Math.cos(rad(p[0])) * rad(1) * R, ky = rad(1) * R;
  let best = { off: Infinity, along: 0 };
  for (let i = 1; i < points.length; i++) {
    if (cum[i] < from || cum[i - 1] > to) continue;
    const ax = (points[i - 1][1] - p[1]) * kx, ay = (points[i - 1][0] - p[0]) * ky;
    const bx = (points[i][1] - p[1]) * kx, by = (points[i][0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.off) best = { off, along: cum[i - 1] + t * (cum[i] - cum[i - 1]) };
  }
  return best;
}

// ---- Dönüş metinleri ----

const DIR = {
  'uturn': { arrow: 'uturn', big: 'U DÖNÜŞÜ yap', say: 'U dönüşü yap' },
  'sharp right': { arrow: 'sharp-right', big: 'Keskin SAĞA dön', say: 'keskin sağa dön' },
  'right': { arrow: 'right', big: 'SAĞA dön', say: 'sağa dön' },
  'slight right': { arrow: 'slight-right', big: 'Hafif SAĞA dön', say: 'hafif sağa dön' },
  'straight': { arrow: 'straight', big: 'DÜZ devam et', say: 'düz devam et' },
  'slight left': { arrow: 'slight-left', big: 'Hafif SOLA dön', say: 'hafif sola dön' },
  'left': { arrow: 'left', big: 'SOLA dön', say: 'sola dön' },
  'sharp left': { arrow: 'sharp-left', big: 'Keskin SOLA dön', say: 'keskin sola dön' },
};

function describe(step) {
  const m = step.maneuver;
  const d = DIR[m.modifier] || DIR.straight;
  const side = /right/.test(m.modifier || '') ? ['SAĞDAKİ', 'SAĞDAN']
    : /left/.test(m.modifier || '') ? ['SOLDAKİ', 'SOLDAN'] : null;
  const both = (big) => ({ arrow: d.arrow, big, say: big.toLocaleLowerCase('tr') });

  switch (m.type) {
    case 'arrive': return { arrow: 'arrive', big: 'VARDIN', say: 'varış noktasına ulaştın' };
    case 'roundabout':
    case 'rotary':
      return m.exit
        ? { arrow: 'roundabout', exit: m.exit, big: `Döner kavşakta ${m.exit}. ÇIKIŞ`, say: `döner kavşakta ${m.exit}. çıkıştan çık` }
        : { arrow: 'roundabout', big: 'Döner kavşağa gir', say: 'döner kavşağa gir' };
    case 'on ramp': if (side) return both(`${side[0]} bağlantı yoluna gir`); break;
    case 'off ramp': if (side) return both(`${side[0]} çıkıştan çık`); break;
    case 'fork': if (side) return both(`Yol ayrımında ${side[1]} git`); break;
    case 'merge': return { arrow: d.arrow, big: 'Ana yola katıl', say: 'ana yola katıl' };
  }
  return d;
}

/** Bu adım kart olmalı mı? Düz devam yalnızca yanlış sapılabilecek kavşakta. */
function wantsCard(step) {
  const { type, modifier } = step.maneuver;
  if (['depart', 'exit roundabout', 'exit rotary', 'notification'].includes(type)) return false;
  if (['arrive', 'roundabout', 'rotary', 'merge'].includes(type)) return true;
  if (modifier && modifier !== 'straight') {
    // Yol adı değişirken hafif kıvrılma dönüş değildir.
    return !(type === 'new name' && /slight/.test(modifier));
  }
  const exits = (step.intersections?.[0]?.entry || []).filter(Boolean).length;
  return exits >= 2;
}

/** OSRM rotası → çizgi + dönüş kartları. */
export function buildRoute(osrm) {
  const steps = osrm.legs.flatMap((l) => l.steps);
  const points = [];
  const startIdx = [];
  for (const s of steps) {
    const pts = s.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    const last = points[points.length - 1];
    if (last && pts.length && dist(last, pts[0]) < 0.5) pts.shift();
    startIdx.push(last && dist(last, [s.maneuver.location[1], s.maneuver.location[0]]) < 0.5
      ? points.length - 1 : points.length);
    points.push(...pts);
  }
  const line = makeLine(points);

  const cards = [];
  steps.forEach((s, i) => {
    if (!wantsCard(s)) return;
    const at = line.cum[Math.min(startIdx[i], points.length - 1)];
    const isArrive = s.maneuver.type === 'arrive';
    // Döner kavşakta asıl girilecek yol, kavşaktan çıkılan yoldur.
    const exitIdx = ['roundabout', 'rotary'].includes(s.maneuver.type) &&
      /^exit/.test(steps[i + 1]?.maneuver.type || '') ? startIdx[i + 1] : null;
    const enterAt = exitIdx === null ? at : line.cum[exitIdx];
    cards.push({
      ...describe(s),
      type: s.maneuver.type,
      street: (exitIdx === null ? s : steps[i + 1]).name || '',
      at,
      turn: pointAt(line, at),
      approach: pointAt(line, at - APPROACH_M),
      enterAt,
      enter: pointAt(line, enterAt),
      after: isArrive ? null : pointAt(line, enterAt + APPROACH_M),
      bearingBefore: bearing(pointAt(line, at - 15), pointAt(line, at)),
      bearingAfter: isArrive ? null : bearing(pointAt(line, enterAt), pointAt(line, enterAt + APPROACH_M)),
    });
  });
  cards.forEach((c, i) => { c.gap = c.at - (i ? cards[i - 1].at : 0); });
  return { line, cards, distance: osrm.distance, duration: osrm.duration };
}

export function niceMeters(m) {
  if (m >= 1000) return { n: (m / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 }), unit: 'km', say: 'kilometre' };
  const n = m >= 100 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10);
  return { n: String(n), unit: 'm', say: 'metre' };
}

/**
 * Canlı takip. update() her GPS okumasında çağrılır, ekranda ne olacağını ve
 * söylenecek cümleyi döndürür. Ses ve ekran bilmez.
 */
export class Tracker {
  constructor(route, modeKey) {
    this.route = route;
    this.mode = MODES[modeKey];
    this.along = null;
    this.idx = 0;
    this.spoken = new Set();
    this.offCount = 0;
  }

  update(pos, accuracy = 10) {
    const { line, cards } = this.route;
    let s = this.along === null ? snap(line, pos)
      : snap(line, pos, this.along - 60, this.along + 400);
    // Yakın pencerede yoksa (tünel, GPS boşluğu) bütün rotaya bak.
    if (s.off > this.mode.offRoute) {
      const g = snap(line, pos);
      if (g.off < s.off) s = g;
    }

    const limit = this.mode.offRoute + Math.min(accuracy, 50);
    if (s.off > limit) {
      this.offCount++;
      return { state: this.offCount >= 3 ? 'off' : 'unsure', idx: this.idx, off: s.off };
    }
    this.offCount = 0;
    this.along = s.along;

    // Dönüş noktası 12 m geçildiyse sıradaki karta geç.
    while (this.idx < cards.length - 1 && this.along > cards[this.idx].at + 12) this.idx++;
    const card = cards[this.idx];
    const remain = Math.max(0, card.at - this.along);

    if (card.type === 'arrive' && remain < 20) {
      return { state: 'arrived', idx: this.idx, remain, along: this.along, say: 'Varış noktasına ulaştın.' };
    }
    return { state: 'on', idx: this.idx, remain, along: this.along, say: this.#alert(card, remain) };
  }

  #alert(card, remain) {
    const levels = this.mode.alerts;
    const hit = levels.filter((l) => remain <= l);
    if (!hit.length) return null;
    const level = Math.min(...hit);
    if (this.spoken.has(`${this.idx}:${level}`)) return null;
    // Geçilen büyük eşikler de söylenmiş sayılır; üst üste konuşmasın.
    hit.forEach((l) => this.spoken.add(`${this.idx}:${l}`));
    if (card.type === 'arrive') {
      const m = niceMeters(remain);
      return `${m.n} ${m.say} sonra varıyorsun.`;
    }
    const isLast = level === Math.min(...levels);
    // Kart eşiğin hemen üstünde açıldıysa aynı mesafeyi iki kez söyleme.
    levels.filter((l) => l > Math.min(...levels) && remain <= l * 1.5).forEach((l) => this.spoken.add(`${this.idx}:${l}`));
    const m = niceMeters(remain);
    let text = isLast ? `Şimdi ${card.say}.` : `${m.n} ${m.say} sonra ${card.say}.`;
    if (card.street && !isLast) text += ` ${card.street}.`;
    const next = this.route.cards[this.idx + 1];
    if (next && next.type !== 'arrive' && next.at - card.at < levels[levels.length - 2] / 2) {
      text += ` Sonra hemen ${next.say}.`;
    }
    return text;
  }
}

// ---- Rotayı fotoğrafın üstüne çizme ----

export const VIEW = { w: 640, h: 400, fov: 90, camH: 2.5 };

/**
 * Rotanın [from, to] metre aralığını kameranın gördüğü yere izdüşürür.
 * Zemini düz sayar: dik yokuşta şerit bir miktar kayabilir.
 * Döner: path = yol üstündeki şeridin köşeleri, tip = hedef noktanın piksel yeri.
 */
export function projectRoute(line, cam, heading, from, to, target, view = VIEW) {
  const f = view.w / 2 / Math.tan(rad(view.fov / 2));
  const H = rad(heading);
  const s = snap(line, cam, from - 60, to + 60);
  const base = pointAt(line, s.along);
  // Harita çizgisi yolun ortasından geçer, kamera şeridin içindedir: farkı kapat.
  const near = s.off < 12;
  const shift = near ? [cam[0] - base[0], cam[1] - base[1]] : [0, 0];
  const ky = rad(1) * R, kx = ky * Math.cos(rad(cam[0]));

  const ground = (p) => {
    const e = (p[1] + shift[1] - cam[1]) * kx, n = (p[0] + shift[0] - cam[0]) * ky;
    return [e * Math.cos(H) - n * Math.sin(H), e * Math.sin(H) + n * Math.cos(H)]; // [sağ, ileri]
  };
  // view.project verilirse gerçek kamera modeli, yoksa ufka bakan düz kamera.
  const px = ([x, z]) => (view.project
    ? view.project(x * Math.cos(H) + z * Math.sin(H), z * Math.cos(H) - x * Math.sin(H))
    : [view.w / 2 + (f * x) / z, view.h / 2 + (f * view.camH) / z]);

  const left = [], right = [];
  for (let d = Math.max(from, s.along + 4); d <= to; d += 1) {
    const a = ground(pointAt(line, d - 1)), b = ground(pointAt(line, d + 1));
    const c = ground(pointAt(line, d));
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (c[1] < 3) { if (left.length) break; continue; }
    if (!len) continue;
    const nx = ((b[1] - a[1]) / len) * 1.3, nz = (-(b[0] - a[0]) / len) * 1.3;
    if (c[1] - Math.abs(nz) < 2) break;
    const l = px([c[0] - nx, c[1] - nz]), r = px([c[0] + nx, c[1] + nz]);
    if (!l || !r) { if (left.length) break; continue; }
    left.push(l);
    right.push(r);
  }
  const t = ground(pointAt(line, target));
  return {
    path: left.length > 1 ? [...left, ...right.reverse()] : [],
    tip: t[1] > 3 ? px(t) : null,
  };
}
