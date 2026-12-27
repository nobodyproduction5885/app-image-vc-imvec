import type { Renderer } from '@imagevc/engine';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  createDisabledLegacyRenderer,
  ensureLegacyPlanRenderingEnabled,
  LEGACY_RENDER_DISABLED_ERROR,
  LEGACY_RENDER_DISABLED_MESSAGE,
  LegacyPlanRenderingDisabledError,
  resolveLegacyRenderer,
} from '../src/legacyRenderCompatibility';

const createRenderer = (): Renderer => ({
  warm: vi.fn(async () => undefined),
  render: vi.fn(async () => new Uint8Array([1])),
  assemble: vi.fn(async () => new Uint8Array([2])),
  purge: vi.fn(),
});

describe('legacy render compatibility', () => {
  it('rejects every rendering operation with one stable disabled error', async () => {
    const renderer = createDisabledLegacyRenderer();

    await expect(renderer.warm({} as never, {} as never)).rejects.toMatchObject({
      name: 'LegacyPlanRenderingDisabledError',
      code: LEGACY_RENDER_DISABLED_ERROR,
      message: LEGACY_RENDER_DISABLED_MESSAGE,
    });
    await expect(renderer.render({} as never, {} as never, {} as never)).rejects.toBeInstanceOf(
      LegacyPlanRenderingDisabledError,
    );
    await expect(renderer.assemble({} as never, {} as never)).rejects.toThrow(
      LEGACY_RENDER_DISABLED_MESSAGE,
    );
    expect(() => renderer.purge?.('sha256:unused')).not.toThrow();
  });

  it('does not construct or expose an injected placeholder renderer while disabled', () => {
    const injectedRenderer = createRenderer();
    const rendererFactory = vi.fn(createRenderer);

    const renderer = resolveLegacyRenderer({
      enabled: false,
      injectedRenderer,
      rendererFactory,
    });

    expect(renderer).not.toBe(injectedRenderer);
    expect(rendererFactory).not.toHaveBeenCalled();
  });

  it('uses an injected renderer when compatibility mode is enabled', () => {
    const injectedRenderer = createRenderer();
    const rendererFactory = vi.fn(createRenderer);

    expect(
      resolveLegacyRenderer({
        enabled: true,
        injectedRenderer,
        rendererFactory,
      }),
    ).toBe(injectedRenderer);
    expect(rendererFactory).not.toHaveBeenCalled();
  });

  it('constructs the placeholder renderer only when explicitly enabled', () => {
    const createdRenderer = createRenderer();
    const rendererFactory = vi.fn(() => createdRenderer);

    expect(
      resolveLegacyRenderer({
        enabled: true,
        injectedRenderer: undefined,
        rendererFactory,
      }),
    ).toBe(createdRenderer);
    expect(rendererFactory).toHaveBeenCalledOnce();
  });

  it('returns the stable 410 response before disabled legacy route work', () => {
    const status = vi.fn();
    const send = vi.fn();
    const reply = { status, send } as unknown as FastifyReply;
    status.mockReturnValue(reply);

    expect(
      ensureLegacyPlanRenderingEnabled(
        { enabled: false, mode: 'disabled' },
        {} as FastifyRequest,
        reply,
      ),
    ).toBe(false);
    expect(status).toHaveBeenCalledWith(410);
    expect(send).toHaveBeenCalledWith({
      error: 'legacy_render_disabled',
      message:
        'Legacy manifest/tile rendering is disabled. Use the verified PNG source and revision render API.',
    });
  });

  it('allows enabled compatibility routes without writing a response', () => {
    const status = vi.fn();
    const send = vi.fn();
    const reply = { status, send } as unknown as FastifyReply;

    expect(
      ensureLegacyPlanRenderingEnabled(
        { enabled: true, mode: 'placeholder-compatibility' },
        {} as FastifyRequest,
        reply,
      ),
    ).toBe(true);
    expect(status).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
