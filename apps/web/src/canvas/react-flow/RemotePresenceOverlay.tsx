import {
  DEFAULT_VIEWPORT,
  getBoardObjectBounds,
  worldRectToScreen,
  worldToScreen,
  type BoardObject,
} from "@mirro/canvas-engine";
import type { CollaboratorState } from "@mirro/shared";
import { memo, useMemo, useSyncExternalStore } from "react";
import type { BoardTransientStore } from "../transient-store.js";

const NOOP_SUBSCRIBE = () => () => {};
const DEFAULT_VP_SNAPSHOT = { viewport: DEFAULT_VIEWPORT, containerSize: { width: 0, height: 0 } };
const GET_DEFAULT_VP = () => DEFAULT_VP_SNAPSHOT;

export interface RemotePresenceOverlayProps {
  readonly objects: readonly BoardObject[];
  readonly collaborators: readonly CollaboratorState[];
  readonly transientStore?: BoardTransientStore | undefined;
}

/**
 * Ephemeral overlay displaying remote collaborators' live cursors and colored
 * selection outlines without mutating board objects or node components.
 */
function RemotePresenceOverlayComponent({
  objects,
  collaborators,
  transientStore,
}: RemotePresenceOverlayProps) {
  const viewportSnapshot = useSyncExternalStore(
    transientStore ? transientStore.subscribeViewport : NOOP_SUBSCRIBE,
    transientStore ? transientStore.getViewportSnapshot : GET_DEFAULT_VP,
    GET_DEFAULT_VP,
  );
  const { viewport } = viewportSnapshot;

  const objectsById = useMemo(() => {
    const map = new Map<string, BoardObject>();
    for (const object of objects) {
      map.set(object.id, object);
    }
    return map;
  }, [objects]);

  if (collaborators.length === 0) {
    return null;
  }

  return (
    <div className="remote-presence-overlay" aria-hidden="true">
      {collaborators.map((collab) =>
        collab.selectedIds.map((id) => {
          const object = objectsById.get(id);
          if (!object) {
            return null;
          }
          const rect = worldRectToScreen(getBoardObjectBounds(object), viewport);
          return (
            <div
              key={`${collab.clientId}:sel:${id}`}
              className="remote-selection-ring"
              style={{
                left: `${rect.x - 2}px`,
                top: `${rect.y - 2}px`,
                width: `${rect.width + 4}px`,
                height: `${rect.height + 4}px`,
                borderColor: collab.user.color,
              }}
            >
              <span
                className="remote-selection-tag"
                style={{ backgroundColor: collab.user.color }}
              >
                {collab.user.displayName}
              </span>
            </div>
          );
        }),
      )}

      {collaborators.map((collab) => {
        if (!collab.cursor) {
          return null;
        }
        const screen = worldToScreen(collab.cursor, viewport);
        return (
          <div
            key={`${collab.clientId}:cursor`}
            className="remote-cursor"
            style={{
              transform: `translate3d(${screen.x}px, ${screen.y}px, 0)`,
            }}
          >
            <svg width="18" height="20" viewBox="0 0 18 20" fill="none">
              <path
                d="M2 1.5L15.5 10.2L9.4 11.4L6.8 17.5L2 1.5Z"
                fill={collab.user.color}
                stroke="#ffffff"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span
              className="remote-cursor-label"
              style={{ backgroundColor: collab.user.color }}
            >
              {collab.user.displayName}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export const RemotePresenceOverlay = memo(RemotePresenceOverlayComponent);
