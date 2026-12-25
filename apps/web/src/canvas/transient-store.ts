import { DEFAULT_VIEWPORT } from "@mirro/canvas-engine";
import type { Point, Size, Viewport } from "@mirro/canvas-engine";

export type TransientListener = () => void;

export interface ViewportSnapshot {
  readonly viewport: Viewport;
  readonly containerSize: Size;
}

/**
 * Lightweight external store for high-frequency transient canvas UI state
 * (viewport pan/zoom, container size, cursor world coords, and active gesture flag).
 * Subscribing components update independently without re-rendering App.
 */
export interface BoardTransientStore {
  getViewportSnapshot(): ViewportSnapshot;
  getCursorWorld(): Point | null;
  getIsInteracting(): boolean;

  setViewport(viewport: Viewport): void;
  setContainerSize(size: Size): void;
  setCursorWorld(point: Point | null): void;
  setIsInteracting(active: boolean): void;

  subscribeViewport(listener: TransientListener): () => void;
  subscribeCursor(listener: TransientListener): () => void;
  subscribeInteraction(listener: TransientListener): () => void;
}

export function createBoardTransientStore(
  initialViewport: Viewport = DEFAULT_VIEWPORT,
): BoardTransientStore {
  let viewportSnapshot: ViewportSnapshot = {
    viewport: { ...initialViewport },
    containerSize: { width: 0, height: 0 },
  };
  let cursorWorld: Point | null = null;
  let isInteracting = false;

  const viewportListeners = new Set<TransientListener>();
  const cursorListeners = new Set<TransientListener>();
  const interactionListeners = new Set<TransientListener>();

  const notify = (listeners: Set<TransientListener>) => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getViewportSnapshot: () => viewportSnapshot,
    getCursorWorld: () => cursorWorld,
    getIsInteracting: () => isInteracting,

    setViewport: (next: Viewport) => {
      const prev = viewportSnapshot.viewport;
      if (
        Math.abs(prev.zoom - next.zoom) <= 0.0005 &&
        Math.abs(prev.x - next.x) <= 0.25 &&
        Math.abs(prev.y - next.y) <= 0.25
      ) {
        return;
      }
      viewportSnapshot = {
        ...viewportSnapshot,
        viewport: { x: next.x, y: next.y, zoom: next.zoom },
      };
      notify(viewportListeners);
    },

    setContainerSize: (size: Size) => {
      const prev = viewportSnapshot.containerSize;
      if (Math.abs(prev.width - size.width) <= 0.5 && Math.abs(prev.height - size.height) <= 0.5) {
        return;
      }
      viewportSnapshot = {
        ...viewportSnapshot,
        containerSize: { width: size.width, height: size.height },
      };
      notify(viewportListeners);
    },

    setCursorWorld: (next: Point | null) => {
      if (cursorWorld === next) {
        return;
      }
      if (
        cursorWorld &&
        next &&
        Math.round(cursorWorld.x) === Math.round(next.x) &&
        Math.round(cursorWorld.y) === Math.round(next.y)
      ) {
        return;
      }
      cursorWorld = next ? { x: next.x, y: next.y } : null;
      notify(cursorListeners);
    },

    setIsInteracting: (active: boolean) => {
      if (isInteracting === active) {
        return;
      }
      isInteracting = active;
      notify(interactionListeners);
    },

    subscribeViewport: (listener) => {
      viewportListeners.add(listener);
      return () => {
        viewportListeners.delete(listener);
      };
    },

    subscribeCursor: (listener) => {
      cursorListeners.add(listener);
      return () => {
        cursorListeners.delete(listener);
      };
    },

    subscribeInteraction: (listener) => {
      interactionListeners.add(listener);
      return () => {
        interactionListeners.delete(listener);
      };
    },
  };
}
