// Amp & Pedali — processore "12 corde" e "shimmer"
// Uscita canale 0: ottava sopra (phase vocoder, solo fino alla frequenza di taglio)
// Uscita canale 1: corda all'unisono (ritardo breve con deriva lenta, come una seconda corda vera)
class Dodici extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'kc', defaultValue: 1500, minValue: 200, maxValue: 12000, automationRate: 'k-rate' }];
  }
  constructor() {
    super();
    const N = 1024, H = 256;
    this.N = N; this.H = H; this.os = N / H; this.lat = N - H; this.rover = this.lat;
    this.inF = new Float32Array(N); this.outF = new Float32Array(N); this.acc = new Float32Array(2 * N);
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    this.lastPh = new Float64Array(N / 2 + 1); this.sumPh = new Float64Array(N / 2 + 1);
    this.aMag = new Float64Array(N / 2 + 1); this.aFrq = new Float64Array(N / 2 + 1);
    this.sMag = new Float64Array(N / 2 + 1); this.sFrq = new Float64Array(N / 2 + 1);
    this.win = new Float64Array(N);
    for (let k = 0; k < N; k++) this.win[k] = 0.5 - 0.5 * Math.cos(2 * Math.PI * k / N);
    // tabelle FFT
    this.rev = new Uint32Array(N); const bits = Math.log2(N);
    for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1); this.rev[i] = r; }
    this.cs = new Float64Array(N / 2); this.sn = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) { this.cs[i] = Math.cos(2 * Math.PI * i / N); this.sn[i] = Math.sin(2 * Math.PI * i / N); }
    // unisono
    this.dl = new Float32Array(8192); this.dw = 0; this.dr = 0; this.dt = 0; this.cnt = 0;
  }
  fft(sign) {
    const N = this.N, re = this.re, im = this.im, rv = this.rev;
    for (let i = 0; i < N; i++) { const j = rv[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const c = this.cs[k], s = sign * this.sn[k];
          const a = i + j, b = a + half;
          const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  }
  frame(kc) {
    const N = this.N, H = this.H, os = this.os, N2 = N / 2, fpb = sampleRate / N, ex = 2 * Math.PI * H / N;
    const re = this.re, im = this.im;
    for (let k = 0; k < N; k++) { re[k] = this.inF[k] * this.win[k]; im[k] = 0; }
    this.fft(-1);
    for (let k = 0; k <= N2; k++) {
      const mag = 2 * Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const ph = Math.atan2(im[k], re[k]);
      let t = ph - this.lastPh[k]; this.lastPh[k] = ph; t -= k * ex;
      let q = Math.trunc(t / Math.PI); if (q >= 0) q += q & 1; else q -= q & 1; t -= Math.PI * q;
      t = os * t / (2 * Math.PI);
      this.aMag[k] = mag; this.aFrq[k] = k * fpb + t * fpb;
    }
    this.sMag.fill(0); this.sFrq.fill(0);
    for (let k = 0; k <= N2; k++) {
      const f = k * fpb; let g = 1;
      if (f > kc) { g = 1 - (f - kc) / kc; if (g <= 0) break; }
      const j = 2 * k; if (j > N2) break;
      this.sMag[j] += this.aMag[k] * g; this.sFrq[j] = this.aFrq[k] * 2;
    }
    for (let k = 0; k <= N2; k++) {
      let t = this.sFrq[k] - k * fpb; t /= fpb; t = 2 * Math.PI * t / os; t += k * ex;
      this.sumPh[k] += t; const m = this.sMag[k];
      re[k] = m * Math.cos(this.sumPh[k]); im[k] = m * Math.sin(this.sumPh[k]);
    }
    for (let k = N2 + 1; k < N; k++) { re[k] = 0; im[k] = 0; }
    this.fft(1);
    for (let k = 0; k < N; k++) this.acc[k] += 2 * this.win[k] * re[k] / (N2 * os);
    for (let k = 0; k < H; k++) this.outF[k] = this.acc[k];
    this.acc.copyWithin(0, H); this.acc.fill(0, N, 2 * N);
    this.inF.copyWithin(0, H, N);
  }
  process(inputs, outputs, params) {
    const x = inputs[0] && inputs[0][0], o = outputs[0], o0 = o[0], o1 = o[1] || o[0];
    const n = o0.length, kc = params.kc[0], sr = sampleRate, dl = this.dl, M = dl.length;
    for (let i = 0; i < n; i++) {
      const v = x ? x[i] : 0;
      // ottava
      this.inF[this.rover] = v; o0[i] = this.outF[this.rover - this.lat]; this.rover++;
      if (this.rover >= this.N) { this.rover = this.lat; this.frame(kc); }
      // unisono: 9 ms ± 0,35 ms che cambia lentamente (pochi centesimi, mai "scordato")
      if ((this.cnt++ & 2047) === 0) this.dt = (Math.random() * 2 - 1) * 0.00035;
      this.dr += (this.dt - this.dr) * 0.00004;
      dl[this.dw] = v;
      const d = (0.009 + this.dr) * sr; let rp = this.dw - d; if (rp < 0) rp += M;
      const a = Math.floor(rp), fr = rp - a, b = (a + 1) % M;
      o1[i] = dl[a] * (1 - fr) + dl[b] * fr;
      this.dw = (this.dw + 1) % M;
    }
    return true;
  }
}
registerProcessor('dodici', Dodici);
