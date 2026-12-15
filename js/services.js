// Dış servisler. Rota ve adres OpenStreetMap verisinden, fotoğraf Google'dan.
//
// Rota bilerek Google'dan alınmıyor: Google Maps Platform şartları Google
// içeriğinin sesli okumada kullanılmasını ve Street View'un Google dışı bir
// haritayla aynı ekranda gösterilmesini yasaklıyor. Ses OSM verisinden üretilir,
// fotoğrafın olduğu ekranda harita gösterilmez.

import { bearing, dist, pointAt, projectRoute, snap, VIEW } from './core.js';
import { ORTAK_ANAHTAR } from './config.js';
import { mapillaryShot, testMapillary } from './mapillary.js';

const PROFILE = { car: ['routed-car', 'driving'], foot: ['routed-foot', 'foot'] };

async function getJson(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('Bağlantı kurulamadı. İnterneti kontrol edip yeniden dene.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok && !body) throw new Error('Servis şu an yanıt vermiyor. Biraz sonra yeniden dene.');
  return body;
}

export async function fetchRoute(from, to, mode) {
  const [host, profile] = PROFILE[mode];
  const c = [from, to].map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
  const j = await getJson(`https://routing.openstreetmap.de/${host}/route/v1/${profile}/${c}?steps=true&geometries=geojson&overview=false`);
  if (j?.code !== 'Ok' || !j.routes?.length) throw new Error('Bu iki nokta arasında rota bulunamadı.');
  return j.routes[0];
}

export async function searchPlace(q) {
  const j = await getJson('https://photon.komoot.io/api/?' + new URLSearchParams({
    q, limit: 5, lat: 40.985, lon: 29.04, bbox: '27.9,40.7,30.0,41.7',
  }));
  return (j?.features || []).map((f) => {
    const p = f.properties;
    const title = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || 'Adsız yer';
    const detail = [p.name && p.street, p.district, p.city].filter((x, i, a) => x && x !== title && a.indexOf(x) === i).join(', ');
    return { title, detail, pos: [f.geometry.coordinates[1], f.geometry.coordinates[0]] };
  });
}

// ---- Fotoğraf ----
// Anahtar MLY| ile başlıyorsa Mapillary (ücretsiz), değilse Google Street View.

const isMapillary = (k) => k.startsWith('MLY|');

const SV = 'https://maps.googleapis.com/maps/api/streetview';
/** Fotoğraf akışı yalnızca Mapillary ile: Google'da kare başına ücret işler. */
export const flowToken = () => (isMapillary(getKey()) ? getKey() : null);
export const ownKey = () => localStorage.getItem('sv-key') || '';
const shared = ORTAK_ANAHTAR.trim();
/** Önce telefondaki anahtar, yoksa sitenin ortak Mapillary anahtarı. */
export const getKey = () => ownKey() || (isMapillary(shared) ? shared : '');
export const setKey = (k) => (k ? localStorage.setItem('sv-key', k) : localStorage.removeItem('sv-key'));

/** Metadata ücretsizdir ve görüntü var mı diye önce ona sorulur. */
async function pano(pos, radius) {
  const j = await getJson(`${SV}/metadata?` + new URLSearchParams({
    location: pos.map((x) => x.toFixed(6)).join(','), radius, source: 'outdoor', key: getKey(),
  }));
  if (j?.status === 'OK') {
    return { id: j.pano_id, pos: [j.location.lat, j.location.lng], date: j.date || '', credit: j.copyright || '© Google' };
  }
  if (j?.status === 'ZERO_RESULTS' || j?.status === 'NOT_FOUND') return null;
  if (j?.status === 'OVER_QUERY_LIMIT') throw new Error('Google fotoğraf sınırı doldu.');
  throw new Error('Google anahtarı kabul edilmedi. Faturalandırma, Street View Static API ve site kısıtını kontrol et.');
}

const image = (id, heading) => `${SV}?` + new URLSearchParams({
  size: `${VIEW.w}x${VIEW.h}`, scale: 2, pano: id, heading: Math.round(heading), fov: VIEW.fov, pitch: 0, key: getKey(),
});

/**
 * Rota üzerinde birkaç noktaya sorup en uygun çekimi seçer. Tek noktaya sormak
 * refüjün karşı yönünden ya da yan sokaktan çekilmiş fotoğraf getirebiliyor.
 */
async function bestPano(line, ats, ideal) {
  const found = (await Promise.all(ats.map((d) => pano(pointAt(line, d), 18)))).filter(Boolean);
  let best = null;
  for (const p of found) {
    const s = snap(line, p.pos, Math.min(...ats) - 25, Math.max(...ats) + 25);
    if (s.off > 7) continue; // refüjün karşı yanı ölçülen örnekte 8,9 m idi
    const score = s.off * 3 + Math.abs(s.along - ideal) * 0.3 + (/google/i.test(p.credit) ? 0 : 12);
    if (!best || score < best.score) best = { ...p, along: s.along, score };
  }
  return best;
}

/** kind: 'approach' (dönüşe bakar) | 'turn' (girilecek yola bakar). Görüntü yoksa null. */
export async function shot(card, kind, line) {
  if (!getKey()) return null;
  if (isMapillary(getKey())) return mapillaryShot(card, kind, line, getKey());
  if (kind === 'approach') {
    const p = await bestPano(line, [40, 30, 22, 50, 60].map((m) => card.at - m).filter((d) => d >= 0).concat(card.at < 22 ? [0] : []), card.at - 35);
    if (!p) return null;
    const heading = dist(p.pos, card.turn) > 12 ? bearing(p.pos, card.turn) : card.bearingBefore;
    return { ...p, url: image(p.id, heading), ...projectRoute(line, p.pos, heading, p.along, card.enterAt + 25, card.at) };
  }
  const p = await bestPano(line, [0, -6, 8].map((m) => card.enterAt + m), card.enterAt);
  if (!p) return null;
  const heading = card.after ? bearing(p.pos, card.after) : card.bearingBefore;
  return { ...p, url: image(p.id, heading), ...projectRoute(line, p.pos, heading, card.enterAt, card.enterAt + 35, card.enterAt + 22) };
}

/** Anahtarsız resmi Street View bağlantısı (Google Maps URLs). */
export const streetViewLink = (card) => 'https://www.google.com/maps/@?' + new URLSearchParams({
  api: 1, map_action: 'pano', viewpoint: card.approach.map((x) => x.toFixed(6)).join(','),
  heading: Math.round(card.at > 5 ? bearing(card.approach, card.turn) : card.bearingBefore), fov: 90,
});

export const testKey = () => (isMapillary(getKey()) ? testMapillary(getKey()) : pano([41.0370, 28.9850], 50));
