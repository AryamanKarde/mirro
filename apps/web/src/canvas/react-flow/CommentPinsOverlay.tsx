import { getBoardObjectBounds, worldToScreen } from "@mirro/canvas-engine";
import type { BoardObject } from "@mirro/canvas-engine";
import type { CommentSummary } from "@mirro/shared";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { BoardTransientStore } from "../transient-store.js";

export interface CommentPinsOverlayProps {
  comments: readonly CommentSummary[];
  objects: readonly BoardObject[];
  transientStore: BoardTransientStore;
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
}

/**
 * Renders interactive world-space comment pins positioned either at explicit
 * canvas coordinates or anchored to the corner of a board object.
 */
export function CommentPinsOverlay({
  comments,
  objects,
  transientStore,
  activeThreadId,
  onSelectThread,
}: CommentPinsOverlayProps) {
  const subscribeViewport = useCallback(
    (listener: () => void) => transientStore.subscribeViewport(listener),
    [transientStore],
  );
  const getViewportSnapshot = useCallback(
    () => transientStore.getViewportSnapshot(),
    [transientStore],
  );
  const { viewport } = useSyncExternalStore(
    subscribeViewport,
    getViewportSnapshot,
    getViewportSnapshot,
  );

  const objectsById = useMemo(() => {
    const map = new Map<string, BoardObject>();
    for (const obj of objects) {
      map.set(obj.id, obj);
    }
    return map;
  }, [objects]);

  const pinned = useMemo(() => {
    const items: Array<{ comment: CommentSummary; screenX: number; screenY: number }> = [];
    for (const comment of comments) {
      let worldPoint: { x: number; y: number } | null = null;
      if (comment.objectId) {
        const target = objectsById.get(comment.objectId);
        if (target) {
          const bounds = getBoardObjectBounds(target);
          worldPoint = { x: bounds.x + bounds.width, y: bounds.y };
        }
      }
      if (!worldPoint && comment.position) {
        worldPoint = comment.position;
      }
      if (!worldPoint) {
        continue;
      }
      const screen = worldToScreen(worldPoint, viewport);
      items.push({ comment, screenX: screen.x, screenY: screen.y });
    }
    return items;
  }, [comments, objectsById, viewport]);

  if (pinned.length === 0) {
    return null;
  }

  return (
    <div className="comment-pins-layer" aria-label="Canvas comment pins">
      {pinned.map(({ comment, screenX, screenY }) => {
        const initial = (comment.author?.displayName ?? "?").charAt(0).toUpperCase();
        const isActive = comment.id === activeThreadId;
        return (
          <button
            key={comment.id}
            type="button"
            className={`comment-pin ${isActive ? "is-active" : ""} ${comment.resolvedAt ? "is-resolved" : ""}`}
            style={{ transform: `translate(${screenX}px, ${screenY}px) translate(-50%, -100%)` }}
            title={`${comment.author?.displayName ?? "User"}: ${comment.content}`}
            aria-label={`Open comment thread by ${comment.author?.displayName ?? "User"}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onSelectThread(comment.id);
            }}
          >
            <span className="comment-pin-initial">{initial}</span>
            {comment.replies.length > 0 && (
              <span className="comment-pin-count">{comment.replies.length}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
