import type {
  BoardObject,
  BoardTemplateId,
  BoardTemplateSummary,
  ConnectorObject,
  ConnectorRouteType,
  FrameObject,
  ShapeKind,
  ShapeObject,
  StickyNoteObject,
  TextAlign,
  TextObject,
} from "@mirro/shared";
import { computeConnectorBounds } from "./object-factory.js";

export interface TemplateBuildContext {
  readonly now?: () => string;
  readonly updatedBy?: string;
  readonly idPrefix?: string;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

interface TemplateBuilder {
  readonly meta: Omit<BoardTemplateSummary, "objectCount">;
  build(ctx: Required<Pick<TemplateBuildContext, "idPrefix" | "updatedBy" | "offsetX" | "offsetY">> & { timestamp: string }): BoardObject[];
}

function makeId(prefix: string, localId: string): string {
  return prefix ? `${prefix}-${localId}` : localId;
}

function createHelpers(ctx: {
  idPrefix: string;
  updatedBy: string;
  offsetX: number;
  offsetY: number;
  timestamp: string;
}) {
  const id = (localId: string) => makeId(ctx.idPrefix, localId);
  const ox = ctx.offsetX;
  const oy = ctx.offsetY;
  const common = { updatedAt: ctx.timestamp, updatedBy: ctx.updatedBy };

  const frame = (
    localId: string,
    title: string,
    x: number,
    y: number,
    width: number,
    height: number,
    zIndex = -1000,
    backgroundColor = "rgba(248, 250, 252, 0.9)",
    borderColor = "#cbd5e1",
  ): FrameObject => ({
    id: id(localId),
    type: "frame",
    title,
    x: x + ox,
    y: y + oy,
    width,
    height,
    zIndex,
    backgroundColor,
    borderColor,
    ...common,
  });

  const text = (
    localId: string,
    value: string,
    x: number,
    y: number,
    width: number,
    height: number,
    opts?: {
      fontSize?: number;
      color?: string;
      align?: TextAlign;
      fontWeight?: "normal" | "bold";
      zIndex?: number;
      parentId?: string;
    },
  ): TextObject => ({
    id: id(localId),
    type: "text",
    text: value,
    x: x + ox,
    y: y + oy,
    width,
    height,
    zIndex: opts?.zIndex ?? 100,
    fontSize: opts?.fontSize ?? 16,
    color: opts?.color ?? "#0f172a",
    align: opts?.align ?? "left",
    fontWeight: opts?.fontWeight ?? "bold",
    ...(opts?.parentId ? { parentId: id(opts.parentId) } : {}),
    ...common,
  });

  const note = (
    localId: string,
    value: string,
    x: number,
    y: number,
    width: number,
    height: number,
    backgroundColor: string,
    opts?: {
      textColor?: string;
      rotation?: number;
      zIndex?: number;
      parentId?: string;
      fontSize?: number;
    },
  ): StickyNoteObject => ({
    id: id(localId),
    type: "sticky_note",
    text: value,
    x: x + ox,
    y: y + oy,
    width,
    height,
    zIndex: opts?.zIndex ?? 10,
    backgroundColor,
    textColor: opts?.textColor ?? "#1e293b",
    ...(opts?.rotation !== undefined ? { rotation: opts.rotation } : {}),
    ...(opts?.fontSize !== undefined ? { fontSize: opts.fontSize } : {}),
    ...(opts?.parentId ? { parentId: id(opts.parentId) } : {}),
    ...common,
  });

  const shape = (
    localId: string,
    shapeKind: ShapeKind,
    label: string,
    x: number,
    y: number,
    width: number,
    height: number,
    fillColor: string,
    strokeColor: string,
    opts?: {
      textColor?: string;
      strokeWidth?: number;
      fontSize?: number;
      fontWeight?: "normal" | "bold";
      zIndex?: number;
      parentId?: string;
    },
  ): ShapeObject => ({
    id: id(localId),
    type: "shape",
    shapeKind,
    x: x + ox,
    y: y + oy,
    width,
    height,
    zIndex: opts?.zIndex ?? 20,
    fillColor,
    strokeColor,
    strokeWidth: opts?.strokeWidth ?? 2,
    text: label,
    textColor: opts?.textColor ?? "#0f172a",
    ...(opts?.fontSize !== undefined ? { fontSize: opts.fontSize } : {}),
    ...(opts?.fontWeight !== undefined ? { fontWeight: opts.fontWeight } : {}),
    ...(opts?.parentId ? { parentId: id(opts.parentId) } : {}),
    ...common,
  });

  const connector = (
    localId: string,
    start: { x: number; y: number },
    end: { x: number; y: number },
    opts?: {
      sourceId?: string;
      targetId?: string;
      routeType?: ConnectorRouteType;
      strokeColor?: string;
      strokeWidth?: number;
      lineStyle?: "solid" | "dashed";
      startArrow?: "none" | "arrow" | "open_arrow";
      endArrow?: "none" | "arrow" | "open_arrow";
      zIndex?: number;
      parentId?: string;
    },
  ): ConnectorObject => {
    const absStart = { x: start.x + ox, y: start.y + oy };
    const absEnd = { x: end.x + ox, y: end.y + oy };
    const bounds = computeConnectorBounds(absStart, absEnd);
    return {
      id: id(localId),
      type: "connector",
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      zIndex: opts?.zIndex ?? 5,
      start: absStart,
      end: absEnd,
      strokeColor: opts?.strokeColor ?? "#475569",
      strokeWidth: opts?.strokeWidth ?? 2,
      lineStyle: opts?.lineStyle ?? "solid",
      startArrow: opts?.startArrow ?? "none",
      endArrow: opts?.endArrow ?? "arrow",
      routeType: opts?.routeType ?? "straight",
      ...(opts?.sourceId ? { sourceId: id(opts.sourceId) } : {}),
      ...(opts?.targetId ? { targetId: id(opts.targetId) } : {}),
      ...(opts?.parentId ? { parentId: id(opts.parentId) } : {}),
      ...common,
    };
  };

  return { frame, text, note, shape, connector };
}

const RETROSPECTIVE_BUILDER: TemplateBuilder = {
  meta: {
    id: "retrospective",
    name: "Retrospective",
    description: "Reflect on the sprint across Went Well, To Improve, Action Items, and Kudos.",
    category: "Agile",
    defaultTitle: "Sprint Retrospective",
    accentColor: "#16a34a",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    const cols = [
      { key: "well", title: "What Went Well", bg: "#f0fdf4", border: "#86efac", noteBg: "#bbf7d0", notes: ["Smooth release pipeline", "Great cross-team pairing"] },
      { key: "improve", title: "To Improve", bg: "#fef2f2", border: "#fca5a5", noteBg: "#fecdd3", notes: ["Flaky staging smoke tests", "Scope shifted mid-sprint"] },
      { key: "actions", title: "Action Items", bg: "#eff6ff", border: "#93c5fd", noteBg: "#bfdbfe", notes: ["Owner: QA — stabilize CI", "Freeze sprint scope Mon 10am"] },
      { key: "kudos", title: "Kudos & Shoutouts", bg: "#fefce8", border: "#fde047", noteBg: "#fef08a", notes: ["Thanks Maya for quick reviews!", "Awesome customer demo by Liam"] },
    ];
    const objects: BoardObject[] = [
      h.frame("retro-root", "Sprint Retrospective", -580, -290, 1160, 560, -1000, "rgba(255,255,255,0.88)", "#cbd5e1"),
      h.text("retro-title", "Sprint Retrospective — Share wins, friction, and next actions", -548, -252, 820, 36, { fontSize: 22, parentId: "retro-root" }),
    ];
    cols.forEach((col, i) => {
      const fx = -548 + i * 278;
      objects.push(h.frame(`retro-col-${col.key}`, col.title, fx, -196, 258, 434, -900, col.bg, col.border));
      col.notes.forEach((body, nIdx) => {
        objects.push(
          h.note(`retro-note-${col.key}-${nIdx}`, body, fx + 20, -144 + nIdx * 150, 218, 128, col.noteBg, {
            parentId: `retro-col-${col.key}`,
            rotation: nIdx % 2 === 0 ? -0.8 : 0.8,
            zIndex: 10 + i * 5 + nIdx,
          }),
        );
      });
    });
    return objects;
  },
};

const BRAINSTORMING_BUILDER: TemplateBuilder = {
  meta: {
    id: "brainstorming",
    name: "Brainstorming",
    description: "Explore ideas around a central challenge, cluster themes, and vote on top picks.",
    category: "Ideation",
    defaultTitle: "Brainstorming Session",
    accentColor: "#eab308",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    return [
      h.frame("brain-root", "Brainstorming Workspace", -600, -320, 1200, 620, -1000, "rgba(255,255,255,0.88)", "#cbd5e1"),
      h.shape("brain-prompt", "rounded_rectangle", "How might we reduce\nonboarding time by 50%?", -180, -268, 360, 88, "#eef2ff", "#6366f1", {
        textColor: "#312e81",
        fontSize: 16,
        fontWeight: "bold",
        parentId: "brain-root",
      }),
      h.frame("brain-cluster-a", "Quick Wins", -568, -144, 340, 210, -900, "#fefce8", "#fde047"),
      h.note("brain-a-1", "Interactive 30s checklist", -546, -98, 140, 118, "#fef08a", { parentId: "brain-cluster-a", rotation: -1.2 }),
      h.note("brain-a-2", "Pre-filled sample templates", -388, -98, 140, 118, "#fef08a", { parentId: "brain-cluster-a", rotation: 1.0 }),
      h.frame("brain-cluster-b", "Big Bets", -170, -144, 340, 210, -900, "#eff6ff", "#93c5fd"),
      h.note("brain-b-1", "AI setup assistant from brief", -148, -98, 140, 118, "#bfdbfe", { parentId: "brain-cluster-b", rotation: 0.7 }),
      h.note("brain-b-2", "One-click workspace import", 10, -98, 140, 118, "#bfdbfe", { parentId: "brain-cluster-b", rotation: -0.9 }),
      h.frame("brain-cluster-c", "Wild Ideas", 228, -144, 340, 210, -900, "#fdf2f8", "#f9a8d4"),
      h.note("brain-c-1", "Zero-account live sandbox", 250, -98, 140, 118, "#fbcfe8", { parentId: "brain-cluster-c", rotation: -1.4 }),
      h.note("brain-c-2", "Voice-to-board kickoff", 408, -98, 140, 118, "#fbcfe8", { parentId: "brain-cluster-c", rotation: 1.2 }),
      h.frame("brain-votes", "Top Picks (Dot Voting & Next Steps)", -568, 96, 1136, 174, -900, "#f0fdf4", "#86efac"),
      h.note("brain-pick-1", "#1 Pre-filled templates\n(6 votes)", -536, 142, 230, 106, "#bbf7d0", { parentId: "brain-votes" }),
      h.note("brain-pick-2", "#2 Interactive checklist\n(4 votes)", -274, 142, 230, 106, "#bbf7d0", { parentId: "brain-votes" }),
      h.note("brain-pick-3", "#3 Zero-account sandbox\n(3 votes)", -12, 142, 230, 106, "#bbf7d0", { parentId: "brain-votes" }),
      h.connector("brain-conn-a", { x: -180, y: -224 }, { x: -398, y: -144 }, { sourceId: "brain-prompt", targetId: "brain-cluster-a", routeType: "curved", strokeColor: "#6366f1" }),
      h.connector("brain-conn-b", { x: 0, y: -180 }, { x: 0, y: -144 }, { sourceId: "brain-prompt", targetId: "brain-cluster-b", routeType: "straight", strokeColor: "#6366f1" }),
      h.connector("brain-conn-c", { x: 180, y: -224 }, { x: 398, y: -144 }, { sourceId: "brain-prompt", targetId: "brain-cluster-c", routeType: "curved", strokeColor: "#6366f1" }),
    ];
  },
};

const MIND_MAP_BUILDER: TemplateBuilder = {
  meta: {
    id: "mind_map",
    name: "Mind map",
    description: "Map a central topic into branching sub-ideas with clean curved connectors.",
    category: "Ideation",
    defaultTitle: "Product Mind Map",
    accentColor: "#6366f1",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    return [
      h.frame("mm-root", "Mind Map", -580, -320, 1160, 640, -1000, "rgba(255,255,255,0.86)", "#e2e8f0"),
      h.shape("mm-center", "rounded_rectangle", "Q1 Product\nStrategy", -105, -48, 210, 96, "#4f46e5", "#312e81", {
        textColor: "#ffffff",
        fontSize: 18,
        fontWeight: "bold",
        zIndex: 30,
        parentId: "mm-root",
      }),
      // Left top branch
      h.shape("mm-b1", "rounded_rectangle", "Acquisition", -330, -195, 165, 62, "#eef2ff", "#6366f1", { textColor: "#312e81", fontSize: 14, parentId: "mm-root" }),
      h.shape("mm-b1-a", "ellipse", "Templates SEO", -545, -268, 155, 50, "#e0e7ff", "#818cf8", { textColor: "#1e1b4b", fontSize: 13, parentId: "mm-root" }),
      h.shape("mm-b1-b", "ellipse", "Referrals", -545, -180, 155, 50, "#e0e7ff", "#818cf8", { textColor: "#1e1b4b", fontSize: 13, parentId: "mm-root" }),
      // Left bottom branch
      h.shape("mm-b2", "rounded_rectangle", "Reliability", -330, 130, 165, 62, "#ecfeff", "#0891b2", { textColor: "#164e63", fontSize: 14, parentId: "mm-root" }),
      h.shape("mm-b2-a", "ellipse", "99.9% Uptime", -545, 96, 155, 50, "#cffafe", "#22d3ee", { textColor: "#164e63", fontSize: 13, parentId: "mm-root" }),
      h.shape("mm-b2-b", "ellipse", "Offline Sync", -545, 192, 155, 50, "#cffafe", "#22d3ee", { textColor: "#164e63", fontSize: 13, parentId: "mm-root" }),
      // Right top branch
      h.shape("mm-b3", "rounded_rectangle", "Activation", 165, -195, 165, 62, "#f0fdf4", "#16a34a", { textColor: "#14532d", fontSize: 14, parentId: "mm-root" }),
      h.shape("mm-b3-a", "ellipse", "Guided Tour", 390, -268, 155, 50, "#dcfce7", "#4ade80", { textColor: "#14532d", fontSize: 13, parentId: "mm-root" }),
      h.shape("mm-b3-b", "ellipse", "AI Kickoff", 390, -180, 155, 50, "#dcfce7", "#4ade80", { textColor: "#14532d", fontSize: 13, parentId: "mm-root" }),
      // Right bottom branch
      h.shape("mm-b4", "rounded_rectangle", "Monetization", 165, 130, 165, 62, "#fffbeb", "#d97706", { textColor: "#78350f", fontSize: 14, parentId: "mm-root" }),
      h.shape("mm-b4-a", "ellipse", "Team Plans", 390, 96, 155, 50, "#fef3c7", "#fbbf24", { textColor: "#78350f", fontSize: 13, parentId: "mm-root" }),
      h.shape("mm-b4-b", "ellipse", "SSO & Audit", 390, 192, 155, 50, "#fef3c7", "#fbbf24", { textColor: "#78350f", fontSize: 13, parentId: "mm-root" }),
      // Connectors
      h.connector("mm-c-1", { x: -105, y: -20 }, { x: -165, y: -164 }, { sourceId: "mm-center", targetId: "mm-b1", routeType: "curved", strokeColor: "#6366f1", endArrow: "none" }),
      h.connector("mm-c-1a", { x: -330, y: -164 }, { x: -390, y: -243 }, { sourceId: "mm-b1", targetId: "mm-b1-a", routeType: "curved", strokeColor: "#818cf8", endArrow: "none" }),
      h.connector("mm-c-1b", { x: -330, y: -164 }, { x: -390, y: -155 }, { sourceId: "mm-b1", targetId: "mm-b1-b", routeType: "curved", strokeColor: "#818cf8", endArrow: "none" }),
      h.connector("mm-c-2", { x: -105, y: 20 }, { x: -165, y: 161 }, { sourceId: "mm-center", targetId: "mm-b2", routeType: "curved", strokeColor: "#0891b2", endArrow: "none" }),
      h.connector("mm-c-2a", { x: -330, y: 161 }, { x: -390, y: 121 }, { sourceId: "mm-b2", targetId: "mm-b2-a", routeType: "curved", strokeColor: "#22d3ee", endArrow: "none" }),
      h.connector("mm-c-2b", { x: -330, y: 161 }, { x: -390, y: 217 }, { sourceId: "mm-b2", targetId: "mm-b2-b", routeType: "curved", strokeColor: "#22d3ee", endArrow: "none" }),
      h.connector("mm-c-3", { x: 105, y: -20 }, { x: 165, y: -164 }, { sourceId: "mm-center", targetId: "mm-b3", routeType: "curved", strokeColor: "#16a34a", endArrow: "none" }),
      h.connector("mm-c-3a", { x: 330, y: -164 }, { x: 390, y: -243 }, { sourceId: "mm-b3", targetId: "mm-b3-a", routeType: "curved", strokeColor: "#4ade80", endArrow: "none" }),
      h.connector("mm-c-3b", { x: 330, y: -164 }, { x: 390, y: -155 }, { sourceId: "mm-b3", targetId: "mm-b3-b", routeType: "curved", strokeColor: "#4ade80", endArrow: "none" }),
      h.connector("mm-c-4", { x: 105, y: 20 }, { x: 165, y: 161 }, { sourceId: "mm-center", targetId: "mm-b4", routeType: "curved", strokeColor: "#d97706", endArrow: "none" }),
      h.connector("mm-c-4a", { x: 330, y: 161 }, { x: 390, y: 121 }, { sourceId: "mm-b4", targetId: "mm-b4-a", routeType: "curved", strokeColor: "#fbbf24", endArrow: "none" }),
      h.connector("mm-c-4b", { x: 330, y: 161 }, { x: 390, y: 217 }, { sourceId: "mm-b4", targetId: "mm-b4-b", routeType: "curved", strokeColor: "#fbbf24", endArrow: "none" }),
    ];
  },
};

const USER_JOURNEY_BUILDER: TemplateBuilder = {
  meta: {
    id: "user_journey",
    name: "User journey",
    description: "Map customer stages, actions, pain points, and improvement opportunities end to end.",
    category: "Strategy",
    defaultTitle: "User Journey Map",
    accentColor: "#0891b2",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    const stages = [
      { key: "aware", label: "1. Awareness", action: "Sees template gallery & docs", pain: "Unclear team pricing", opp: "Add ROI calculator" },
      { key: "consider", label: "2. Consideration", action: "Tries local sandbox board", pain: "Needs sign-in to share", opp: "Show share preview" },
      { key: "onboard", label: "3. Onboarding", action: "Creates first workspace", pain: "Blank canvas friction", opp: "Prompt template picker" },
      { key: "usage", label: "4. Daily Use", action: "Co-edits & leaves comments", pain: "Finding old boards", opp: "Favorites & recents" },
      { key: "advocate", label: "5. Advocacy", action: "Exports PDF & invites team", pain: "Export formatting gaps", opp: "One-click branded PDF" },
    ];
    const objects: BoardObject[] = [
      h.frame("uj-root", "User Journey Map", -640, -300, 1280, 580, -1000, "rgba(255,255,255,0.9)", "#cbd5e1"),
      h.text("uj-row-action", "Actions", -618, -110, 110, 32, { fontSize: 14, color: "#0369a1", parentId: "uj-root" }),
      h.text("uj-row-pain", "Pain Points", -618, 22, 110, 32, { fontSize: 14, color: "#be123c", parentId: "uj-root" }),
      h.text("uj-row-opp", "Opportunities", -618, 156, 110, 32, { fontSize: 14, color: "#15803d", parentId: "uj-root" }),
    ];
    stages.forEach((s, i) => {
      const sx = -492 + i * 224;
      objects.push(
        h.shape(`uj-stage-${s.key}`, "rounded_rectangle", s.label, sx, -244, 196, 56, "#0891b2", "#0e7490", {
          textColor: "#ffffff",
          fontSize: 14,
          parentId: "uj-root",
        }),
        h.note(`uj-act-${s.key}`, s.action, sx, -158, 196, 108, "#e0f2fe", { parentId: "uj-root" }),
        h.note(`uj-pain-${s.key}`, s.pain, sx, -26, 196, 108, "#ffe4e6", { parentId: "uj-root" }),
        h.note(`uj-opp-${s.key}`, s.opp, sx, 108, 196, 108, "#dcfce7", { parentId: "uj-root" }),
      );
      if (i < stages.length - 1) {
        objects.push(
          h.connector(`uj-flow-${i}`, { x: sx + 196, y: -216 }, { x: sx + 224, y: -216 }, {
            sourceId: `uj-stage-${s.key}`,
            targetId: `uj-stage-${stages[i + 1]!.key}`,
            routeType: "straight",
            strokeColor: "#0e7490",
          }),
        );
      }
    });
    return objects;
  },
};

const SYSTEM_DESIGN_BUILDER: TemplateBuilder = {
  meta: {
    id: "system_design",
    name: "System design",
    description: "Sketch web clients, reverse proxy, single-port API + WebSocket server, queue, worker, and DB.",
    category: "Architecture",
    defaultTitle: "System Design Diagram",
    accentColor: "#334155",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    return [
      h.frame("sd-root", "System Architecture", -620, -300, 1240, 580, -1000, "rgba(248,250,252,0.92)", "#cbd5e1"),
      h.frame("sd-edge", "Edge & Clients", -588, -236, 360, 470, -900, "rgba(238,242,255,0.5)", "#c7d2fe"),
      h.frame("sd-core", "Application & Async Workers", -180, -236, 460, 470, -900, "rgba(240,253,244,0.5)", "#bbf7d0"),
      h.frame("sd-data", "Data & Messaging", 330, -236, 258, 470, -900, "rgba(254,249,195,0.45)", "#fde68a"),
      h.shape("sd-client", "rounded_rectangle", "Browser Clients\n(React + Yjs)", -554, -90, 150, 96, "#eef2ff", "#6366f1", { textColor: "#312e81", parentId: "sd-edge" }),
      h.shape("sd-proxy", "rounded_rectangle", "Nginx Proxy\n(/api + /ws)", -378, -90, 130, 96, "#e0e7ff", "#4f46e5", { textColor: "#1e1b4b", parentId: "sd-edge" }),
      h.shape("sd-api", "rectangle", "API + Realtime Server\n(Single Port :4000)", -140, -120, 230, 110, "#dcfce7", "#16a34a", { textColor: "#14532d", parentId: "sd-core" }),
      h.shape("sd-auth", "diamond", "RBAC &\nTickets", -92, 58, 134, 108, "#ecfeff", "#0891b2", { textColor: "#164e63", parentId: "sd-core" }),
      h.shape("sd-worker", "rounded_rectangle", "AI Worker\n(BullMQ)", 112, 68, 144, 88, "#f0fdf4", "#15803d", { textColor: "#14532d", parentId: "sd-core" }),
      h.shape("sd-pg", "ellipse", "PostgreSQL\n(Snapshots + Updates)", 368, -130, 182, 106, "#fef3c7", "#d97706", { textColor: "#78350f", parentId: "sd-data" }),
      h.shape("sd-redis", "ellipse", "Redis\n(Pub/Sub + Queue)", 368, 60, 182, 106, "#fee2e2", "#dc2626", { textColor: "#7f1d1d", parentId: "sd-data" }),
      h.connector("sd-c1", { x: -404, y: -42 }, { x: -378, y: -42 }, { sourceId: "sd-client", targetId: "sd-proxy", routeType: "straight", strokeColor: "#4f46e5" }),
      h.connector("sd-c2", { x: -248, y: -42 }, { x: -140, y: -65 }, { sourceId: "sd-proxy", targetId: "sd-api", routeType: "orthogonal", strokeColor: "#334155" }),
      h.connector("sd-c3", { x: -25, y: -10 }, { x: -25, y: 58 }, { sourceId: "sd-api", targetId: "sd-auth", routeType: "straight", strokeColor: "#0891b2" }),
      h.connector("sd-c4", { x: 90, y: -77 }, { x: 368, y: -77 }, { sourceId: "sd-api", targetId: "sd-pg", routeType: "orthogonal", strokeColor: "#d97706" }),
      h.connector("sd-c5", { x: 90, y: -40 }, { x: 368, y: 113 }, { sourceId: "sd-api", targetId: "sd-redis", routeType: "orthogonal", strokeColor: "#dc2626", lineStyle: "dashed" }),
      h.connector("sd-c6", { x: 256, y: 113 }, { x: 368, y: 113 }, { sourceId: "sd-worker", targetId: "sd-redis", routeType: "straight", strokeColor: "#15803d" }),
    ];
  },
};

const KANBAN_BUILDER: TemplateBuilder = {
  meta: {
    id: "kanban",
    name: "Kanban",
    description: "Track work across Backlog, In Progress, Review, and Done columns with editable cards.",
    category: "Agile",
    defaultTitle: "Kanban Board",
    accentColor: "#2563eb",
  },
  build(ctx) {
    const h = createHelpers(ctx);
    const cols = [
      { key: "backlog", title: "Backlog", bg: "#f8fafc", border: "#cbd5e1", noteBg: "#fef08a", cards: ["Research SSO providers", "Add webhook retry UI", "Draft Q2 roadmap"] },
      { key: "progress", title: "In Progress", bg: "#eff6ff", border: "#93c5fd", noteBg: "#bfdbfe", cards: ["Build template gallery", "Harden WS rate limits"] },
      { key: "review", title: "In Review", bg: "#fefce8", border: "#fde047", noteBg: "#fde68a", cards: ["SVG / PDF exporter PR"] },
      { key: "done", title: "Done", bg: "#f0fdf4", border: "#86efac", noteBg: "#bbf7d0", cards: ["Single-port WS server", "PostgreSQL compaction"] },
    ];
    const objects: BoardObject[] = [
      h.frame("kb-root", "Project Kanban", -580, -300, 1160, 580, -1000, "rgba(255,255,255,0.88)", "#cbd5e1"),
      h.text("kb-heading", "Team Kanban — Drag cards between columns as work moves forward", -548, -264, 780, 32, { fontSize: 20, parentId: "kb-root" }),
    ];
    cols.forEach((col, i) => {
      const cx = -548 + i * 278;
      objects.push(h.frame(`kb-col-${col.key}`, `${col.title} (${col.cards.length})`, cx, -208, 258, 456, -900, col.bg, col.border));
      col.cards.forEach((card, cIdx) => {
        objects.push(
          h.note(`kb-card-${col.key}-${cIdx}`, card, cx + 18, -162 + cIdx * 130, 222, 110, col.noteBg, {
            parentId: `kb-col-${col.key}`,
            zIndex: 10 + i * 5 + cIdx,
          }),
        );
      });
    });
    return objects;
  },
};

const BUILDERS: Record<BoardTemplateId, TemplateBuilder> = {
  retrospective: RETROSPECTIVE_BUILDER,
  brainstorming: BRAINSTORMING_BUILDER,
  mind_map: MIND_MAP_BUILDER,
  user_journey: USER_JOURNEY_BUILDER,
  system_design: SYSTEM_DESIGN_BUILDER,
  kanban: KANBAN_BUILDER,
};

const DEFAULT_META_TIMESTAMP = "2026-12-25T00:00:00.000Z";

export const BOARD_TEMPLATES: readonly BoardTemplateSummary[] = Object.values(BUILDERS).map(
  (builder) => ({
    ...builder.meta,
    objectCount: builder.build({
      idPrefix: "",
      updatedBy: "template",
      offsetX: 0,
      offsetY: 0,
      timestamp: DEFAULT_META_TIMESTAMP,
    }).length,
  }),
);

export function getBoardTemplateSummary(templateId: BoardTemplateId): BoardTemplateSummary {
  const found = BOARD_TEMPLATES.find((t) => t.id === templateId);
  if (!found) {
    throw new Error(`Unknown board template: ${templateId}`);
  }
  return found;
}

/**
 * Generates editable, schema-valid BoardObject arrays for the requested template.
 * Pass a unique `idPrefix` when inserting into an existing board or creating
 * multiple independent copies.
 */
export function buildTemplateObjects(
  templateId: BoardTemplateId,
  context: TemplateBuildContext = {},
): BoardObject[] {
  const builder = BUILDERS[templateId];
  if (!builder) {
    throw new Error(`Unknown board template: ${templateId}`);
  }
  const timestamp = context.now ? context.now() : new Date().toISOString();
  return builder.build({
    idPrefix: context.idPrefix ?? "",
    updatedBy: context.updatedBy ?? "template",
    offsetX: context.offsetX ?? 0,
    offsetY: context.offsetY ?? 0,
    timestamp,
  });
}
