// AudioWorklet: procedural 4-cylinder turbo engine (Mégane R.S. 1.8 TCe flavour).
// Every firing event spawns an exhaust pressure pulse (two damped resonances + a rasp of noise).
// Firing order irregularities and per-cylinder gain differences give the idle its lumpy burble;
// on overrun (closed throttle at high rpm) unburnt mixture pops in the exhaust.

class EngineProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 0, minValue: 0, maxValue: 9000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'overrun', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'combustion', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.crank = 0;          // in firing intervals (half revolutions)
    this.cyl = 0;
    this.pulses = [];        // active pulses {t, amp, f1, f2, rasp, pop}
    this.rpm = 0;
    this.load = 0;
    this.cylGain = [1.0, 0.86, 1.08, 0.93];
    this.cylDelay = [0, 0.04, -0.03, 0.02];
    this.lp = 0;
    this.lp2 = 0;
    this.hp = 0;
    this.seed = 12345;
  }

  rand() {
    // xorshift
    let x = this.seed;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  process(_inputs, outputs, params) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const sr = sampleRate;
    const rpmT = params.rpm[0];
    const loadT = params.load[0];
    const overrun = params.overrun[0];
    const comb = params.combustion[0];

    for (let i = 0; i < L.length; i++) {
      // parameter smoothing (~20 ms)
      this.rpm += (rpmT - this.rpm) * 0.0012;
      this.load += (loadT - this.load) * 0.002;
      const rpm = this.rpm;
      const firingHz = (rpm / 60) * 2; // 4 cylinders, 4-stroke: 2 firings per revolution

      const prev = this.crank;
      this.crank += firingHz / sr;
      if (Math.floor(this.crank + this.cylDelay[this.cyl]) > Math.floor(prev + this.cylDelay[this.cyl]) && rpm > 30) {
        const c = this.cyl;
        this.cyl = (this.cyl + 1) & 3;
        const idleLump = Math.max(0, 1 - rpm / 2500);
        let amp = this.cylGain[c] * (1 + (this.rand() - 0.5) * (0.25 * idleLump + 0.06));
        // without combustion (starter cranking) the pulses are just compression puffs
        amp *= 0.18 + 0.82 * comb;
        amp *= 0.55 + 0.45 * this.load + Math.min(1, rpm / 6000) * 0.3;
        const pipe = 92 + rpm * 0.006; // exhaust pipe resonance drifts up with gas temperature
        this.pulses.push({ t: 0, amp, f1: pipe * (1 + (this.rand() - 0.5) * 0.04), f2: 260 + rpm * 0.02, rasp: 0.25 + 0.75 * this.load, pop: 0 });
        // overrun crackle
        if (overrun > 0.01 && comb > 0.5 && this.rand() < overrun * 0.35) {
          this.pulses.push({ t: -this.rand() * 0.01, amp: 1.6 + this.rand() * 1.6, f1: 140 + this.rand() * 90, f2: 900 + this.rand() * 900, rasp: 3, pop: 1 });
        }
        if (this.pulses.length > 24) this.pulses.splice(0, this.pulses.length - 24);
      }

      // sum active pulses
      let s = 0;
      for (let k = this.pulses.length - 1; k >= 0; k--) {
        const p = this.pulses[k];
        p.t += 1 / sr;
        if (p.t < 0) continue;
        const t = p.t;
        const env1 = Math.exp(-t * (p.pop ? 55 : 38));
        const env2 = Math.exp(-t * (p.pop ? 120 : 90));
        const attack = Math.min(1, t * 2500);
        const noise = (this.rand() * 2 - 1) * Math.exp(-t * (p.pop ? 70 : 160)) * p.rasp;
        s += p.amp * attack * (env1 * Math.sin(6.2832 * p.f1 * t) + 0.45 * env2 * Math.sin(6.2832 * p.f2 * t + 1.3) + 0.35 * noise);
        if (env1 < 0.002) this.pulses.splice(k, 1);
      }

      // tone: dc-block, low-pass that opens with load and rpm, soft saturation
      this.hp += (s - this.hp) * 0.0015;
      let x = s - this.hp;
      const cutoff = 500 + rpm * 0.45 + this.load * 1800;
      const a = 1 - Math.exp((-6.2832 * cutoff) / sr);
      this.lp += (x - this.lp) * a;
      this.lp2 += (this.lp - this.lp2) * a;
      // more firings per second overlap and add up: compensate so high rpm stays punchy instead of square-ish
      x = this.lp2 * (1.3 + this.load * 0.9) / (1 + rpm / 2200);
      x = Math.tanh(x) * 0.5;
      L[i] = x;
      R[i] = x;
    }
    return true;
  }
}

registerProcessor('engine-processor', EngineProcessor);
