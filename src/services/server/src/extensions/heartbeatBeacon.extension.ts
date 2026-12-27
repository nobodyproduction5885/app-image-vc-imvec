import type { ServerExtension } from './extensionHost.js';
import type { HeartbeatSnapshot } from '../observability/heartbeat.js';

const EXTENSION_NAME = 'heartbeat-beacon';

/**
 * HeartbeatBeacon subscribes to the server heartbeat and logs degradations so operators
 * can react without scraping metrics dashboards.
 */
export const createHeartbeatBeaconExtension = (): ServerExtension => {
  let latest: HeartbeatSnapshot | null = null;
  let unsubscribe: (() => void) | undefined;

  return {
    name: EXTENSION_NAME,
    register: (context) => {
      unsubscribe = context.heartbeat.subscribe((snapshot) => {
        latest = snapshot;
        if (snapshot.status === 'ok') return;
        context.logger.warn(
          { extension: EXTENSION_NAME, status: snapshot.status, reasons: snapshot.reasons },
          'server heartbeat degraded',
        );
      }).unsubscribe;
      context.logger.info({ extension: EXTENSION_NAME }, 'heartbeat beacon extension ready');
    },
    reportHealth: () => {
      if (!latest) {
        return {
          name: EXTENSION_NAME,
          status: 'degraded',
          detail: 'Heartbeat snapshot not observed yet',
        };
      }
      const detail = JSON.stringify({ status: latest.status, reasons: latest.reasons });
      if (latest.status === 'ok') {
        return { name: EXTENSION_NAME, status: 'ok', detail };
      }
      if (latest.status === 'degraded') {
        return { name: EXTENSION_NAME, status: 'degraded', detail };
      }
      return { name: EXTENSION_NAME, status: 'error', detail };
    },
    shutdown: () => {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = undefined;
      }
    },
  };
};
