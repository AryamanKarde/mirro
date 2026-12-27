import { describe, expect, it } from "vitest";
import {
  AccessRevocationEventSchema,
  BoardAccessModeSchema,
  BoardObjectSchema,
  BoardRoleSchema,
  HealthResponseSchema,
  PermissionCodeSchema,
  RealtimeMetaMessageSchema,
  RegisterRequestSchema,
  WorkspaceRoleSchema,
} from "./index.js";

const ts = "2026-12-24T12:00:00.000Z";

describe("@mirro/shared", () => {
  it("validates workspace and board roles", () => {
    expect(WorkspaceRoleSchema.parse("OWNER")).toBe("OWNER");
    expect(WorkspaceRoleSchema.parse("ADMIN")).toBe("ADMIN");
    expect(WorkspaceRoleSchema.safeParse("SUPERUSER").success).toBe(false);

    expect(BoardRoleSchema.parse("EDITOR")).toBe("EDITOR");
    expect(BoardRoleSchema.parse("COMMENTER")).toBe("COMMENTER");
    expect(BoardRoleSchema.parse("VIEWER")).toBe("VIEWER");
    expect(BoardRoleSchema.safeParse("OWNER").success).toBe(false);
    expect(BoardRoleSchema.safeParse("ADMIN").success).toBe(false);

    expect(BoardAccessModeSchema.parse("INHERIT")).toBe("INHERIT");
    expect(BoardAccessModeSchema.parse("RESTRICTED")).toBe("RESTRICTED");
    expect(PermissionCodeSchema.parse("workspace.manage_members")).toBe("workspace.manage_members");
    expect(PermissionCodeSchema.parse("ai.apply")).toBe("ai.apply");
  });

  it("validates auth and revocation schemas", () => {
    const parsed = RegisterRequestSchema.parse({
      email: "  Alice@Example.COM ",
      password: "strong-password-123",
      displayName: "Alice",
    });
    expect(parsed.email).toBe("alice@example.com");
    expect(
      RegisterRequestSchema.safeParse({
        email: "bad",
        password: "short",
        displayName: "",
      }).success,
    ).toBe(false);

    expect(
      AccessRevocationEventSchema.parse({
        type: "board_grant_removed",
        workspaceId: "ws-1",
        boardId: "bd-1",
        userId: "u-1",
        occurredAt: ts,
      }).type,
    ).toBe("board_grant_removed");
  });

  it("validates realtime comment and notification meta messages", () => {
    expect(
      RealtimeMetaMessageSchema.parse({
        type: "comments_changed",
        boardId: "bd-1",
        action: "created",
        commentId: "c-1",
        parentId: null,
      }),
    ).toEqual({
      type: "comments_changed",
      boardId: "bd-1",
      action: "created",
      commentId: "c-1",
      parentId: null,
    });
    expect(
      RealtimeMetaMessageSchema.safeParse({
        type: "comments_changed",
        boardId: "bd-1",
        action: "unknown_action",
      }).success,
    ).toBe(false);
    expect(
      RealtimeMetaMessageSchema.parse({
        type: "notification_created",
        serverTime: ts,
      }),
    ).toEqual({
      type: "notification_created",
      serverTime: ts,
    });
  });

  it("validates health response schema", () => {
    const sample = {
      status: "ok" as const,
      service: "api",
      timestamp: new Date().toISOString(),
    };
    expect(HealthResponseSchema.parse(sample)).toEqual(sample);
  });

  it("validates all board object variants in BoardObjectSchema", () => {
    const samples = [
      {
        id: "note-1",
        type: "sticky_note",
        x: 10,
        y: 20,
        width: 200,
        height: 160,
        zIndex: 0,
        parentId: "frame-1",
        text: "Idea",
        backgroundColor: "#fef08a",
        textColor: "#1e293b",
        rotation: -1,
        updatedAt: ts,
        updatedBy: "user-1",
      },
      {
        id: "shape-rect",
        type: "shape",
        shapeKind: "rectangle",
        x: 0,
        y: 0,
        width: 160,
        height: 100,
        zIndex: 1,
        fillColor: "#eef2ff",
        strokeColor: "#6366f1",
        strokeWidth: 2,
        text: "Box",
        textColor: "#1e293b",
        updatedAt: ts,
        updatedBy: "user-1",
      },
      {
        id: "shape-ellipse",
        type: "shape",
        shapeKind: "ellipse",
        x: 200,
        y: 0,
        width: 140,
        height: 100,
        zIndex: 2,
        fillColor: "#f0fdf4",
        strokeColor: "#16a34a",
        strokeWidth: 2,
        updatedAt: ts,
        updatedBy: "user-1",
      },
      {
        id: "text-1",
        type: "text",
        x: 0,
        y: 120,
        width: 220,
        height: 40,
        zIndex: 100,
        text: "Heading",
        fontSize: 18,
        color: "#0f172a",
        align: "left",
        updatedAt: ts,
        updatedBy: "user-1",
      },
      {
        id: "conn-1",
        type: "connector",
        x: 160,
        y: 50,
        width: 40,
        height: 1,
        zIndex: -100,
        start: { x: 160, y: 50 },
        end: { x: 200, y: 50 },
        strokeColor: "#475569",
        strokeWidth: 2,
        lineStyle: "solid",
        startArrow: "none",
        endArrow: "arrow",
        sourceId: "shape-rect",
        targetId: "shape-ellipse",
        updatedAt: ts,
        updatedBy: "user-1",
      },
      {
        id: "frame-1",
        type: "frame",
        x: -20,
        y: -20,
        width: 480,
        height: 320,
        zIndex: -1000,
        title: "Section",
        backgroundColor: "rgba(255, 255, 255, 0.72)",
        borderColor: "#cbd5e1",
        updatedAt: ts,
        updatedBy: "user-1",
      },
    ];

    for (const sample of samples) {
      expect(BoardObjectSchema.parse(sample)).toEqual(sample);
    }

    expect(BoardObjectSchema.parse({ ...samples[0], locked: true })).toMatchObject({
      locked: true,
    });
    expect(BoardObjectSchema.parse({ ...samples[0], locked: false })).toMatchObject({
      locked: false,
    });
    expect(BoardObjectSchema.safeParse({ ...samples[0], locked: "yes" }).success).toBe(false);

    // Optional typography formatting fields remain backward-compatible
    expect(
      BoardObjectSchema.parse({
        ...samples[3],
        fontWeight: "bold",
        fontStyle: "italic",
        underline: true,
        strikethrough: true,
      }),
    ).toMatchObject({
      fontWeight: "bold",
      fontStyle: "italic",
      underline: true,
      strikethrough: true,
    });
    expect(
      BoardObjectSchema.parse({
        ...samples[0],
        fontSize: 16,
        fontWeight: "normal",
        fontStyle: "italic",
        align: "center",
      }),
    ).toMatchObject({
      fontSize: 16,
      fontWeight: "normal",
      fontStyle: "italic",
      align: "center",
    });

    // Optional connector anchor and route metadata remain backward-compatible
    expect(
      BoardObjectSchema.parse({
        ...samples[4],
        startAnchor: { mode: "fixed", rx: 1, ry: 0.5, side: "right" },
        endAnchor: { mode: "auto", rx: 0, ry: 0.5, side: "left" },
        routeType: "orthogonal",
      }),
    ).toMatchObject({
      startAnchor: { mode: "fixed", rx: 1, ry: 0.5, side: "right" },
      endAnchor: { mode: "auto", rx: 0, ry: 0.5, side: "left" },
      routeType: "orthogonal",
    });

    expect(
      BoardObjectSchema.safeParse({
        ...samples[4],
        startAnchor: { mode: "fixed", rx: 1.5, ry: 0.5 },
      }).success,
    ).toBe(false);

    expect(
      BoardObjectSchema.safeParse({
        ...samples[4],
        routeType: "zigzag",
      }).success,
    ).toBe(false);
  });

  it("rejects invalid board objects", () => {
    expect(
      BoardObjectSchema.safeParse({
        id: "bad-z",
        type: "frame",
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        zIndex: 1.5,
        title: "Bad",
        backgroundColor: "#fff",
        borderColor: "#000",
        updatedAt: ts,
        updatedBy: "u",
      }).success,
    ).toBe(false);

    expect(
      BoardObjectSchema.safeParse({
        id: "bad-dim",
        type: "shape",
        shapeKind: "rectangle",
        x: 0,
        y: 0,
        width: 0,
        height: 100,
        zIndex: 0,
        fillColor: "#fff",
        strokeColor: "#000",
        strokeWidth: 2,
        updatedAt: ts,
        updatedBy: "u",
      }).success,
    ).toBe(false);

    expect(
      BoardObjectSchema.safeParse({
        id: "bad-arrow",
        type: "connector",
        x: 0,
        y: 0,
        width: 10,
        height: 1,
        zIndex: -100,
        start: { x: 0, y: 0 },
        end: { x: 10, y: 0 },
        strokeColor: "#000",
        strokeWidth: 2,
        lineStyle: "dotted",
        startArrow: "none",
        endArrow: "arrow",
        updatedAt: ts,
        updatedBy: "u",
      }).success,
    ).toBe(false);
  });
});
