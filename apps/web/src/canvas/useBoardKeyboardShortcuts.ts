import { useEffect, useRef, useState } from "react";
import type { ShortcutAction } from "./interactions.js";
import { isEditableElement, resolveShortcutAction, shouldIgnoreRepeat } from "./interactions.js";

export interface UseBoardKeyboardShortcutsOptions {
  isEditing: boolean;
  onAction: (action: ShortcutAction) => void;
  onBlurReset?: () => void;
}

/**
 * Single centralized window keyboard listener for the entire whiteboard.
 * Unifies all tool, viewport, selection, clipboard, nudge, and Space-to-pan
 * handling so multiple components never attach competing listeners.
 */
export function useBoardKeyboardShortcuts({
  isEditing,
  onAction,
  onBlurReset,
}: UseBoardKeyboardShortcutsOptions): { isSpacePressed: boolean } {
  const [isSpacePressed, setIsSpacePressed] = useState(false);

  const isEditingRef = useRef(isEditing);
  const onActionRef = useRef(onAction);
  const onBlurResetRef = useRef(onBlurReset);

  useEffect(() => {
    isEditingRef.current = isEditing;
  }, [isEditing]);

  useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  useEffect(() => {
    onBlurResetRef.current = onBlurReset;
  }, [onBlurReset]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      const targetIsEditable = isEditableElement(event.target);
      const editing = isEditingRef.current;

      if (event.code === "Space" && !targetIsEditable && !editing) {
        event.preventDefault();
        setIsSpacePressed(true);
        return;
      }

      const action = resolveShortcutAction({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        targetIsEditable,
        isEditing: editing,
      });

      if (!action) {
        return;
      }

      if (event.repeat && shouldIgnoreRepeat(action)) {
        event.preventDefault();
        return;
      }

      event.preventDefault();
      onActionRef.current(action);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        setIsSpacePressed(false);
      }
    };

    const handleBlur = () => {
      setIsSpacePressed(false);
      onBlurResetRef.current?.();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  return { isSpacePressed };
}
