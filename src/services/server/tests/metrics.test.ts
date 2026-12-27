import { describe, expect, it } from 'vitest';

import { MetricsRegistry, createServerMetrics } from '../src/metrics';

describe('metrics', () => {
  it('records counters, gauges and histograms for server metrics', () => {
    const metrics = createServerMetrics();
    metrics.requests.counter.inc({ method: 'GET', route: '/healthz', status: '200' });
    metrics.requests.duration.observe({ method: 'GET', route: '/healthz' }, 0.123);
    metrics.requests.errors.inc({ method: 'GET', route: '/healthz', status: '500' });
    metrics.requests.inflight.set(undefined, 1);
    metrics.requests.unauthorized.inc({ method: 'GET', route: '/healthz', reason: 'missing' });
    metrics.verifiedRender.uploads.inc({ result: 'accepted', reason: 'none' });
    metrics.verifiedRender.renders.inc({ result: 'not_modified', reason: 'etag_match' });
    metrics.cache.entries.set(undefined, 2);
    metrics.cache.insertions.inc();
    metrics.cache.hits.inc();
    metrics.cache.misses.inc();
    metrics.cache.evictions.inc({ reason: 'expired' });
    metrics.cache.sweeps.inc();
    metrics.cache.inspections.inc({ mode: 'list', result: 'ok' });
    const output = metrics.registry.render();

    expect(output).toContain(
      'imagevc_requests_total{method="GET",route="/healthz",status="200"} 1',
    );
    expect(output).toContain(
      'imagevc_request_duration_seconds_sum{method="GET",route="/healthz"} 0.123',
    );
    expect(output).toContain(
      'imagevc_request_errors_total{method="GET",route="/healthz",status="500"} 1',
    );
    expect(output).toContain('imagevc_requests_inflight 1');
    expect(output).toContain(
      'imagevc_request_unauthorized_total{method="GET",route="/healthz",reason="missing"} 1',
    );
    expect(output).toContain(
      'imagevc_verified_source_uploads_total{result="accepted",reason="none"} 1',
    );
    expect(output).toContain(
      'imagevc_verified_revision_renders_total{result="not_modified",reason="etag_match"} 1',
    );
    expect(output).toContain('imagevc_plan_cache_entries 2');
    expect(output).toContain('imagevc_plan_cache_evictions_total{reason="expired"} 1');
    expect(output).toContain('imagevc_plan_cache_inspections_total{mode="list",result="ok"} 1');
  });

  it('prevents duplicate metric registration', () => {
    const registry = new MetricsRegistry();
    registry.createCounter('example_total', 'Example counter');
    expect(() => registry.createCounter('example_total', 'duplicate')).toThrow('already exists');
  });
});
