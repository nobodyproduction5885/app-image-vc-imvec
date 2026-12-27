'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';

import type { ResizeEditSettings } from './verified-editor-model';
import {
  applyResizePercentagePreset,
  disabledResizeSettings,
  openResizeWorkflow,
  resizeSettingsFromDraft,
  setResizeAspectLocked,
  setResizeDraftHeight,
  setResizeDraftWidth,
  type EditingResizeWorkflowState,
  type ResizeWorkspaceCapture,
} from './resize-workflow';

export interface ResizeWorkspaceProps extends ResizeWorkspaceCapture {
  operationActive: boolean;
  onApply: (resize: ResizeEditSettings) => void;
  onClose: () => void;
}

export interface ResizeWorkspaceViewProps {
  state: EditingResizeWorkflowState;
  operationActive: boolean;
  dialogRef?: RefObject<HTMLDivElement>;
  setState: Dispatch<SetStateAction<EditingResizeWorkflowState>>;
  onApply: (resize: ResizeEditSettings) => void;
  onClose: () => void;
}

const focusableSelector =
  'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const ResizeWorkspaceView = ({
  state,
  operationActive,
  dialogRef,
  setState,
  onApply,
  onClose,
}: ResizeWorkspaceViewProps) => {
  const limitMessage = state.validationMessage;
  const outputPixels =
    state.draftWidth !== null && state.draftHeight !== null && !limitMessage
      ? state.draftWidth * state.draftHeight
      : null;

  return (
    <div className="resize-workspace__backdrop">
      <div
        ref={dialogRef}
        className="resize-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resize-workspace-title"
      >
        <header>
          <p className="eyebrow">Non-destructive output transform</p>
          <h2 id="resize-workspace-title">Resize output</h2>
        </header>
        <dl>
          <div>
            <dt>Source dimensions</dt>
            <dd>
              {state.sourceWidth} × {state.sourceHeight}
            </dd>
          </div>
          <div>
            <dt>Crop rectangle</dt>
            <dd>
              x={state.crop.x}, y={state.crop.y}, {state.crop.width} × {state.crop.height}
            </dd>
          </div>
          <div>
            <dt>Oriented pre-resize dimensions</dt>
            <dd>
              {state.preResizeWidth} × {state.preResizeHeight}
            </dd>
          </div>
          <div>
            <dt>Current target</dt>
            <dd>
              {state.resize.resizeEnabled === 1
                ? `${state.resize.resizeWidth} × ${state.resize.resizeHeight}`
                : 'No resize'}
            </dd>
          </div>
          <div>
            <dt>Estimated output</dt>
            <dd>
              {outputPixels !== null && Number.isSafeInteger(outputPixels)
                ? outputPixels.toLocaleString('en-US')
                : 'Invalid'}{' '}
              pixels ·{' '}
              {outputPixels !== null && Number.isSafeInteger(outputPixels * 4)
                ? (outputPixels * 4).toLocaleString('en-US')
                : 'Invalid'}{' '}
              RGBA bytes
            </dd>
          </div>
        </dl>
        <div className="resize-workspace__fields">
          <label>
            Exact width
            <input
              data-initial-focus
              type="text"
              inputMode="numeric"
              value={state.draftWidthText}
              disabled={operationActive}
              onChange={(event) =>
                setState((current) => setResizeDraftWidth(current, event.target.value))
              }
            />
          </label>
          <label>
            Exact height
            <input
              type="text"
              inputMode="numeric"
              value={state.draftHeightText}
              disabled={operationActive}
              onChange={(event) =>
                setState((current) => setResizeDraftHeight(current, event.target.value))
              }
            />
          </label>
          <button
            type="button"
            aria-pressed={state.aspectLocked}
            disabled={operationActive}
            onClick={() =>
              setState((current) => setResizeAspectLocked(current, !current.aspectLocked))
            }
          >
            Lock aspect ratio
          </button>
        </div>
        <div className="resize-workspace__presets" aria-label="Resize percentage presets">
          {([25, 50, 100, 200] as const).map((percentage) => (
            <button
              key={percentage}
              type="button"
              disabled={operationActive}
              onClick={() =>
                setState((current) => applyResizePercentagePreset(current, percentage))
              }
            >
              {percentage}%
            </button>
          ))}
        </div>
        <p role="status" aria-live="polite">
          {limitMessage || `Resize target ${state.draftWidthText} × ${state.draftHeightText}.`}
        </p>
        <div className="resize-workspace__actions">
          <button
            type="button"
            disabled={operationActive}
            onClick={() => {
              onApply(disabledResizeSettings());
              onClose();
            }}
          >
            Reset to no resize
          </button>
          <button
            type="button"
            disabled={operationActive || limitMessage !== null}
            onClick={() => {
              onApply(resizeSettingsFromDraft(state));
              onClose();
            }}
          >
            Apply resize
          </button>
          <button type="button" disabled={operationActive} onClick={onClose}>
            Cancel resize edit
          </button>
        </div>
      </div>
    </div>
  );
};

export const ResizeWorkspace = ({
  operationActive,
  onApply,
  onClose,
  ...capture
}: ResizeWorkspaceProps) => {
  const [state, setState] = useState(() =>
    openResizeWorkflow({ status: 'closed', generation: 0 }, capture),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const operationActiveRef = useRef(operationActive);
  const onCloseRef = useRef(onClose);
  operationActiveRef.current = operationActive;
  onCloseRef.current = onClose;

  const close = useCallback(() => {
    if (!operationActiveRef.current) onCloseRef.current();
  }, []);

  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const dialog = dialogRef.current;
    dialog?.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !operationActiveRef.current) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector));
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [close]);

  return (
    <ResizeWorkspaceView
      state={state}
      operationActive={operationActive}
      dialogRef={dialogRef}
      setState={setState}
      onApply={onApply}
      onClose={close}
    />
  );
};
