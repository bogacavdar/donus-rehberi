// Çalıştır: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { bearing, dist, buildRoute, pointAt, projectRoute, Tracker } from '../js/core.js';

// Doğuya 600 m, sonra güneye (sağa) 600 m.
const A = [41.04, 29.0];
const B = [41.04, 29.0 + 600 / (111195 * Math.cos((41.04 * Math.PI) / 180))];
const C = [41.04 - 600 / 111195, B[1]];
const ll = ([a, b]) => [b, a];
const step = (type, modifier, pts, extra = {}) => ({
  name: extra.name || '', geometry: { coordinates: pts.map(ll) },
  maneuver: { type, modifier, location: ll(pts[0]), ...extra.m },
  intersections: [{ entry: extra.entry || [true, true] }],
});
const route = () => buildRoute({
  distance: 1200, duration: 100,
  legs: [{ steps: [
    step('depart', undefined, [A, B]),
    step('turn', 'right', [B, C], { name: 'Deneme Sokak' }),
    step('arrive', undefined, [C, C]),
  ] }],
});

test('açı', () => {
  assert.ok(Math.abs(bearing(A, B) - 90) < 0.1);
  assert.ok(Math.abs(bearing(B, C) - 180) < 0.1);
});

test('kartlar: yaklaşma 40 m önce, bakış yönleri doğru', () => {
  const r = route();
  assert.equal(r.cards.length, 2);
  const c = r.cards[0];
  assert.equal(c.big, 'SAĞA dön');
  assert.ok(Math.abs(dist(c.approach, c.turn) - 40) < 0.5);
  assert.ok(Math.abs(bearing(c.approach, c.turn) - 90) < 0.5);
  assert.ok(Math.abs(c.bearingAfter - 180) < 0.5);
});

test('düz devam yalnızca seçenek varsa kart olur', () => {
  const mk = (entry) => buildRoute({ legs: [{ steps: [
    step('depart', undefined, [A, B]), step('new name', 'straight', [B, C], { entry }), step('arrive', undefined, [C, C]),
  ] }] }).cards.length;
  assert.equal(mk([false, true]), 1);
  assert.equal(mk([false, true, true]), 2);
});

test('canlı: her uyarı bir kez, sırayla, sonra varış', () => {
  const r = route();
  const t = new Tracker(r, 'car');
  const said = [];
  let last;
  for (let d = 0; d <= r.line.length; d += 8) {
    last = t.update(pointAt(r.line, d));
    if (last.say) said.push(last.say);
    if (last.state === 'arrived') break;
  }
  assert.deepEqual(said.slice(0, 3), [
    '400 metre sonra sağa dön. Deneme Sokak.', '150 metre sonra sağa dön. Deneme Sokak.', 'Şimdi sağa dön.',
  ]);
  assert.equal(last.state, 'arrived');
});

test('eşiğin hemen üstünde açılan kart aynı mesafeyi tekrarlamaz', () => {
  const r = route();
  const t = new Tracker(r, 'car');
  const said = [];
  for (let d = r.cards[0].at - 174; d < r.cards[0].at; d += 8) {
    const u = t.update(pointAt(r.line, d));
    if (u.say) said.push(u.say);
  }
  assert.deepEqual(said, ['150 metre sonra sağa dön. Deneme Sokak.', 'Şimdi sağa dön.']);
});

test('dönüş kaçırılınca rotadan çıkış, tek kötü okuma yetmez', () => {
  const r = route();
  const t = new Tracker(r, 'car');
  t.update(pointAt(r.line, 590));
  const miss = (m) => [B[0], B[1] + m / 83900];
  const states = [80, 100, 120, 140].map((m) => t.update(miss(m), 10).state);
  assert.equal(states[0], 'unsure');
  assert.equal(states.at(-1), 'off');
});

test('şerit: sağa dönüşte önce ufka gider, sonra sağa kırılır', () => {
  const r = route();
  const at = r.cards[0].at;
  const v = projectRoute(r.line, pointAt(r.line, at - 30), 90, at - 30, at + 25, at);
  assert.ok(Math.abs(v.tip[0] - 320) < 3);
  assert.ok(v.tip[1] > 200 && v.tip[1] < 240);
  assert.ok(Math.max(...v.path.map((p) => p[0])) > 450);
  assert.ok(Math.min(...v.path.map((p) => p[0])) > 150);
});

test('Mapillary: karşı yöne bakan kare elenir, dönüş matrisi yönle uyuşur', async () => {
  const { choose, cameraMatrix, photoView } = await import('../js/mapillary.js');
  const r = route();
  const at = r.cards[0].at;
  const p = pointAt(r.line, at - 30);
  const im = (id, deg) => ({ id, computed_geometry: { coordinates: [p[1], p[0]] }, computed_compass_angle: deg, width: 1600, height: 1000, captured_at: Date.now() });
  const opt = { min: at - 65, max: at - 10, ideal: at - 32, want: () => 90, maxTurn: 32 };
  assert.equal(choose([im('ters', 270), im('dogru', 95)], r.line, opt).im.id, 'dogru');
  assert.equal(choose([im('ters', 270)], r.line, opt), null);
  // Doğuya bakan düz kamera: x ekseni etrafında 90°, sonra yön. Yöntemler aynı pikseli vermeli.
  const flat = photoView(im('a', 90)).project(30, 0);
  const s = 1 / Math.sqrt(3), a = (2 * Math.PI) / 3;
  const M = cameraMatrix({ computed_rotation: [s * a, -s * a, s * a] });
  const F = cameraMatrix(im('a', 90));
  M.flat().forEach((v, i) => assert.ok(Math.abs(v - F.flat()[i]) < 1e-9, 'eleman ' + i));
  assert.ok(Math.abs(flat[0] - 320) < 1e-6 && flat[1] > 200);
});

test('Mapillary: bulanık ya da yönü şüpheli kare elenir', async () => {
  const { choose } = await import('../js/mapillary.js');
  const r = route();
  const at = r.cards[0].at;
  const p = pointAt(r.line, at - 30);
  const im = (extra) => ({ id: 'x', computed_geometry: { coordinates: [p[1], p[0]] }, computed_compass_angle: 90, compass_angle: 95, width: 1600, height: 1000, captured_at: Date.now(), quality_score: 0.7, ...extra });
  const opt = { min: at - 65, max: at - 10, ideal: at - 32, want: () => 90, maxTurn: 32 };
  assert.ok(choose([im({})], r.line, opt));
  assert.equal(choose([im({ quality_score: 0.05 })], r.line, opt), null);
  assert.equal(choose([im({ compass_angle: 186 })], r.line, opt), null);
});
