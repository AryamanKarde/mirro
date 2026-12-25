import { expect, test } from "@playwright/test";

const API_URL = process.env.VITE_API_URL ?? "http://127.0.0.1:4000";
const RUN_ID = `e2e-rt-${Date.now()}`;
const PASSWORD = "MirroE2ePassword!2026";

async function isApiReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

test.describe("Two-browser real-time Yjs collaboration", () => {
  test("syncs sticky notes, edits, and local-only undo/redo between two browser sessions", async ({
    browser,
  }) => {
    const reachable = await isApiReachable();
    test.skip(!reachable, `Single-port Mirro API+WS server not running at ${API_URL}`);

    // Register two users and create a shared board via REST API
    const regA = await fetch(`${API_URL}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${RUN_ID}-alice@mirro.test`,
        password: PASSWORD,
        displayName: "Alice E2E",
      }),
    });
    expect(regA.status).toBe(201);
    const alice = (await regA.json()) as { accessToken: string; user: { id: string; email: string } };

    const regB = await fetch(`${API_URL}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `${RUN_ID}-bob@mirro.test`,
        password: PASSWORD,
        displayName: "Bob E2E",
      }),
    });
    expect(regB.status).toBe(201);
    const bob = (await regB.json()) as { accessToken: string; user: { id: string; email: string } };

    const wsRes = await fetch(`${API_URL}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.accessToken}`,
      },
      body: JSON.stringify({ name: `E2E Collab ${RUN_ID}` }),
    });
    const workspaceId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    const boardRes = await fetch(`${API_URL}/api/workspaces/${workspaceId}/boards`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.accessToken}`,
      },
      body: JSON.stringify({ title: "E2E Live Board" }),
    });
    const boardId = ((await boardRes.json()) as { board: { id: string } }).board.id;

    const grantRes = await fetch(`${API_URL}/api/boards/${boardId}/grants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${alice.accessToken}`,
      },
      body: JSON.stringify({ email: bob.user.email, roleCodes: ["EDITOR"] }),
    });
    expect(grantRes.status).toBe(201);

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();

      await pageA.addInitScript((token) => {
        window.sessionStorage.setItem("mirro:access-token", token);
      }, alice.accessToken);
      await pageB.addInitScript((token) => {
        window.sessionStorage.setItem("mirro:access-token", token);
      }, bob.accessToken);

      await Promise.all([
        pageA.goto(`/?board=${encodeURIComponent(boardId)}`),
        pageB.goto(`/?board=${encodeURIComponent(boardId)}`),
      ]);

      await expect(pageA.getByText("Live")).toBeVisible();
      await expect(pageB.getByText("Live")).toBeVisible();

      // Presence bar shows collaborator avatar on both pages
      await expect(pageA.getByLabel("Bob E2E")).toBeVisible();
      await expect(pageB.getByLabel("Alice E2E")).toBeVisible();

      // Alice creates a sticky note -> appears live on Bob's screen
      await pageA.keyboard.press("n");
      await pageA.mouse.click(400, 320);
      const editorA = pageA.getByLabel("Edit sticky note text");
      await expect(editorA).toBeVisible();
      await editorA.fill("Hello from Alice");
      await editorA.press("Control+Enter");

      await expect(pageB.locator(".board-sticky-note").first()).toContainText("Hello from Alice");

      // Bob creates a second sticky note -> appears live on Alice's screen
      await pageB.keyboard.press("n");
      await pageB.mouse.click(720, 320);
      const editorB = pageB.getByLabel("Edit sticky note text");
      await expect(editorB).toBeVisible();
      await editorB.fill("Hello from Bob");
      await editorB.press("Control+Enter");

      await expect(pageA.locator(".board-sticky-note")).toHaveCount(2);
      await expect(pageB.locator(".board-sticky-note")).toHaveCount(2);

      // Alice undoes her edit -> Bob's sticky note must remain!
      await pageA.keyboard.press("Control+z");
      await pageA.keyboard.press("Control+z");
      await expect(pageB.locator(".board-sticky-note")).toContainText(["Hello from Bob"]);

      // Reload persists Bob's note from PostgreSQL
      await pageB.reload();
      await expect(pageB.getByText("Live")).toBeVisible();
      await expect(pageB.locator(".board-sticky-note")).toContainText(["Hello from Bob"]);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
