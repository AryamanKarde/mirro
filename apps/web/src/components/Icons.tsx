interface IconProps {
  className?: string;
}

const baseProps = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export function CursorIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5 3l14 7-6 2-2 6-6-15z" />
    </svg>
  );
}

export function HandIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M18 11V6a2 2 0 0 0-4 0v4" />
      <path d="M14 10V4a2 2 0 0 0-4 0v6" />
      <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </svg>
  );
}

export function StickyNoteIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5 4h14a1 1 0 0 1 1 1v9l-6 6H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
      <path d="M14 20v-5a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

export function RectangleIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="6" width="16" height="12" rx="1.5" />
    </svg>
  );
}

export function EllipseIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <ellipse cx="12" cy="12" rx="8" ry="6" />
    </svg>
  );
}

export function TextIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5 6V5h14v1" />
      <path d="M12 5v14" />
      <path d="M9 19h6" />
    </svg>
  );
}

export function ConnectorIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M5 19L19 5" />
      <path d="M13 5h6v6" />
    </svg>
  );
}

export function FrameIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M7 3v18M17 3v18M3 7h18M3 17h18" />
    </svg>
  );
}

export function TrashIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
    </svg>
  );
}

export function ZoomInIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.35-4.35" />
      <path d="M11 8v6M8 11h6" />
    </svg>
  );
}

export function ZoomOutIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.35-4.35" />
      <path d="M8 11h6" />
    </svg>
  );
}

export function FitContentIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 9V5a1 1 0 0 1 1-1h4" />
      <path d="M20 9V5a1 1 0 0 0-1-1h-4" />
      <path d="M4 15v4a1 1 0 0 0 1 1h4" />
      <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1" />
    </svg>
  );
}

export function ResetViewIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

export function GridDotsIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} fill="currentColor" stroke="none">
      <circle cx="6" cy="6" r="1.6" />
      <circle cx="12" cy="6" r="1.6" />
      <circle cx="18" cy="6" r="1.6" />
      <circle cx="6" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18" cy="12" r="1.6" />
      <circle cx="6" cy="18" r="1.6" />
      <circle cx="12" cy="18" r="1.6" />
      <circle cx="18" cy="18" r="1.6" />
    </svg>
  );
}

export function GridLinesIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 10h16M4 14h16M10 4v16M14 4v16" />
    </svg>
  );
}

export function GridOffIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="4" width="16" height="16" rx="2" opacity="0.4" />
      <path d="M4 4l16 16" />
    </svg>
  );
}

export function CopyIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function DuplicateIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M4 16V6a2 2 0 0 1 2-2h10" />
      <path d="M14 11v6M11 14h6" />
    </svg>
  );
}

export function BringForwardIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="9" y="4" width="11" height="11" rx="1.5" />
      <path d="M15 15v3.5a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 18.5v-8A1.5 1.5 0 0 1 5.5 9H9" />
      <path d="M14.5 7v5M12 9.5l2.5-2.5L17 9.5" />
    </svg>
  );
}

export function SendBackwardIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="9" width="11" height="11" rx="1.5" />
      <path d="M9 9V5.5A1.5 1.5 0 0 1 10.5 4h8A1.5 1.5 0 0 1 20 5.5v8a1.5 1.5 0 0 1-1.5 1.5H15" />
      <path d="M9.5 17v-5M7 14.5L9.5 17l2.5-2.5" />
    </svg>
  );
}

export function LockIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

export function UnlockIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
    </svg>
  );
}

export function BringToFrontIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="8" y="8" width="11" height="11" rx="1.5" fill="currentColor" opacity="0.16" />
      <rect x="8" y="8" width="11" height="11" rx="1.5" />
      <path d="M5 14H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1" />
    </svg>
  );
}

export function SendToBackIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="4" width="11" height="11" rx="1.5" />
      <path d="M10 19h9a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-1" />
      <rect x="4" y="4" width="11" height="11" rx="1.5" fill="currentColor" opacity="0.16" />
    </svg>
  );
}

export function BoldIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} strokeWidth={2.2}>
      <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z" />
      <path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z" />
    </svg>
  );
}

export function ItalicIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M10 5h8M6 19h8M14 5l-4 14" />
    </svg>
  );
}

export function UnderlineIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M7 5v6a5 5 0 0 0 10 0V5" />
      <path d="M5 19h14" />
    </svg>
  );
}

export function StrikethroughIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M16 7.5A3.5 3.5 0 0 0 12.5 5H11a3 3 0 0 0-2.6 4.5" />
      <path d="M8 16.5A3.5 3.5 0 0 0 11.5 19H13a3 3 0 0 0 2.6-4.5" />
      <path d="M4 12h16" />
    </svg>
  );
}

export function AlignTextLeftIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 6h16M4 12h10M4 18h14" />
    </svg>
  );
}

export function AlignTextCenterIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 6h16M7 12h10M5 18h14" />
    </svg>
  );
}

export function AlignTextRightIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 6h16M10 12h10M6 18h14" />
    </svg>
  );
}

export function AlignLeftIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 4v16" />
      <rect x="8" y="6" width="12" height="4" rx="1" />
      <rect x="8" y="14" width="8" height="4" rx="1" />
    </svg>
  );
}

export function AlignCenterHIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12 3v18" />
      <rect x="5" y="6" width="14" height="4" rx="1" />
      <rect x="8" y="14" width="8" height="4" rx="1" />
    </svg>
  );
}

export function AlignRightIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M20 4v16" />
      <rect x="4" y="6" width="12" height="4" rx="1" />
      <rect x="8" y="14" width="8" height="4" rx="1" />
    </svg>
  );
}

export function AlignTopIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 4h16" />
      <rect x="6" y="8" width="4" height="12" rx="1" />
      <rect x="14" y="8" width="4" height="8" rx="1" />
    </svg>
  );
}

export function AlignMiddleVIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 12h18" />
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="8" width="4" height="8" rx="1" />
    </svg>
  );
}

export function AlignBottomIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 20h16" />
      <rect x="6" y="4" width="4" height="12" rx="1" />
      <rect x="14" y="8" width="4" height="8" rx="1" />
    </svg>
  );
}

export function DistributeHIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 4v16M20 4v16" />
      <rect x="9" y="7" width="6" height="10" rx="1" />
    </svg>
  );
}

export function DistributeVIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M4 4h16M4 20h16" />
      <rect x="7" y="9" width="10" height="6" rx="1" />
    </svg>
  );
}

export function RoundedRectIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="4" y="6" width="16" height="12" rx="4" />
    </svg>
  );
}

export function DiamondIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <polygon points="12,3 21,12 12,21 3,12" />
    </svg>
  );
}

export function ChevronDownIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={14} height={14}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function ChevronRightIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={14} height={14}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function CheckIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={14} height={14} strokeWidth={2.2}>
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

export function MoreHorizontalIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} fill="currentColor" stroke="none">
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

export function MagnetIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M6 5v7a6 6 0 0 0 12 0V5" />
      <path d="M6 5h4v5a2 2 0 0 0 4 0V5h4" />
      <path d="M6 8h4M14 8h4" />
    </svg>
  );
}

export function MapIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2V6z" />
      <path d="M9 4v14M15 6v14" />
    </svg>
  );
}

export function KeyboardIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </svg>
  );
}

export function EditIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function CloseIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={16} height={16}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function MinusIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={14} height={14}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function PlusIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={14} height={14}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function LayoutSampleIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <rect x="6" y="8" width="5" height="4" rx="0.8" />
      <rect x="13" y="8" width="5" height="4" rx="0.8" />
      <path d="M6 16h12" />
    </svg>
  );
}

export function LineSolidIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={16} height={16}>
      <path d="M3 12h18" strokeWidth={2.2} />
    </svg>
  );
}

export function LineDashedIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className} width={16} height={16}>
      <path d="M3 12h4M10 12h4M17 12h4" strokeWidth={2.2} />
    </svg>
  );
}

export function ArrowStylePreviewIcon({
  style,
  direction = "end",
}: {
  style: "none" | "arrow" | "open_arrow";
  direction?: "start" | "end";
}) {
  return (
    <svg
      width={20}
      height={14}
      viewBox="0 0 20 14"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={direction === "start" ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d="M2 7h15" />
      {style === "arrow" && <polygon points="18,7 12.5,3.5 12.5,10.5" fill="currentColor" stroke="none" />}
      {style === "open_arrow" && <path d="M12.5 3.5L17.5 7l-5 3.5" />}
    </svg>
  );
}

export function UndoIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h11a5 5 0 0 1 0 10h-2" />
    </svg>
  );
}

export function RedoIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9a5 5 0 0 0 0 10h2" />
    </svg>
  );
}

export function DownloadIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12 3v12" />
      <path d="M7 10l5 5 5-5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

export function UploadIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12 15V3" />
      <path d="M7 8l5-5 5 5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

export function SparklesIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
      <path d="M19 3v4M17 5h4" />
      <path d="M5 17v3M3.5 18.5h3" />
    </svg>
  );
}

export function CommentIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6.5A8 8 0 1 1 21 12z" />
    </svg>
  );
}

export function HistoryIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function BellIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

export function RotateCwIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

export function RotateCcwIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 12a9 9 0 1 0 2.64-6.36L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}
