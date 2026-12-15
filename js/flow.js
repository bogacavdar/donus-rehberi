// Fotoğraf akışı: yol boyunca aralıklı kareler, bulunulan yere göre gösterilir.

import { mapillaryFrame } from './mapillary.js';

export const STEP = { car: 40, foot: 20 };
const AHEAD = 4;

export class Flow {
  constructor(route, mode, token) {
    this.route = route;
    this.token = token;
    this.step = STEP[mode];
    this.frames = new Map();
  }

  #load(i) {
    if (i < 0 || i * this.step > this.route.line.length) return Promise.resolve(null);
    if (!this.frames.has(i)) {
      const p = mapillaryFrame(this.route, i * this.step, this.step, this.token);
      this.frames.set(i, p);
      p.catch(() => this.frames.delete(i)); // bağlantı gelince yeniden denensin
    }
    return this.frames.get(i).catch(() => null);
  }

  /** Konuma en yakın kare; tek karelik boşlukta komşusu, yoksa null. */
  async at(along) {
    const i = Math.round(along / this.step);
    for (const k of this.frames.keys()) if (k < i - 2 || k > i + AHEAD + 2) this.frames.delete(k);
    const here = this.#load(i);
    for (let n = 1; n <= AHEAD; n++) this.#load(i + n);
    return (await here) || (await this.#load(i + 1));
  }
}
