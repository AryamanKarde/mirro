import { useEffect, useRef } from "react";
import { SHORTCUT_CATEGORIES } from "../canvas/shortcut-catalog.js";
import { CloseIcon } from "./Icons.js";

export interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Categorized keyboard shortcut reference dialog opened via `?` or the top toolbar.
 */
export function KeyboardShortcutsModal({ isOpen, onClose }: KeyboardShortcutsModalProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const id = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
      >
        <div className="shortcuts-modal-header">
          <div>
            <h2 id="shortcuts-modal-title" className="shortcuts-modal-title">
              Keyboard shortcuts
            </h2>
            <p className="shortcuts-modal-subtitle">
              Navigate, edit, arrange, and snap without leaving the keyboard.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="minimap-close-btn"
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="shortcuts-grid">
          {SHORTCUT_CATEGORIES.map((category) => (
            <section key={category.title} className="shortcuts-section">
              <h3 className="shortcuts-section-title">{category.title}</h3>
              <ul className="shortcuts-list">
                {category.items.map((item) => (
                  <li key={item.label} className="shortcuts-row">
                    <span className="shortcuts-label">{item.label}</span>
                    <span className="shortcuts-keys">
                      {item.keys.map((key) => (
                        <kbd key={key} className="shortcut-keycap">
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
