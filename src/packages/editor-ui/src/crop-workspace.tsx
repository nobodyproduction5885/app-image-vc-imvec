'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
} from 'react';

import {
  adjustCropDraft,
  applyCropAspectPreset,
  closeCropWorkflow,
  cropSettingsFromDraft,
  openCropWorkflow,
  resetCropDraft,
  setCropDraft,
  sourceDeltaFromPreviewDelta,
  type CropAspectPreset,
  type CropHandle,
  type CropWorkflowState,
  type OpenCropWorkflowState,
} from './crop-workflow';
import type { CropEditSettings } from './verified-editor-model';

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const HANDLES: readonly CropHandle[] = [
  'north-west',
  'north',
  'north-east',
  'east',
  'south-east',
  'south',
  'south-west',
  'west',
];
const PRESETS: readonly CropAspectPreset[] = ['free', 'original', '1:1', '4:3', '16:9'];

export interface CropWorkspaceProps {
  projectGeneration: number;
  sourceHash: string;
  sourceDataUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  crop: CropEditSettings;
  operationActive: boolean;
  onApply(crop: CropEditSettings): void;
  onClose(): void;
}

const handleLabel = (handle: CropHandle): string =>
  handle === 'move' ? 'Move crop rectangle' : `Resize crop ${handle.replace('-', ' ')} handle`;

export const CropWorkspace = ({
  projectGeneration,
  sourceHash,
  sourceDataUrl,
  sourceWidth,
  sourceHeight,
  crop,
  operationActive,
  onApply,
  onClose,
}: CropWorkspaceProps) => {
  const [state, setState] = useState<CropWorkflowState>(() =>
    openCropWorkflow(
      { status: 'closed', generation: 0 },
      { projectGeneration, sourceHash, sourceWidth, sourceHeight },
      crop,
    ),
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const operationActiveRef = useRef(operationActive);
  const onCloseRef = useRef(onClose);
  operationActiveRef.current = operationActive;
  onCloseRef.current = onClose;

  const close = useCallback((): void => {
    if (operationActiveRef.current) return;
    setState((current) => closeCropWorkflow(current));
    onCloseRef.current();
  }, []);

  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (event.key === 'Escape' && !operationActiveRef.current) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      pointerCleanupRef.current?.();
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [close]);

  if (state.status === 'closed') return null;
  const openState = state as OpenCropWorkflowState;
  const update = (next: OpenCropWorkflowState): void => setState(next);

  const keyboardAdjust = (handle: CropHandle, event: ReactKeyboardEvent): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const amount = event.shiftKey ? 10 : 1;
    const dx = event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0;
    const dy = event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0;
    update(adjustCropDraft(openState, handle, dx, dy));
  };

  const pointerStart = (handle: CropHandle, event: PointerEvent<HTMLElement>): void => {
    const preview = previewRef.current;
    if (!preview || operationActiveRef.current) return;
    pointerCleanupRef.current?.();
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const initial = openState;
    const move = (moveEvent: globalThis.PointerEvent): void => {
      const bounds = preview.getBoundingClientRect();
      const dx = sourceDeltaFromPreviewDelta(
        moveEvent.clientX - startX,
        sourceWidth,
        Math.max(1, bounds.width),
      );
      const dy = sourceDeltaFromPreviewDelta(
        moveEvent.clientY - startY,
        sourceHeight,
        Math.max(1, bounds.height),
      );
      update(adjustCropDraft(initial, handle, dx, dy));
    };
    const finish = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      if (pointerCleanupRef.current === finish) pointerCleanupRef.current = null;
    };
    pointerCleanupRef.current = finish;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish, { once: true });
  };

  const style = {
    '--crop-left': `${(openState.draft.x / sourceWidth) * 100}%`,
    '--crop-top': `${(openState.draft.y / sourceHeight) * 100}%`,
    '--crop-width': `${(openState.draft.width / sourceWidth) * 100}%`,
    '--crop-height': `${(openState.draft.height / sourceHeight) * 100}%`,
    '--crop-aspect': `${sourceWidth} / ${sourceHeight}`,
  } as CSSProperties;

  return (
    <div className="crop-workspace__backdrop">
      <div
        ref={dialogRef}
        className="crop-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-workspace-title"
      >
        <header>
          <div>
            <p className="eyebrow">Original-source pixels</p>
            <h2 id="crop-workspace-title">Crop image</h2>
          </div>
          <button data-initial-focus type="button" disabled={operationActive} onClick={close}>
            Cancel crop edit
          </button>
        </header>
        <div className="crop-workspace__layout">
          <div ref={previewRef} className="crop-workspace__preview" style={style}>
            <img src={sourceDataUrl} alt="Original source for crop selection" draggable={false} />
            <div className="crop-workspace__selection">
              <button
                type="button"
                className="crop-workspace__move"
                disabled={operationActive}
                aria-label={handleLabel('move')}
                title="Arrow keys move 1 pixel; Shift+Arrow moves 10 pixels"
                onKeyDown={(event) => keyboardAdjust('move', event)}
                onPointerDown={(event) => pointerStart('move', event)}
              />
              {HANDLES.map((handle) => (
                <button
                  key={handle}
                  type="button"
                  className={`crop-workspace__handle crop-workspace__handle--${handle}`}
                  disabled={operationActive}
                  aria-label={handleLabel(handle)}
                  title="Arrow keys resize 1 pixel; Shift+Arrow resizes 10 pixels"
                  onKeyDown={(event) => keyboardAdjust(handle, event)}
                  onPointerDown={(event) => pointerStart(handle, event)}
                />
              ))}
            </div>
          </div>
          <form className="crop-workspace__controls" onSubmit={(event) => event.preventDefault()}>
            <fieldset disabled={operationActive}>
              <legend>Source-pixel rectangle</legend>
              {(['x', 'y', 'width', 'height'] as const).map((field) => (
                <label key={field}>
                  {field === 'x' || field === 'y' ? field.toUpperCase() : field}
                  <input
                    type="number"
                    min={field === 'width' || field === 'height' ? 1 : 0}
                    max={field === 'x' || field === 'width' ? sourceWidth : sourceHeight}
                    step={1}
                    value={openState.draft[field]}
                    onChange={(event) =>
                      update(
                        setCropDraft(openState, {
                          ...openState.draft,
                          [field]: Number(event.target.value),
                        }),
                      )
                    }
                  />
                </label>
              ))}
            </fieldset>
            <label>
              Aspect preset
              <select
                value={openState.aspectPreset}
                disabled={operationActive}
                onChange={(event) =>
                  update(applyCropAspectPreset(openState, event.target.value as CropAspectPreset))
                }
              >
                {PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset === 'free' ? 'Free' : preset === 'original' ? 'Original' : preset}
                  </option>
                ))}
              </select>
            </label>
            <p aria-live="polite">
              Source {sourceWidth} × {sourceHeight}; crop x={openState.draft.x}, y=
              {openState.draft.y}, {openState.draft.width} × {openState.draft.height}.
            </p>
            <div className="crop-workspace__actions">
              <button
                type="button"
                disabled={operationActive}
                onClick={() => update(resetCropDraft(openState))}
              >
                Reset crop
              </button>
              <button
                type="button"
                className="button button--primary"
                disabled={operationActive}
                onClick={() => {
                  onApply(cropSettingsFromDraft(openState));
                  close();
                }}
              >
                Apply crop
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
