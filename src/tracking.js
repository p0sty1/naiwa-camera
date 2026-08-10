const TWO_PI = Math.PI * 2;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function smoothingAlpha(cutoff, deltaSeconds) {
  const tau = 1 / (TWO_PI * Math.max(cutoff, 0.0001));
  return 1 / (1 + tau / Math.max(deltaSeconds, 0.0001));
}

class LowPassFilter {
  constructor() {
    this.value = 0;
    this.ready = false;
  }

  filter(value, alpha) {
    if (!this.ready) {
      this.value = value;
      this.ready = true;
      return value;
    }
    this.value += (value - this.value) * alpha;
    return this.value;
  }

  reset() {
    this.ready = false;
  }
}

export class OneEuroFilter {
  constructor({ minCutoff = 1.05, beta = 0.035, derivativeCutoff = 1 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.derivativeCutoff = derivativeCutoff;
    this.signal = new LowPassFilter();
    this.derivative = new LowPassFilter();
    this.lastRaw = null;
    this.lastTime = null;
  }

  filter(value, timestampMs, confidence = 1) {
    if (!Number.isFinite(value)) return this.signal.ready ? this.signal.value : 0;
    if (this.lastTime === null || timestampMs <= this.lastTime) {
      this.lastRaw = value;
      this.lastTime = timestampMs;
      return this.signal.filter(value, 1);
    }

    const deltaSeconds = clamp((timestampMs - this.lastTime) / 1000, 1 / 240, 0.12);
    const rawDerivative = (value - this.lastRaw) / deltaSeconds;
    const filteredDerivative = this.derivative.filter(
      rawDerivative,
      smoothingAlpha(this.derivativeCutoff, deltaSeconds),
    );
    const trust = clamp(confidence, 0.05, 1);
    const cutoff = this.minCutoff * (0.38 + trust * 0.62)
      + this.beta * trust * Math.abs(filteredDerivative);

    this.lastRaw = value;
    this.lastTime = timestampMs;
    return this.signal.filter(value, smoothingAlpha(cutoff, deltaSeconds));
  }

  reset() {
    this.signal.reset();
    this.derivative.reset();
    this.lastRaw = null;
    this.lastTime = null;
  }
}

export class LandmarkStabilizer {
  constructor(options = {}) {
    this.options = options;
    this.filters = [];
    this.lastOutput = [];
  }

  ensure(index) {
    if (!this.filters[index]) {
      this.filters[index] = {
        x: new OneEuroFilter(this.options),
        y: new OneEuroFilter(this.options),
        z: new OneEuroFilter({ ...this.options, minCutoff: (this.options.minCutoff ?? 1.05) * 0.72 }),
      };
    }
    return this.filters[index];
  }

  filter(landmarks, timestampMs, confidenceFor = (point) => point.visibility ?? point.presence ?? 1) {
    if (!landmarks?.length) return this.lastOutput;
    this.lastOutput = landmarks.map((point, index) => {
      const filters = this.ensure(index);
      const confidence = clamp(confidenceFor(point, index) ?? 1, 0, 1);
      return {
        ...point,
        x: filters.x.filter(point.x, timestampMs, confidence),
        y: filters.y.filter(point.y, timestampMs, confidence),
        z: filters.z.filter(point.z ?? 0, timestampMs, confidence),
      };
    });
    return this.lastOutput;
  }

  reset() {
    for (const axes of this.filters) {
      axes?.x.reset();
      axes?.y.reset();
      axes?.z.reset();
    }
    this.filters = [];
    this.lastOutput = [];
  }
}

export function measureHandGesture(landmarks) {
  if (!landmarks?.length || landmarks.length < 21) {
    return { openness: 0, pinch: 0, curl: 0, palmAngle: 0 };
  }
  const distance = (a, b) => Math.hypot(
    landmarks[a].x - landmarks[b].x,
    landmarks[a].y - landmarks[b].y,
    (landmarks[a].z ?? 0) - (landmarks[b].z ?? 0),
  );
  const palmSize = Math.max(distance(0, 9), distance(5, 17), 0.0001);
  const tipSpread = [4, 8, 12, 16, 20]
    .reduce((sum, index) => sum + distance(0, index) / palmSize, 0) / 5;
  const openness = clamp((tipSpread - 1.05) / 1.15, 0, 1);
  const pinch = 1 - clamp(distance(4, 8) / (palmSize * 0.72), 0, 1);
  const palmAngle = Math.atan2(
    -(landmarks[9].y - landmarks[0].y),
    landmarks[9].x - landmarks[0].x,
  ) + Math.PI / 2;
  return {
    openness,
    pinch,
    curl: 1 - openness,
    palmAngle,
  };
}
