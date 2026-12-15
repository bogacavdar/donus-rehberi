// Mapillary: ücretsiz, kartsız sokak fotoğrafı (CC BY-SA 4.0).
// Her karenin konumu, dönüşü ve odak uzaklığı geldiği için rota fotoğrafın
// üstüne gerçek kamera açısıyla çizilebilir.

import { bearing, pointAt, projectRoute, snap, VIEW } from './core.js';

const FIELDS = [
  'id', 'computed_geometry', 'geometry', 'computed_compass_angle', 'compass_angle', 'computed_rotation',
  'camera_parameters', 'camera_type', 'is_pano', 'width', 'height', 'captured_at', 'quality_score', 'creator',
  'thumb_1024_url', 'thumb_2048_url',
].join(',');

const turnDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const rad = (d) => (d * Math.PI) / 180;

async function near(pos, radius, token) {
  const url = 'https://graph.mapillary.com/images?' + new URLSearchParams({
    access_token: token, fields: FIELDS, lat: pos[0].toFixed(6), lng: pos[1].toFixed(6), radius, limit: 50,
  });
  // Servis yoğunken geçici hata dönebiliyor, bir kez daha dene.
  for (let go = 0; ; go++) {
    let j;
    try {
      j = await (await fetch(url, { signal: AbortSignal.timeout(15000) })).json();
    } catch {
      throw new Error('Fotoğraf servisine bağlanılamadı.');
    }
    if (j.data) return j.data;
    if (j.error?.is_transient && go < 1) {
      await new Promise((r) => setTimeout(r, 1200));
      continue;
    }
    throw new Error(j.error?.is_transient ? 'Mapillary şu an yoğun, biraz sonra yeniden dene.' : 'Mapillary anahtarı kabul edilmedi.');
  }
}

// ---- Kamera ----

/** Dünya (doğu, kuzey, yukarı) → kamera (sağ, aşağı, ileri). */
export function cameraMatrix(im) {
  const r = im.computed_rotation;
  if (r?.length === 3) {
    const a = Math.hypot(...r);
    if (a > 1e-6) {
      const [x, y, z] = r.map((v) => v / a);
      const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
      return [
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
      ];
    }
  }
  const h = rad(im.computed_compass_angle ?? im.compass_angle ?? 0);
  return [[Math.cos(h), -Math.sin(h), 0], [0, 0, -1], [Math.sin(h), Math.cos(h), 0]];
}
const apply = (M, p) => M.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2]);

const isPano = (im) => im.is_pano || ['equirectangular', 'spherical'].includes(im.camera_type);

/** Normal kare: rota noktasını gerçek kameranın piksel yerine taşır. */
export function photoView(im) {
  const M = cameraMatrix(im);
  const w = VIEW.w, h = (VIEW.w * im.height) / im.width;
  const f = (im.camera_parameters?.[0] || 0.85) * Math.max(w, h);
  const camH = 1.6;
  return {
    w, h, camH,
    project: (e, n) => {
      const [x, y, z] = apply(M, [e, n, -camH]);
      return z > 1 ? [w / 2 + (f * x) / z, h / 2 + (f * y) / z] : null;
    },
  };
}

/** 360° kareden istenen yöne bakan düz bir görüntü çıkarır. */
async function unwrap(im, heading) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = im.thumb_2048_url || im.thumb_1024_url;
  await img.decode();
  const sw = img.naturalWidth, sh = img.naturalHeight;
  const src = new OffscreenCanvas(sw, sh).getContext('2d', { willReadFrequently: true });
  src.drawImage(img, 0, 0);
  const S = new Uint32Array(src.getImageData(0, 0, sw, sh).data.buffer);
  const { w, h } = VIEW;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(w, h);
  const D = new Uint32Array(out.data.buffer);
  const M = cameraMatrix(im), H = rad(heading), f = w / 2 / Math.tan(rad(VIEW.fov / 2));
  const sin = Math.sin(H), cos = Math.cos(H);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const r = i - w / 2, up = h / 2 - j;
      const [x, y, z] = apply(M, [f * sin + r * cos, f * cos - r * sin, up]);
      const u = 0.5 + Math.atan2(x, z) / (2 * Math.PI);
      const v = 0.5 + Math.atan2(y, Math.hypot(x, z)) / Math.PI;
      D[j * w + i] = S[Math.min(sh - 1, (v * sh) | 0) * sw + (((u * sw) | 0) % sw)];
    }
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}

// ---- Seçim ----

const YEAR = 365.25 * 864e5;

/**
 * Normal karede bulanık çekimleri ve yönü şüpheli olanları ele. Kadıköy
 * denemesinde yanlış yere ok koyan karelerin kayıtlı ve hesaplanan yönü
 * 62-96 derece farklıydı, düzgün olanlarda fark 25'in altındaydı.
 */
function reliable(im) {
  if ((im.quality_score ?? 0.5) < 0.4) return false;
  const a = im.computed_compass_angle, b = im.compass_angle;
  return a == null || b == null || turnDiff(a, b) <= 30;
}

/** want: istenen bakış yönünü kamera konumundan hesaplar. */
export function choose(images, line, { min, max, ideal, want, maxTurn }) {
  let best = null;
  for (const im of images) {
    const g = (im.computed_geometry || im.geometry)?.coordinates;
    if (!g || im.camera_type === 'fisheye' || !im.width || !im.height) continue;
    const pos = [g[1], g[0]];
    const s = snap(line, pos, min - 20, max + 20);
    if (s.off > 8 || s.along < min || s.along > max) continue;
    const heading = want(pos, s.along);
    const pano = isPano(im);
    if (!pano && !reliable(im)) continue;
    const diff = pano ? 0 : turnDiff(im.computed_compass_angle ?? im.compass_angle ?? 999, heading);
    if (!(diff <= maxTurn)) continue; // karşı yöne ya da yana bakan kare yanıltır
    const score = s.off * 1.5 + Math.abs(s.along - ideal) * 0.4 + diff * 0.3 +
      ((Date.now() - im.captured_at) / YEAR) * 0.8 + (1 - (im.quality_score ?? 0.5)) * 6 +
      (pano ? -4 : 0) + (im.height > im.width ? 6 : 0);
    if (!best || score < best.score) best = { im, pos, along: s.along, heading, pano, score };
  }
  return best;
}

export async function mapillaryShot(card, kind, line, token) {
  const approach = kind === 'approach';
  const centre = approach ? Math.max(0, card.at - 35) : card.enterAt;
  const images = await near(pointAt(line, centre), approach ? 35 : 20, token);
  const ahead = (d) => (pos, along) => bearing(pos, pointAt(line, Math.max(d, along + 8)));
  const best = choose(images, line, approach
    ? { min: card.at - 65, max: card.at < 22 ? card.at : card.at - 10, ideal: card.at - 32, want: ahead(card.at), maxTurn: 32 }
    : { min: card.enterAt - 14, max: card.enterAt + 10, ideal: card.enterAt, want: ahead(card.enterAt + 35), maxTurn: 38 });
  if (!best) return null;

  const { im, pos, pano } = best;
  const heading = pano ? best.heading : im.computed_compass_angle ?? im.compass_angle;
  const view = pano ? { ...VIEW, camH: 2 } : photoView(im);
  const drawn = approach
    ? projectRoute(line, pos, heading, best.along, card.enterAt + 25, card.at, view)
    : projectRoute(line, pos, heading, card.enterAt, card.enterAt + 35, card.enterAt + 22, view);
  return { ...drawn, view, ...(await media(best, heading)) };
}

async function media({ im, pano }, heading) {
  return {
    id: im.id,
    canvas: pano ? await unwrap(im, heading) : null,
    url: pano ? null : im.thumb_1024_url,
    date: new Date(im.captured_at).toISOString().slice(0, 7),
    credit: `${im.creator?.username || 'Mapillary'} / Mapillary, CC BY-SA 4.0, üstüne yön eklendi`,
    link: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(im.id)}`,
  };
}

/** Yolun d metresinde, gidiş yönüne bakan kare; önündeki yol üstüne çizilir. */
export async function mapillaryFrame(route, d, step, token) {
  const { line, cards } = route;
  const half = step / 2 + 4;
  const images = await near(pointAt(line, d), 25, token);
  const best = choose(images, line, {
    min: d - half, max: d + half, ideal: d, maxTurn: 32,
    want: (pos, along) => bearing(pos, pointAt(line, along + 25)),
  });
  if (!best) return null;
  const { im, pos, pano, along } = best;
  const heading = pano ? best.heading : im.computed_compass_angle ?? im.compass_angle;
  const view = pano ? { ...VIEW, camH: 2 } : photoView(im);
  const card = cards.find((c) => c.at > along + 5);
  const close = card && card.at - along < 80;
  const drawn = projectRoute(line, pos, heading, along, along + 55, close ? card.at : along + 55, view);
  const s = { ...drawn, view, along, card: close && drawn.tip ? card : null, ...(await media(best, heading)) };
  if (s.url) {
    s.img = new Image();
    s.img.src = s.url;
    await s.img.decode();
  }
  return s;
}

export const testMapillary = (token) => near([40.9905, 29.0290], 30, token);
