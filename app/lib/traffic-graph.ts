type TrafficObservation<T> = {
  sample: T;
  time: number;
  rx: number | null;
  tx: number | null;
};

type TrafficPoint<T> = TrafficObservation<T> & {
  rx: number;
  tx: number;
  segmentStart: boolean;
};

type TrafficSeriesOptions<T> = {
  timestamp: (sample: T) => unknown;
  rx: (sample: T) => unknown;
  tx: (sample: T) => unknown;
  identity?: (sample: T) => unknown;
  maxGapMs?: number;
  adjacent?: (previous: T, current: T) => boolean;
};

/** SQLite timestamps without an offset are UTC, regardless of browser timezone. */
export function parseTrafficTimestamp(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value !== "string") return NaN;
  const normalized = value.trim().replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.test(normalized)) return NaN;
  const timestamp = normalized.length === 10 ? normalized + "T00:00:00Z"
    : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + "Z";
  return Date.parse(timestamp);
}

function measuredRate(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0 ? rate : null;
}

/** Keep missing/reset observations as breaks; only measured values form points. */
export function buildTrafficSeries<T>(samples: T[], options: TrafficSeriesOptions<T>): {
  observations: TrafficObservation<T>[];
  points: TrafficPoint<T>[];
  startTime: number | null;
  endTime: number | null;
} {
  const observations = samples.map(sample => ({
    sample,
    time: parseTrafficTimestamp(options.timestamp(sample)),
    rx: measuredRate(options.rx(sample)),
    tx: measuredRate(options.tx(sample)),
  })).filter(observation => Number.isFinite(observation.time)).sort((a, b) => a.time - b.time);
  const points: TrafficPoint<T>[] = [];
  const maxGap = Number.isFinite(options.maxGapMs) ? Math.max(0, options.maxGapMs!) : Infinity;
  let previous: TrafficPoint<T> | undefined;
  let interrupted = true;
  for (const observation of observations) {
    if (observation.rx === null || observation.tx === null) {
      interrupted = true;
      continue;
    }
    let sameIdentity = true;
    if (options.identity && previous) {
      const previousIdentity = options.identity(previous.sample);
      const currentIdentity = options.identity(observation.sample);
      sameIdentity = previousIdentity !== null && previousIdentity !== undefined && previousIdentity !== ""
        && currentIdentity !== null && currentIdentity !== undefined && currentIdentity !== ""
        && Object.is(previousIdentity, currentIdentity);
    }
    const segmentStart = !previous || interrupted || !sameIdentity
      || observation.time <= previous.time || observation.time - previous.time > maxGap
      || Boolean(options.adjacent && !options.adjacent(previous.sample, observation.sample));
    const point = { ...observation, rx: observation.rx, tx: observation.tx, segmentStart };
    points.push(point);
    previous = point;
    interrupted = false;
  }
  return {
    observations,
    points,
    startTime: observations.length ? observations[0].time : null,
    endTime: observations.length ? observations[observations.length - 1].time : null,
  };
}

/** Position actual timestamps, not sample indexes; an isolated time is centered. */
export function trafficPointX(time: number, start: number, end: number, width: number, pad = 0): number {
  if (![time, start, end, width].every(Number.isFinite) || end <= start) return width / 2;
  const inset = Math.max(0, Math.min(Number.isFinite(pad) ? pad : 0, width / 2));
  const fraction = Math.max(0, Math.min(1, (time - start) / (end - start)));
  return inset + fraction * (width - 2 * inset);
}
