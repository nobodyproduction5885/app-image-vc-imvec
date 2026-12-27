import { inspect } from 'node:util';

export type LabelValues = Record<string, string>;

export interface MetricDescriptor {
  readonly name: string;
  readonly help: string;
  readonly labelNames: readonly string[];
}

export interface MetricsRegistryDump {
  counters: Array<{
    name: string;
    descriptor: MetricDescriptor;
    entries: ReturnType<CounterMetric['entries']>;
  }>;
  gauges: Array<{
    name: string;
    descriptor: MetricDescriptor;
    entries: ReturnType<GaugeMetric['entries']>;
  }>;
  histograms: Array<{
    name: string;
    descriptor: MetricDescriptor;
    buckets: readonly number[];
    entries: ReturnType<HistogramMetric['entries']>;
  }>;
}

const serializeLabels = (names: readonly string[], values: LabelValues | undefined): string => {
  if (!values) return '';
  return names
    .map((name) => {
      const raw = values[name] ?? '';
      const sanitized = raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
      return `${name}="${sanitized}"`;
    })
    .join(',');
};

const toKey = (names: readonly string[], values: LabelValues | undefined): string => {
  if (!values || names.length === 0) return '';
  return names.map((name) => `${name}:${values[name] ?? ''}`).join('|');
};

/**
 * Prometheus-style counter that tracks monotonically increasing values with optional labels.
 */
export class CounterMetric {
  private readonly samples = new Map<string, { labels: LabelValues; value: number }>();

  constructor(private readonly descriptor: MetricDescriptor) {}

  inc(labels: LabelValues | undefined = undefined, value = 1): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(
        `Counter increment must be a non-negative finite number, received ${value}`,
      );
    }
    const key = toKey(this.descriptor.labelNames, labels);
    const entry = this.samples.get(key);
    if (entry) {
      entry.value += value;
      return;
    }
    const normalized: LabelValues = {};
    for (const name of this.descriptor.labelNames) {
      normalized[name] = labels?.[name] ?? '';
    }
    this.samples.set(key, { labels: normalized, value });
  }

  entries(): Array<{ labels: LabelValues; value: number }> {
    return [...this.samples.values()];
  }

  describe(): MetricDescriptor {
    return this.descriptor;
  }
}

/**
 * Prometheus-style gauge that stores the latest numeric value for a label set.
 */
export class GaugeMetric {
  private readonly samples = new Map<string, { labels: LabelValues; value: number }>();

  constructor(private readonly descriptor: MetricDescriptor) {}

  set(labels: LabelValues | undefined, value: number): void {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Gauge value must be finite, received ${value}`);
    }
    const key = toKey(this.descriptor.labelNames, labels);
    const normalized: LabelValues = {};
    for (const name of this.descriptor.labelNames) {
      normalized[name] = labels?.[name] ?? '';
    }
    this.samples.set(key, { labels: normalized, value });
  }

  entries(): Array<{ labels: LabelValues; value: number }> {
    return [...this.samples.values()];
  }

  describe(): MetricDescriptor {
    return this.descriptor;
  }
}

interface HistogramSample {
  labels: LabelValues;
  buckets: number[];
  sum: number;
  count: number;
}

export class HistogramMetric {
  private readonly samples = new Map<string, HistogramSample>();

  constructor(
    private readonly descriptor: MetricDescriptor,
    private readonly buckets: readonly number[],
  ) {}

  observe(labels: LabelValues | undefined, value: number): void {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(
        `Histogram observations must be non-negative finite numbers, received ${value}`,
      );
    }
    const key = toKey(this.descriptor.labelNames, labels);
    let sample = this.samples.get(key);
    if (!sample) {
      const normalized: LabelValues = {};
      for (const name of this.descriptor.labelNames) {
        normalized[name] = labels?.[name] ?? '';
      }
      sample = {
        labels: normalized,
        buckets: new Array(this.buckets.length + 1).fill(0),
        sum: 0,
        count: 0,
      };
      this.samples.set(key, sample);
    }

    sample.count += 1;
    sample.sum += value;
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]!) {
        sample.buckets[i]! += 1;
      }
    }
    sample.buckets[this.buckets.length]! += 1;
  }

  entries(): Array<{ labels: LabelValues; buckets: number[]; sum: number; count: number }> {
    return [...this.samples.values()].map((sample) => ({
      labels: sample.labels,
      buckets: [...sample.buckets],
      sum: sample.sum,
      count: sample.count,
    }));
  }

  describe(): MetricDescriptor {
    return this.descriptor;
  }

  getBuckets(): readonly number[] {
    return this.buckets;
  }
}

/**
 * Registry for defining counters, gauges, and histograms and rendering them in Prometheus text format.
 */
export class MetricsRegistry {
  private readonly counters = new Map<string, CounterMetric>();
  private readonly gauges = new Map<string, GaugeMetric>();
  private readonly histograms = new Map<string, HistogramMetric>();

  createCounter(name: string, help: string, labelNames: readonly string[] = []): CounterMetric {
    if (this.counters.has(name) || this.gauges.has(name) || this.histograms.has(name)) {
      throw new Error(`Metric with name ${name} already exists`);
    }
    const metric = new CounterMetric({ name, help, labelNames });
    this.counters.set(name, metric);
    return metric;
  }

  createGauge(name: string, help: string, labelNames: readonly string[] = []): GaugeMetric {
    if (this.counters.has(name) || this.gauges.has(name) || this.histograms.has(name)) {
      throw new Error(`Metric with name ${name} already exists`);
    }
    const metric = new GaugeMetric({ name, help, labelNames });
    this.gauges.set(name, metric);
    return metric;
  }

  createHistogram(
    name: string,
    help: string,
    buckets: readonly number[],
    labelNames: readonly string[] = [],
  ): HistogramMetric {
    if (this.counters.has(name) || this.gauges.has(name) || this.histograms.has(name)) {
      throw new Error(`Metric with name ${name} already exists`);
    }
    if (buckets.length === 0) {
      throw new Error(`Histogram ${name} must declare at least one bucket`);
    }
    if (
      !buckets.every(
        (value, index, array) =>
          Number.isFinite(value) && value >= 0 && (index === 0 || value > array[index - 1]!),
      )
    ) {
      throw new Error(`Histogram ${name} buckets must be finite, sorted, and non-negative`);
    }
    const metric = new HistogramMetric({ name, help, labelNames }, buckets);
    this.histograms.set(name, metric);
    return metric;
  }

  render(): string {
    const sections: string[] = [];
    const serialize = (descriptor: MetricDescriptor, type: string) => {
      sections.push(`# HELP ${descriptor.name} ${descriptor.help}`);
      sections.push(`# TYPE ${descriptor.name} ${type}`);
    };

    for (const metric of [...this.counters.values()].sort((a, b) =>
      a.describe().name.localeCompare(b.describe().name),
    )) {
      const descriptor = metric.describe();
      serialize(descriptor, 'counter');
      for (const entry of metric.entries()) {
        const labels = serializeLabels(descriptor.labelNames, entry.labels);
        const labelSuffix = labels ? `{${labels}}` : '';
        sections.push(`${descriptor.name}${labelSuffix} ${entry.value}`);
      }
    }

    for (const metric of [...this.gauges.values()].sort((a, b) =>
      a.describe().name.localeCompare(b.describe().name),
    )) {
      const descriptor = metric.describe();
      serialize(descriptor, 'gauge');
      for (const entry of metric.entries()) {
        const labels = serializeLabels(descriptor.labelNames, entry.labels);
        const labelSuffix = labels ? `{${labels}}` : '';
        sections.push(`${descriptor.name}${labelSuffix} ${entry.value}`);
      }
    }

    for (const metric of [...this.histograms.values()].sort((a, b) =>
      a.describe().name.localeCompare(b.describe().name),
    )) {
      const descriptor = metric.describe();
      serialize(descriptor, 'histogram');
      const buckets = metric.getBuckets();
      for (const entry of metric.entries()) {
        const labels = serializeLabels(descriptor.labelNames, entry.labels);
        for (let i = 0; i < buckets.length; i++) {
          const le = buckets[i]!;
          const bucketLabels = labels ? `${labels},le="${le}"` : `le="${le}"`;
          sections.push(`${descriptor.name}_bucket{${bucketLabels}} ${entry.buckets[i]!}`);
        }
        const infLabels = labels ? `${labels},le="+Inf"` : 'le="+Inf"';
        sections.push(`${descriptor.name}_bucket{${infLabels}} ${entry.buckets[buckets.length]!}`);
        const sumLabels = labels ? `{${labels}}` : '';
        sections.push(`${descriptor.name}_sum${sumLabels} ${entry.sum}`);
        sections.push(`${descriptor.name}_count${sumLabels} ${entry.count}`);
      }
    }

    if (sections.length === 0) {
      return '';
    }
    return sections.join('\n') + '\n';
  }

  dump(): MetricsRegistryDump {
    return {
      counters: [...this.counters.entries()].map(([name, metric]) => ({
        name,
        descriptor: metric.describe(),
        entries: metric.entries(),
      })),
      gauges: [...this.gauges.entries()].map(([name, metric]) => ({
        name,
        descriptor: metric.describe(),
        entries: metric.entries(),
      })),
      histograms: [...this.histograms.entries()].map(([name, metric]) => ({
        name,
        descriptor: metric.describe(),
        buckets: metric.getBuckets(),
        entries: metric.entries(),
      })),
    };
  }
}

export interface ServerMetrics {
  registry: MetricsRegistry;
  requests: {
    duration: HistogramMetric;
    counter: CounterMetric;
    errors: CounterMetric;
    inflight: GaugeMetric;
    unauthorized: CounterMetric;
  };
  verifiedRender: {
    uploads: CounterMetric;
    renders: CounterMetric;
  };
  cache: {
    entries: GaugeMetric;
    hits: CounterMetric;
    misses: CounterMetric;
    insertions: CounterMetric;
    refreshes: CounterMetric;
    evictions: CounterMetric;
    sweeps: CounterMetric;
    inspections: CounterMetric;
    persistence: {
      writes: CounterMetric;
      failures: CounterMetric;
      restored: CounterMetric;
      lastSuccess: GaugeMetric;
      lastFailure: GaugeMetric;
      pending: GaugeMetric;
      entryCount: GaugeMetric;
    };
  };
  extensions: {
    active: GaugeMetric;
    failures: CounterMetric;
    events: CounterMetric;
    invocations: CounterMetric;
    latency: HistogramMetric;
    heartbeat: GaugeMetric;
    health: GaugeMetric;
  };
  server: {
    lastEvent: GaugeMetric;
    status: GaugeMetric;
    incidents: CounterMetric;
  };
}

const REQUEST_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const EXTENSION_LATENCY_BUCKETS = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 2, 5];

/**
 * Create the structured metrics registry used throughout the Fastify server.
 *
 * @returns Counter, gauge, and histogram handles plus the backing registry.
 */
export const createServerMetrics = (): ServerMetrics => {
  const registry = new MetricsRegistry();
  const counter = registry.createCounter('imagevc_requests_total', 'Total HTTP requests', [
    'method',
    'route',
    'status',
  ]);
  const duration = registry.createHistogram(
    'imagevc_request_duration_seconds',
    'HTTP request latency in seconds',
    REQUEST_DURATION_BUCKETS,
    ['method', 'route'],
  );
  const inflight = registry.createGauge(
    'imagevc_requests_inflight',
    'Number of HTTP requests currently in flight',
  );
  const errors = registry.createCounter(
    'imagevc_request_errors_total',
    'HTTP requests resulting in errors',
    ['method', 'route', 'status'],
  );
  const unauthorized = registry.createCounter(
    'imagevc_request_unauthorized_total',
    'HTTP requests rejected due to missing or invalid authentication',
    ['method', 'route', 'reason'],
  );
  const verifiedSourceUploads = registry.createCounter(
    'imagevc_verified_source_uploads_total',
    'Verified PNG source upload outcomes',
    ['result', 'reason'],
  );
  const verifiedRevisionRenders = registry.createCounter(
    'imagevc_verified_revision_renders_total',
    'Verified revision render outcomes',
    ['result', 'reason'],
  );
  const cacheEntries = registry.createGauge(
    'imagevc_plan_cache_entries',
    'Current number of warmed plan cache entries',
  );
  const cacheHits = registry.createCounter('imagevc_plan_cache_hits_total', 'Plan cache hit count');
  const cacheMisses = registry.createCounter(
    'imagevc_plan_cache_misses_total',
    'Plan cache miss count',
  );
  const cacheInsertions = registry.createCounter(
    'imagevc_plan_cache_insertions_total',
    'Number of plans inserted into the cache',
  );
  const cacheRefreshes = registry.createCounter(
    'imagevc_plan_cache_refreshes_total',
    'Plan cache TTL refresh operations by mode',
    ['mode'],
  );
  const cacheEvictions = registry.createCounter(
    'imagevc_plan_cache_evictions_total',
    'Plan cache evictions by reason',
    ['reason'],
  );
  const cacheSweeps = registry.createCounter(
    'imagevc_plan_cache_sweeps_total',
    'Count of background cache sweep cycles',
  );
  const cacheInspections = registry.createCounter(
    'imagevc_plan_cache_inspections_total',
    'Plan cache inspection requests by mode/result',
    ['mode', 'result'],
  );
  const cachePersistenceWrites = registry.createCounter(
    'imagevc_plan_cache_persistence_writes_total',
    'Plan cache persistence snapshot writes',
  );
  const cachePersistenceFailures = registry.createCounter(
    'imagevc_plan_cache_persistence_failures_total',
    'Plan cache persistence flush failures',
  );
  const cachePersistenceRestored = registry.createCounter(
    'imagevc_plan_cache_persistence_restored_total',
    'Plan cache entries restored from snapshot',
  );
  const cachePersistenceLastSuccess = registry.createGauge(
    'imagevc_plan_cache_persistence_last_success_timestamp',
    'Unix timestamp of the last successful persistence flush',
  );
  const cachePersistenceLastFailure = registry.createGauge(
    'imagevc_plan_cache_persistence_last_failure_timestamp',
    'Unix timestamp of the last failed persistence flush',
  );
  const cachePersistencePending = registry.createGauge(
    'imagevc_plan_cache_persistence_pending',
    'Whether a persistence flush is scheduled (1=yes,0=no)',
  );
  const cachePersistenceEntryCount = registry.createGauge(
    'imagevc_plan_cache_persistence_entry_count',
    'Number of entries written during the last persistence flush',
  );
  const extensionActive = registry.createGauge(
    'imagevc_extensions_active',
    'Number of registered server extensions',
  );
  const extensionFailures = registry.createCounter(
    'imagevc_extension_failures_total',
    'Server extension hook failures by stage',
    ['extension', 'stage'],
  );
  const extensionEvents = registry.createCounter(
    'imagevc_extension_events_total',
    'Server extension events emitted by the host',
    ['event'],
  );
  const extensionInvocations = registry.createCounter(
    'imagevc_extension_invocations_total',
    'Server extension hook invocations by extension and event',
    ['extension', 'event'],
  );
  const extensionLatency = registry.createHistogram(
    'imagevc_extension_latency_seconds',
    'Server extension hook latency in seconds',
    EXTENSION_LATENCY_BUCKETS,
    ['extension', 'event'],
  );
  const extensionHeartbeat = registry.createGauge(
    'imagevc_extension_last_event_timestamp',
    'Last observed extension event timestamp (unix seconds)',
    ['event'],
  );
  const extensionHealth = registry.createGauge(
    'imagevc_extension_health_status',
    'Current health status score per extension (1=ok, 0.5=degraded, 0=error)',
    ['extension'],
  );
  const serverLastEvent = registry.createGauge(
    'imagevc_server_last_event_timestamp',
    'Last observed server event timestamp (unix seconds)',
    ['component'],
  );
  const serverStatus = registry.createGauge(
    'imagevc_server_heartbeat_status',
    'Server heartbeat status score (1=ok, 0.5=degraded, 0=stale)',
    ['component'],
  );
  const serverIncidents = registry.createCounter(
    'imagevc_server_incidents_total',
    'Server heartbeat incidents observed by type and severity',
    ['type', 'severity'],
  );

  return {
    registry,
    requests: { duration, counter, errors, inflight, unauthorized },
    verifiedRender: {
      uploads: verifiedSourceUploads,
      renders: verifiedRevisionRenders,
    },
    cache: {
      entries: cacheEntries,
      hits: cacheHits,
      misses: cacheMisses,
      insertions: cacheInsertions,
      refreshes: cacheRefreshes,
      evictions: cacheEvictions,
      sweeps: cacheSweeps,
      inspections: cacheInspections,
      persistence: {
        writes: cachePersistenceWrites,
        failures: cachePersistenceFailures,
        restored: cachePersistenceRestored,
        lastSuccess: cachePersistenceLastSuccess,
        lastFailure: cachePersistenceLastFailure,
        pending: cachePersistencePending,
        entryCount: cachePersistenceEntryCount,
      },
    },
    extensions: {
      active: extensionActive,
      failures: extensionFailures,
      events: extensionEvents,
      invocations: extensionInvocations,
      latency: extensionLatency,
      heartbeat: extensionHeartbeat,
      health: extensionHealth,
    },
    server: {
      lastEvent: serverLastEvent,
      status: serverStatus,
      incidents: serverIncidents,
    },
  };
};

/**
 * Render the metrics registry into a string suitable for structured logging.
 */
export const formatMetricsForLogging = (metrics: MetricsRegistry): string =>
  inspect(metrics.dump(), { depth: null, breakLength: 80 });
