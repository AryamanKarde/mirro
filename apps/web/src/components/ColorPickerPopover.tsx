import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { CheckIcon, ChevronDownIcon } from "./Icons.js";

export interface ColorPickerPopoverProps {
  label: string;
  colors: readonly string[];
  activeColor: string;
  disabled?: boolean;
  allowCustom?: boolean;
  variant?: "fill" | "stroke" | "text";
  placement?: "top" | "bottom";
  onSelect: (color: string) => void;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isTransparent(color: string): boolean {
  return color === "transparent" || color === "none";
}

function getSwatchAccessibleName(color: string): string {
  if (isTransparent(color)) {
    return "Transparent";
  }
  return color;
}

function isDarkColor(color: string): boolean {
  if (!HEX_COLOR_RE.test(color)) {
    return false;
  }
  const r = Number.parseInt(color.slice(1, 3), 16);
  const g = Number.parseInt(color.slice(3, 5), 16);
  const b = Number.parseInt(color.slice(5, 7), 16);
  return r * 0.299 + g * 0.587 + b * 0.114 < 145;
}

/**
 * Reusable accessible color picker trigger and swatch popover with optional
 * custom hex color input and native color picker fallback.
 */
export function ColorPickerPopover({
  label,
  colors,
  activeColor,
  disabled = false,
  allowCustom = true,
  variant = "fill",
  placement = "bottom",
  onSelect,
}: ColorPickerPopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(HEX_COLOR_RE.test(activeColor) ? activeColor : "#3b5bfd");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const swatchRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeColorRef = useRef(activeColor);
  const colorsRef = useRef(colors);

  useEffect(() => {
    activeColorRef.current = activeColor;
    colorsRef.current = colors;
  }, [activeColor, colors]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      const activeIdx = Math.max(0, colorsRef.current.indexOf(activeColorRef.current));
      const frame = window.requestAnimationFrame(() => {
        swatchRefs.current[activeIdx]?.focus();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [isOpen]);

  const handleGridKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const cols = 6;
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % colors.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + colors.length) % colors.length;
    else if (event.key === "ArrowDown") nextIndex = Math.min(colors.length - 1, index + cols);
    else if (event.key === "ArrowUp") nextIndex = Math.max(0, index - cols);
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = colors.length - 1;

    if (nextIndex >= 0) {
      event.preventDefault();
      swatchRefs.current[nextIndex]?.focus();
    }
  };

  const applyCustomHex = (value: string) => {
    const normalized = value.startsWith("#") ? value : `#${value}`;
    setHexDraft(normalized);
    if (HEX_COLOR_RE.test(normalized)) {
      onSelect(normalized.toLowerCase());
    }
  };

  const transparentActive = isTransparent(activeColor);

  return (
    <div ref={containerRef} className="color-picker-wrapper">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`color-picker-trigger ${isOpen ? "is-open" : ""}`}
        aria-label={`${label}: ${getSwatchAccessibleName(activeColor)}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={label}
        onClick={() => {
          setIsOpen((open) => {
            if (!open && HEX_COLOR_RE.test(activeColor)) {
              setHexDraft(activeColor);
            }
            return !open;
          });
        }}
      >
        {variant === "text" ? (
          <span className="color-trigger-text-glyph">
            <span className="color-trigger-a">A</span>
            <span
              className="color-trigger-underline"
              style={{ backgroundColor: transparentActive ? "#94a3b8" : activeColor }}
            />
          </span>
        ) : (
          <span
            className={`color-trigger-swatch ${variant === "stroke" ? "is-stroke" : ""} ${transparentActive ? "is-transparent" : ""}`}
            style={
              variant === "stroke"
                ? { borderColor: transparentActive ? "#94a3b8" : activeColor }
                : transparentActive
                  ? undefined
                  : { backgroundColor: activeColor }
            }
          />
        )}
        <ChevronDownIcon className="color-trigger-caret" />
      </button>

      {isOpen && (
        <div
          className={`color-picker-popover placement-${placement}`}
          role="dialog"
          aria-label={`${label} picker`}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="color-popover-header">{label}</div>
          <div className="color-popover-grid" role="listbox" aria-label={`${label} swatches`}>
            {colors.map((color, index) => {
              const selected = activeColor.toLowerCase() === color.toLowerCase();
              const clear = isTransparent(color);
              return (
                <button
                  key={color}
                  ref={(el) => {
                    swatchRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-label={`${label}: ${getSwatchAccessibleName(color)}`}
                  title={getSwatchAccessibleName(color)}
                  className={`color-popover-swatch ${selected ? "is-active" : ""} ${clear ? "is-transparent" : ""}`}
                  style={clear ? undefined : { backgroundColor: color }}
                  onKeyDown={(event) => handleGridKeyDown(event, index)}
                  onClick={() => {
                    onSelect(color);
                    setIsOpen(false);
                    triggerRef.current?.focus();
                  }}
                >
                  {selected && (
                    <CheckIcon
                      className={`color-swatch-check ${!clear && isDarkColor(color) ? "is-light" : ""}`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {allowCustom && (
            <div className="color-popover-custom">
              <label className="color-custom-swatch" title="Pick custom color">
                <input
                  type="color"
                  name={`custom-${label.toLowerCase().replace(/\s+/g, "-")}-color`}
                  aria-label={`Custom ${label.toLowerCase()} color`}
                  value={HEX_COLOR_RE.test(hexDraft) ? hexDraft : "#3b5bfd"}
                  onChange={(event) => applyCustomHex(event.target.value)}
                />
                <span
                  className="color-custom-preview"
                  style={{
                    backgroundColor: HEX_COLOR_RE.test(hexDraft) ? hexDraft : "#3b5bfd",
                  }}
                />
              </label>
              <input
                type="text"
                name={`custom-${label.toLowerCase().replace(/\s+/g, "-")}-hex`}
                className="color-custom-hex"
                aria-label={`Custom ${label.toLowerCase()} hex value`}
                value={hexDraft}
                maxLength={7}
                placeholder="#3b5bfd"
                spellCheck={false}
                onChange={(event) => applyCustomHex(event.target.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === "Enter" && HEX_COLOR_RE.test(hexDraft)) {
                    onSelect(hexDraft.toLowerCase());
                    setIsOpen(false);
                    triggerRef.current?.focus();
                  }
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
