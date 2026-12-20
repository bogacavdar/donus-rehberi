import { buildRoute, niceMeters, pointAt, Tracker } from './core.js';
import { fetchRoute, searchPlace, flowToken, getKey, ownKey, setKey, testKey } from './services.js';
import { Flow } from './flow.js';
import { arrowSvg, drawRoute, el, loadShot, makeMap, renderCard, renderFrame, renderShots } from './view.js';

const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  scrollTo(0, 0);
};

const S = { mode: 'car', from: null, to: null, route: null, idx: 0 };
const SAMPLES = [
  { mode: 'car', from: ['Kadıköy İskele', [40.9920, 29.0230]], to: ['Göztepe', [40.9790, 29.0620]] },
  { mode: 'foot', from: ['Kadıköy İskele', [40.9920, 29.0230]], to: ['Moda Sahili', [40.9810, 29.0260]] },
  { mode: 'car', from: ['Şirinevler Meydanı', [40.9922, 28.8455]], to: ['Yayla, Bahçelievler', [41.0024, 28.8629]] },
];

// ---- Ses ----

const voice = {
  muted: false,
  say(text) {
    if (this.muted || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'tr-TR';
    const v = speechSynthesis.getVoices().find((x) => /^tr/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  },
};
window.speechSynthesis?.getVoices(); // liste bazı tarayıcılarda geç yüklenir

// ---- Giriş ekranı ----

function setMode(mode) {
  S.mode = mode;
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
}
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => setMode(b.dataset.mode);

function setPlace(which, title, pos) {
  S[which] = pos;
  $(which).value = title;
  $(which + '-list').replaceChildren();
}

for (const which of ['from', 'to']) {
  let timer, seq = 0;
  $(which).oninput = () => {
    S[which] = null;
    clearTimeout(timer);
    const q = $(which).value.trim();
    const my = ++seq;
    if (q.length < 3) return $(which + '-list').replaceChildren();
    timer = setTimeout(async () => {
      try {
        const found = await searchPlace(q);
        if (my !== seq || S[which]) return;
        $(which + '-list').replaceChildren(...(found.length ? found.map((r) => {
          const li = el('li'), b = el('button');
          b.append(el('span', '', r.title), el('small', '', r.detail));
          b.onclick = () => setPlace(which, r.title, r.pos);
          li.append(b);
          return li;
        }) : [el('li', 'hint', 'Sonuç yok. Haritadan seçebilirsin.')]));
      } catch (e) {
        $('setup-msg').textContent = e.message;
      }
    }, 400);
  };
}

const geoError = (e) => (e.code === 1
  ? 'Konum izni kapalı. Tarayıcı ayarlarından bu site için konuma izin ver.'
  : 'Konum alınamadı. Açık alanda yeniden dene.');

$('use-gps').onclick = () => {
  if (!navigator.geolocation) return ($('setup-msg').textContent = 'Bu tarayıcı konumu desteklemiyor.');
  $('setup-msg').textContent = 'Konum alınıyor…';
  navigator.geolocation.getCurrentPosition(
    (p) => { $('setup-msg').textContent = ''; setPlace('from', 'Konumum', [p.coords.latitude, p.coords.longitude]); },
    (e) => { $('setup-msg').textContent = geoError(e); },
    { enableHighAccuracy: true, timeout: 15000 },
  );
};

let pickMap, pickMark, pickFor;
for (const b of document.querySelectorAll('[data-pick]')) {
  b.onclick = () => {
    pickFor = b.dataset.pick;
    $('picker').showModal();
    if (!pickMap) {
      pickMap = makeMap($('pick-map'));
      pickMap.on('click', (e) => {
        pickMark?.remove();
        pickMark = L.circleMarker(e.latlng, { radius: 11, color: '#fff', weight: 3, fillColor: '#d92d20', fillOpacity: 1 }).addTo(pickMap);
        $('pick-ok').disabled = false;
      });
    }
    pickMark?.remove();
    pickMark = null;
    $('pick-ok').disabled = true;
    const near = S[pickFor] || S.from || S.to;
    pickMap.setView(near || [40.985, 29.04], near ? 16 : 14);
    pickMap.invalidateSize();
  };
}
$('pick-cancel').onclick = () => $('picker').close();
$('pick-ok').onclick = () => {
  const { lat, lng } = pickMark.getLatLng();
  setPlace(pickFor, 'Haritada seçilen nokta', [lat, lng]);
  $('picker').close();
};

async function makeRoute() {
  if (!S.from || !S.to) {
    $('setup-msg').textContent = 'Başlangıç ve varışı listeden ya da haritadan seç.';
    return;
  }
  $('go').disabled = true;
  $('setup-msg').textContent = 'Rota hazırlanıyor…';
  try {
    S.route = buildRoute(await fetchRoute(S.from, S.to, S.mode));
    $('setup-msg').textContent = '';
    openCards();
  } catch (e) {
    $('setup-msg').textContent = e.message;
  } finally {
    $('go').disabled = false;
  }
}
$('go').onclick = makeRoute;
for (const b of document.querySelectorAll('[data-sample]')) {
  b.onclick = () => {
    const s = SAMPLES[b.dataset.sample];
    setMode(s.mode);
    setPlace('from', ...s.from);
    setPlace('to', ...s.to);
    makeRoute();
  };
}

// ---- Kartlar ----

let clearCard = () => {};
let routeMap;

function openCards() {
  show('cards');
  S.idx = 0;
  const m = niceMeters(S.route.distance);
  $('summary').textContent = `${m.n} ${m.unit}, yaklaşık ${Math.max(1, Math.round(S.route.duration / 60))} dk`;
  tab(false);
}

function drawCard() {
  clearCard();
  const { cards } = S.route;
  $('count').textContent = `${S.idx + 1} / ${cards.length}`;
  $('prev').disabled = S.idx === 0;
  $('next').disabled = S.idx === cards.length - 1;
  clearCard = renderCard($('card'), cards[S.idx], S.route);
}
const move = (d) => {
  const n = S.idx + d;
  if (n < 0 || n >= S.route.cards.length) return;
  S.idx = n;
  drawCard();
};
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);

let touch;
$('card').addEventListener('touchstart', (e) => { touch = [e.touches[0].clientX, e.touches[0].clientY]; }, { passive: true });
$('card').addEventListener('touchend', (e) => {
  const dx = e.changedTouches[0].clientX - touch[0], dy = e.changedTouches[0].clientY - touch[1];
  if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) move(dx < 0 ? 1 : -1);
});

function tab(map) {
  $('tab-cards').setAttribute('aria-pressed', !map);
  $('tab-map').setAttribute('aria-pressed', map);
  $('card-view').hidden = map;
  $('route-map').hidden = !map;
  routeMap?.remove();
  routeMap = null;
  if (!map) return drawCard();
  clearCard();
  routeMap = makeMap($('route-map'));
  routeMap.fitBounds(drawRoute(routeMap, S.route).getBounds(), { padding: [24, 24] });
  S.route.cards.forEach((c, i) => {
    L.circleMarker(c.turn, { radius: 9, color: '#fff', weight: 2, fillColor: '#d92d20', fillOpacity: 1 })
      .addTo(routeMap).on('click', () => { S.idx = i; tab(false); });
  });
}
$('tab-cards').onclick = () => tab(false);
$('tab-map').onclick = () => tab(true);
$('back').onclick = () => { clearCard(); show('setup'); };

// ---- Canlı mod ----

let live = null;

async function keepAwake() {
  try { live.lock = await navigator.wakeLock?.request('screen'); } catch { /* desteklenmiyorsa ekran ayarı kullanıcıda */ }
}
document.addEventListener('visibilitychange', () => {
  if (live && document.visibilityState === 'visible') keepAwake();
});

function startLive(sim) {
  clearCard();
  show('live');
  live = { tracker: new Tracker(S.route, S.mode), shown: '', clear: () => {}, sim, lastFix: 0, moving: false, rerouting: false };
  startFlow();
  $('live-msg').textContent = sim ? '' : 'GPS bekleniyor…';
  $('sim').hidden = !sim;
  $('live').classList.toggle('sim', sim);
  paint({ idx: 0, remain: S.route.cards[0].at, along: 0 });
  // İlk cümle dokunuşla birlikte söylenmeli, yoksa iPhone sonraki sesleri de engeller.
  voice.say(sim ? 'Yolu izliyoruz.' : 'Yola çıkıyoruz.');
  keepAwake();
  live.unlock = setInterval(() => { if (Date.now() - live.lastFix > 10000) setMoving(false); }, 2000);

  if (sim) {
    live.d = 0;
    $('sim-pos').max = Math.round(S.route.line.length);
    $('sim-pos').value = 0;
    play(true);
    return;
  }
  live.watch = navigator.geolocation?.watchPosition(
    (p) => onFix([p.coords.latitude, p.coords.longitude], p.coords.accuracy, p.coords.speed),
    (e) => { $('live-msg').textContent = geoError(e); },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
  );
  if (live.watch === undefined) $('live-msg').textContent = 'Bu tarayıcı konumu desteklemiyor.';
}

/** Araç giderken ekranda yalnızca ses düğmesi çalışır. */
function setMoving(on) {
  live.moving = on;
  $('stop').disabled = on;
  $('stop').textContent = on ? 'Durunca bitir' : 'Bitir';
}

function onFix(pos, accuracy, speed) {
  if (!live || live.done) return;
  live.lastFix = Date.now();
  if (S.mode === 'car' && !live.sim) setMoving((speed || 0) > 2.8);
  if (accuracy > 80) {
    $('live-msg').textContent = 'GPS zayıf, konum kesin değil.';
    return;
  }
  const u = live.tracker.update(pos, accuracy);
  if (u.state === 'off') return reroute(pos);
  if (u.state === 'unsure') return;
  if (!live.sim) $('live-msg').textContent = '';
  paint(u);
  if (u.say) {
    voice.say(u.say);
    navigator.vibrate?.([200, 100, 200]);
  }
  if (u.state === 'arrived') {
    live.done = true;
    $('live-msg').textContent = 'Vardın.';
    setMoving(false);
  }
}

// ---- Yola çıkmadan izleme ----

// Düz yolda hızlı, dönüşe yaklaşırken yavaş ilerler (metre / adım).
const PACE = { car: { far: 40, near: 12, slowAt: 160, lead: 70 }, foot: { far: 20, near: 7, slowAt: 60, lead: 30 } };
const SPEEDS = [['Yavaş', 1300], ['Normal', 750], ['Hızlı', 350]];
let simSpeed = 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function simStep() {
  const { line } = S.route;
  live.d = Math.min(line.length, Math.max(0, live.d));
  $('sim-pos').value = Math.round(live.d);
  const km = (m) => (m / 1000).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  $('sim-pos').setAttribute('aria-valuetext', `${km(live.d)} kilometre`);
  $('live-msg').textContent = `${km(live.d)} / ${km(line.length)} km`;
  onFix(pointAt(line, live.d), 5, null);
  if (live.done) play(false);
}

function play(on) {
  const me = live;
  me.run = on ? {} : null;
  $('sim-play').textContent = on ? 'Duraklat' : me.done ? 'Baştan izle' : 'Devam et';
  if (on) simLoop(me, me.run);
}

async function simLoop(me, run) {
  const pace = PACE[S.mode];
  const active = () => live === me && me.run === run;
  while (active()) {
    await sleep(SPEEDS[simSpeed][1]);
    if (!active()) return;
    const card = S.route.cards[me.tracker.idx];
    const remain = card.at - me.d;
    // Dönüş fotoğrafı biraz ekranda kalsın.
    if (remain < 20 && me.held !== card) {
      me.held = card;
      await sleep(SPEEDS[simSpeed][1] * 3);
      if (!active()) return;
    }
    const next = me.d + (remain > pace.slowAt ? Math.min(pace.far, remain - pace.slowAt + 1) : pace.near);
    // Fotoğraf inmeden ilerleme; bağlantı takılırsa en çok 4 sn bekle.
    if (me.flow) await Promise.race([me.flow.at(next), sleep(4000)]);
    if (!active()) return;
    me.d = next;
    simStep();
  }
}

/** Videoda sarar gibi yolun d metresine gider. */
function seek(d) {
  const t = new Tracker(S.route, S.mode);
  live.d = Math.max(0, Math.min(S.route.line.length, d));
  t.along = live.d;
  live.tracker = t;
  live.done = false;
  live.held = null;
  live.card = null;
  window.speechSynthesis?.cancel();
  simStep();
  if (!live.run) $('sim-play').textContent = live.done ? 'Baştan izle' : 'Devam et';
}

function jump(dir) {
  const { cards } = S.route;
  const now = live.tracker.idx;
  // Yaklaşılan dönüşe henüz gelinmediyse "sonraki" odur, atlama.
  const ahead = dir > 0 && cards[now].at - live.d > PACE[S.mode].lead + 10;
  const i = Math.max(0, Math.min(cards.length - 1, ahead ? now : now + dir));
  // Önceki dönüş bittikten sonra başla, yoksa ekran eski dönüşü gösterir.
  seek(Math.max(cards[i].at - PACE[S.mode].lead, i ? cards[i - 1].at + 13 : 0));
}

$('sim-play').onclick = () => {
  if (live.run) { window.speechSynthesis?.cancel(); return play(false); }
  if (live.done) seek(0);
  play(true);
};
$('sim-prev').onclick = () => jump(-1);
$('sim-next').onclick = () => jump(1);
// Parmak kayarken her ara noktanın fotoğrafını isteme.
let dragging;
$('sim-pos').oninput = (e) => {
  const me = live, d = +e.target.value;
  clearTimeout(dragging);
  dragging = setTimeout(() => { if (live === me) seek(d); }, 200);
};
$('sim-speed').onclick = () => {
  simSpeed = (simSpeed + 1) % SPEEDS.length;
  $('sim-speed').textContent = `Hız: ${SPEEDS[simSpeed][0]}`;
};

function startFlow() {
  const token = flowToken();
  live.flow = token ? new Flow(S.route, S.mode, token) : null;
}

function paint({ idx, remain, along }) {
  const card = S.route.cards[idx];
  const m = niceMeters(remain);
  $('live-dist').textContent = remain < 15 ? 'ŞİMDİ' : `${m.n} ${m.unit}`;
  if (live.card !== card) {
    live.card = card;
    $('live-arrow').replaceChildren(arrowSvg(card));
    $('live-text').textContent = card.big;
    // Geçilen dönüşün fotoğrafı yanıltır, yenisini beklemeden kalkar.
    if (/:/.test(live.shown)) { live.clear(); live.clear = () => {}; live.shown = ''; }
    for (const c of S.route.cards.slice(idx, idx + 2)) {
      for (const k of ['approach', 'turn']) loadShot(c, k, S.route).catch(() => {});
    }
  }
  showPhoto(live, card, idx, remain, along);
}

/** Dönüşte girilecek yol, yolda bulunulan yer, o da yoksa sıradaki dönüş. */
async function showPhoto(me, card, idx, remain, along) {
  const seq = (me.seq = (me.seq || 0) + 1);
  const route = S.route;
  let id = `${idx}:approach`, frame = null;
  const turn = remain < 25 ? await loadShot(card, 'turn', route).catch(() => null) : null;
  if (turn) id = `${idx}:turn`;
  else {
    frame = await me.flow?.at(along);
    if (frame) id = frame.id;
  }
  // Geç gelen eski sonuç yenisinin üstüne yazmasın.
  if (live !== me || S.route !== route || me.card !== card || seq < (me.drawn || 0)) return;
  me.drawn = seq;
  if (me.shown === id) return;
  me.shown = id;
  const old = me.clear;
  if (frame) {
    old();
    me.clear = renderFrame($('live-photo'), frame);
  } else {
    me.clear = renderShots($('live-photo'), card, route, [turn ? 'turn' : 'approach'], turn ? 'Kavşakta' : 'Sıradaki dönüş', old);
  }
}

async function reroute(pos) {
  const me = live;
  if (me.rerouting || Date.now() - (me.lastTry || 0) < 8000) return;
  me.rerouting = true;
  me.lastTry = Date.now();
  $('live-msg').textContent = 'Rotadan çıktın, yeni rota hazırlanıyor…';
  voice.say('Rotadan çıktın. Yeni rota hazırlıyorum.');
  try {
    const r = buildRoute(await fetchRoute(pos, S.to, S.mode));
    if (live !== me) return;
    S.route = r;
    me.tracker = new Tracker(r, S.mode);
    me.shown = '';
    me.card = null;
    startFlow();
    paint({ idx: 0, remain: r.cards[0].at, along: 0 });
    $('live-msg').textContent = 'Yeni rota hazır.';
  } catch (e) {
    if (live === me) $('live-msg').textContent = e.message;
  } finally {
    me.rerouting = false;
  }
}

$('mute').onclick = () => {
  voice.muted = !voice.muted;
  if (voice.muted) window.speechSynthesis?.cancel();
  $('mute').setAttribute('aria-pressed', voice.muted);
  $('mute').textContent = voice.muted ? 'Sesi aç' : 'Sesi kapat';
};
$('stop').onclick = () => {
  if (live.watch !== undefined) navigator.geolocation.clearWatch(live.watch);
  clearInterval(live.unlock);
  live.lock?.release();
  live.clear();
  live = null;
  window.speechSynthesis?.cancel();
  openCards();
};
$('start-live').onclick = () => startLive(false);
$('start-sim').onclick = () => startLive(true);

// ---- Ayarlar ----

$('open-settings').onclick = () => { $('key').value = ownKey(); $('key-msg').textContent = !ownKey() && getKey() ? 'Ortak anahtar kullanılıyor, bir şey girmene gerek yok.' : ''; $('settings').showModal(); };
$('say-test').onclick = () => voice.say('40 metre sonra sağa dön.');
// Enter formu kapatmasın, kaydetsin.
$('key').onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('key-save').click(); }
};
$('key-save').onclick = async () => {
  setKey($('key').value.trim());
  if (!getKey()) return ($('key-msg').textContent = 'Anahtar silindi.');
  $('key-msg').textContent = 'Deneniyor…';
  try {
    await testKey();
    $('key-msg').textContent = 'Anahtar çalışıyor.';
  } catch (e) {
    $('key-msg').textContent = e.message;
  }
};
