import { describe, expect, it } from 'vitest';

import { generateScaffold } from '../src/scaffold';

describe('generateScaffold', () => {
  it('produces a renderer plug-in template', () => {
    const output = generateScaffold('plugin', { name: 'trace-reporter' });
    expect(output).toContain('createTraceReporterPlugin');
    expect(output).toContain("name: 'trace-reporter'");
  });

  it('produces a service template', () => {
    const output = generateScaffold('service', { name: 'edge-gateway' });
    expect(output).toContain('createEdgeGatewayService');
    expect(output).toContain("service.log.error(err, 'EdgeGateway service failed to start')");
  });
});
