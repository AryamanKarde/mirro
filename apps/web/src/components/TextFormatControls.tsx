import { FONT_SIZE_PRESETS, MAX_FONT_SIZE, MIN_FONT_SIZE } from "@mirro/canvas-engine";
import type { FontStyle, FontWeight, TextAlign } from "@mirro/canvas-engine";
import { useEffect, useRef, useState } from "react";
import {
  AlignTextCenterIcon,
  AlignTextLeftIcon,
  AlignTextRightIcon,
  BoldIcon,
  ChevronDownIcon,
  ItalicIcon,
  MinusIcon,
  PlusIcon,
  StrikethroughIcon,
  UnderlineIcon,
} from "./Icons.js";

export interface TextFormatPatch {
  fontSize?: number;
  fontWeight?: FontWeight;
  fontStyle?: FontStyle;
  underline?: boolean;
  strikethrough?: boolean;
  align?: TextAlign;
}

export interface TextFormatControlsProps {
  fontSize: number;
  fontWeight: FontWeight;
  fontStyle: FontStyle;
  underline: boolean;
  strikethrough: boolean;
  align: TextAlign;
  disabled?: boolean;
  placement?: "top" | "bottom";
  onChange: (patch: TextFormatPatch) => void;
}

const ALIGN_OPTIONS: readonly { value: TextAlign; label: string }[] = [
  { value: "left", label: "Align left" },
  { value: "center", label: "Align center" },
  { value: "right", label: "Align right" },
];

/**
 * Reusable font-size stepper/preset menu and inline text formatting controls
 * (Bold, Italic, Underline, Strikethrough, Alignment) shared across text,
 * sticky note, and shape objects.
 */
export function TextFormatControls({
  fontSize,
  fontWeight,
  fontStyle,
  underline,
  strikethrough,
  align,
  disabled = false,
  placement = "bottom",
  onChange,
}: TextFormatControlsProps) {
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  const sizeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!sizeMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (sizeMenuRef.current && !sizeMenuRef.current.contains(event.target as Node)) {
        setSizeMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setSizeMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [sizeMenuOpen]);

  return (
    <div className="text-format-controls">
      <div className="font-size-stepper" role="group" aria-label="Font size">
        <button
          type="button"
          className="ctx-icon-btn is-compact"
          disabled={disabled || fontSize <= MIN_FONT_SIZE}
          aria-label="Decrease font size"
          title="Decrease font size"
          onClick={() => onChange({ fontSize: Math.max(MIN_FONT_SIZE, fontSize - 2) })}
        >
          <MinusIcon />
        </button>

        <div ref={sizeMenuRef} className="font-size-menu-wrap">
          <button
            type="button"
            disabled={disabled}
            className={`font-size-trigger ${sizeMenuOpen ? "is-open" : ""}`}
            aria-label={`Font size ${fontSize}`}
            aria-haspopup="listbox"
            aria-expanded={sizeMenuOpen}
            title="Font size presets"
            onClick={() => setSizeMenuOpen((open) => !open)}
          >
            <span>{fontSize}</span>
            <ChevronDownIcon className="font-size-caret" />
          </button>

          {sizeMenuOpen && (
            <div
              className={`dropdown-popover font-size-popover placement-${placement}`}
              role="listbox"
              aria-label="Font size presets"
              onPointerDown={(event) => event.stopPropagation()}
            >
              {FONT_SIZE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  role="option"
                  aria-selected={fontSize === preset}
                  className={`dropdown-item ${fontSize === preset ? "is-active" : ""}`}
                  onClick={() => {
                    onChange({ fontSize: preset });
                    setSizeMenuOpen(false);
                  }}
                >
                  <span>{preset}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className="ctx-icon-btn is-compact"
          disabled={disabled || fontSize >= MAX_FONT_SIZE}
          aria-label="Increase font size"
          title="Increase font size"
          onClick={() => onChange({ fontSize: Math.min(MAX_FONT_SIZE, fontSize + 2) })}
        >
          <PlusIcon />
        </button>
      </div>

      <span className="toolbar-divider" aria-hidden="true" />

      <div className="style-group is-tight" role="group" aria-label="Text style">
        <button
          type="button"
          disabled={disabled}
          className={`ctx-icon-btn ${fontWeight === "bold" ? "is-active" : ""}`}
          aria-label="Bold"
          aria-pressed={fontWeight === "bold"}
          title="Bold"
          onClick={() => onChange({ fontWeight: fontWeight === "bold" ? "normal" : "bold" })}
        >
          <BoldIcon />
        </button>
        <button
          type="button"
          disabled={disabled}
          className={`ctx-icon-btn ${fontStyle === "italic" ? "is-active" : ""}`}
          aria-label="Italic"
          aria-pressed={fontStyle === "italic"}
          title="Italic"
          onClick={() => onChange({ fontStyle: fontStyle === "italic" ? "normal" : "italic" })}
        >
          <ItalicIcon />
        </button>
        <button
          type="button"
          disabled={disabled}
          className={`ctx-icon-btn ${underline ? "is-active" : ""}`}
          aria-label="Underline"
          aria-pressed={underline}
          title="Underline"
          onClick={() => onChange({ underline: !underline })}
        >
          <UnderlineIcon />
        </button>
        <button
          type="button"
          disabled={disabled}
          className={`ctx-icon-btn ${strikethrough ? "is-active" : ""}`}
          aria-label="Strikethrough"
          aria-pressed={strikethrough}
          title="Strikethrough"
          onClick={() => onChange({ strikethrough: !strikethrough })}
        >
          <StrikethroughIcon />
        </button>
      </div>

      <span className="toolbar-divider" aria-hidden="true" />

      <div className="style-group is-tight" role="group" aria-label="Text alignment">
        {ALIGN_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            className={`ctx-icon-btn ${align === option.value ? "is-active" : ""}`}
            aria-label={option.label}
            aria-pressed={align === option.value}
            title={option.label}
            onClick={() => onChange({ align: option.value })}
          >
            {option.value === "left" ? (
              <AlignTextLeftIcon />
            ) : option.value === "center" ? (
              <AlignTextCenterIcon />
            ) : (
              <AlignTextRightIcon />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
