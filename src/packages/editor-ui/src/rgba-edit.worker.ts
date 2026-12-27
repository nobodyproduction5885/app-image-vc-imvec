import { handleRgbaEditWorkerMessage } from './rgba-worker-protocol';

interface RgbaWorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
}

const workerScope = self as unknown as RgbaWorkerScope;

workerScope.addEventListener('message', (event) => {
  handleRgbaEditWorkerMessage(event.data, (response, transfer) => {
    workerScope.postMessage(response, transfer);
  });
});
