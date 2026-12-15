import { getKey, shot, streetViewLink } from './services.js';
import { niceMeters, VIEW } from './core.js';

export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// ---- Yön okları (arayüz simgesi) ----

const HEAD = 'M-17 4 L0 -15 L17 4';
const bent = (deg) => {
  // Alttan gelen yol, ortada dönülecek yöne kırılır.
  const a = ((deg - 90) * Math.PI) / 180;
  const x = 50 + 34 * Math.cos(a), y = 52 + 34 * Math.sin(a);
  return `<path d="M50 94 V52 L${x} ${y}"/><path d="${HEAD}" transform="translate(${x} ${y}) rotate(${deg})"/>`;
};
const SHAPES = {
  straight: `<path d="M50 94 V16"/><path d="${HEAD}" transform="translate(50 22)"/>`,
  'slight-right': bent(45), right: bent(90), 'sharp-right': bent(135),
  'slight-left': bent(-45), left: bent(-90), 'sharp-left': bent(-135),
  uturn: `<path d="M70 94 V40 A20 20 0 0 0 30 40 V66"/><path d="${HEAD}" transform="translate(30 68) rotate(180)"/>`,
  roundabout: `<circle cx="50" cy="44" r="24"/><path d="M50 94 V68"/>`,
  arrive: `<path d="M50 92 C50 92 22 58 22 40 A28 28 0 0 1 78 40 C78 58 50 92 50 92Z"/><circle cx="50" cy="40" r="7"/>`,
};

export function arrowSvg(card, forward = false) {
  const shape = SHAPES[forward ? 'straight' : card.arrow] || SHAPES.straight;
  const exit = !forward && card.exit
    ? `<text x="50" y="56" text-anchor="middle" font-size="34" font-weight="800" fill="currentColor" stroke="none">${Number(card.exit)}</text>` : '';
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="-6 -3 112 106" fill="none" stroke="currentColor" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}${exit}</svg>`;
  return t.content.firstChild;
}

/** Yol üstündeki şerit + dönüşün fotoğraftaki yerinde duran ok. */
function overlay(card, kind, s) {
  const { w, h } = s.view || VIEW;
  const box = el('div', 'overlay');
  const t = document.createElement('template');
  const pts = s.path.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
  t.innerHTML = `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><polygon points="${pts}"/></svg>`;
  const mark = el('div', 'mark');
  // Kavşak fotoğrafı zaten girilecek yola bakar: ok ileriyi gösterir.
  if (card) mark.append(arrowSvg(card, kind === 'turn' && card.type !== 'arrive'));
  // Dönüş kadrajın dışındaysa ok kenarda kalır.
  const x = Math.max(80, Math.min(w - 80, s.tip ? s.tip[0] : w / 2));
  mark.style.left = `${(x / w) * 100}%`;
  // Okun altı dönüşün yere değdiği noktanın biraz üstünde; kadrajdan taşmaz.
  const y = Math.max(0.42 * h, Math.min(0.85 * h, s.tip ? s.tip[1] - 12 : h / 2));
  mark.style.bottom = `${(1 - y / h) * 100}%`;
  box.append(t.content.firstChild);
  if (card) box.append(mark);
  return box;
}

// ---- Harita ----

export function makeMap(node, opts = {}) {
  const map = L.map(node, { attributionControl: true, ...opts });
  map.attributionControl.setPrefix('');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap katkıda bulunanlar',
  }).addTo(map);
  return map;
}

export function drawRoute(map, route) {
  const css = getComputedStyle(document.documentElement);
  return L.polyline(route.line.points, { color: css.getPropertyValue('--road').trim(), weight: 7, opacity: 0.85 }).addTo(map);
}

// ---- Kart görselleri ----

function miniMap(frame, card, route) {
  const box = el('div', 'minimap');
  frame.append(box);
  const map = makeMap(box, {
    zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, keyboard: false,
  });
  map.setView(card.turn, 18);
  drawRoute(map, route);
  L.circleMarker(card.turn, { radius: 11, color: '#fff', weight: 3, fillColor: '#d92d20', fillOpacity: 1 }).addTo(map);
  requestAnimationFrame(() => map.invalidateSize());
  return map;
}

// Fotoğraflar yalnızca bellekte, rota açıkken tutulur.
const ready = new WeakMap();

/** Fotoğrafı bulur ve indirir; aynı kart için ikinci kez sormaz. */
export function loadShot(card, kind, route) {
  if (!ready.has(card)) ready.set(card, {});
  const slot = ready.get(card);
  slot[kind] ??= (async () => {
    const s = await shot(card, kind, route.line);
    if (s?.url) {
      s.img = el('img');
      s.img.src = s.url;
      await s.img.decode().catch(() => { throw new Error('Fotoğraf yüklenemedi, dönüş haritada'); });
    }
    return s;
  })();
  slot[kind].catch(() => { delete slot[kind]; }); // hata kalıcı olmasın
  return slot[kind];
}

const CAPTION = { approach: 'Yaklaşırken', turn: 'Kavşakta' };

/**
 * node içine istenen görselleri koyar. Fotoğraf yoksa bunu yazar ve tek bir
 * harita parçası gösterir. Geri dönen fonksiyon temizlik yapar.
 * before: yeni görsel hazır olunca, ekrana konmadan hemen önce bir kez çağrılır.
 */
export function renderShots(node, card, route, kinds, captions = true, before = null) {
  let dead = false;
  const maps = [];
  const release = () => { before?.(); before = null; };
  if (!before) node.replaceChildren();

  (async () => {
    let shots = [], problem = '';
    try {
      shots = await Promise.all(kinds.map((k) => loadShot(card, k, route)));
    } catch (e) {
      problem = e.message;
    }
    if (dead) return;
    release();

    const fallback = (why) => {
      if (dead) return;
      node.replaceChildren();
      const fig = el('figure', 'shot');
      fig.append(el('figcaption', '', why));
      const frame = el('div', 'frame');
      fig.append(frame);
      node.append(fig);
      maps.push(miniMap(frame, card, route));
      if (captions === true && !getKey()) {
        const a = el('a', 'real', 'Gerçek sokak görüntüsünü aç');
        a.href = streetViewLink(card);
        a.target = '_blank';
        a.rel = 'noopener';
        fig.append(a);
      }
    };

    if (!shots.some(Boolean)) return fallback(problem || 'Fotoğraf yok, dönüş haritada');

    kinds.forEach((kind, i) => {
      const s = shots[i];
      const fig = el('figure', 'shot');
      if (captions) fig.append(el('figcaption', '', captions === true ? CAPTION[kind] : captions));
      if (!s) {
        fig.append(el('p', 'hint', 'Bu nokta için fotoğraf yok.'));
        node.append(fig);
        return;
      }
      const frame = el('div', 'frame');
      const view = s.view || VIEW;
      frame.style.aspectRatio = `${view.w} / ${view.h}`;
      const img = s.canvas || s.img;
      img.alt = kind === 'approach' ? `Dönüşten önceki görüntü: ${card.big}` : 'Girilecek yol';
      frame.append(img);
      frame.append(overlay(card, kind, s));
      if (kind === 'turn') frame.append(el('div', 'here', card.type === 'arrive' ? 'VARIŞ' : 'BURAYA GİR'));
      fig.append(frame, creditLine(s));
      node.append(fig);
    });
  })();

  return () => {
    if (dead) return; // iki kez çağrılabilir
    dead = true;
    release();
    maps.forEach((m) => m.remove());
    node.replaceChildren();
  };
}

function creditLine(s) {
  const credit = el(s.link ? 'a' : 'p', 'credit', `${s.credit}${s.date ? ', çekim ' + s.date : ''}`);
  if (s.link) { credit.href = s.link; credit.target = '_blank'; credit.rel = 'noopener'; }
  return credit;
}

/** Akıştan tek kare: bulunulan yer, önündeki yol ve yakınsa dönüş oku. */
export function renderFrame(node, s) {
  const fig = el('figure', 'shot');
  const frame = el('div', 'frame');
  frame.style.aspectRatio = `${s.view.w} / ${s.view.h}`;
  const img = s.canvas || s.img;
  if (!s.canvas) img.alt = 'Bulunduğun yol';
  frame.append(img, overlay(s.card, 'approach', s));
  fig.append(el('figcaption', '', 'Şu an buradasın'), frame, creditLine(s));
  node.replaceChildren(fig);
  return () => node.replaceChildren();
}

export function renderCard(node, card, route) {
  const head = el('div', 'turn');
  const text = el('div');
  const m = niceMeters(card.gap);
  text.append(el('span', '', `${m.n} ${m.unit} sonra`), el('strong', '', card.big));
  if (card.street) text.append(el('span', '', card.street));
  head.append(arrowSvg(card), text);
  const shots = el('div');
  node.replaceChildren(head, shots);
  return renderShots(shots, card, route, ['approach', 'turn']);
}
