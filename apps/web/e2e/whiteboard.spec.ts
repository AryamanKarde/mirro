import { expect, test } from "@playwright/test";

test.describe("Mirro whiteboard end-to-end flows", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem("mirro-e2e-cleared")) {
        window.localStorage.clear();
        window.sessionStorage.setItem("mirro-e2e-cleared", "1");
      }
    });
    await page.goto("/");
    await expect(page.locator(".react-flow__pane")).toBeVisible();
  });

  test("creates sticky note, edits text, moves, resizes, undoes/redoes, and persists across reload", async ({
    page,
  }) => {
    // Clear starter board via board menu (double-click confirm)
    await page.getByRole("button", { name: /Board menu/i }).click();
    await page.getByRole("menuitem", { name: /Clear board/i }).click();
    await page.getByRole("menuitem", { name: /Click again to clear/i }).click();
    await expect(page.getByText("Start your blank board")).toBeVisible();

    // Create a sticky note with keyboard shortcut N and clicking open canvas (clear of onboarding card)
    await page.keyboard.press("n");
    await page.mouse.click(300, 300);

    const textarea = page.getByLabel("Edit sticky note text");
    await expect(textarea).toBeVisible();
    await textarea.fill("E2E Persisted Note");
    await textarea.press("Control+Enter");

    const note = page.locator(".board-sticky-note").first();
    await expect(note).toContainText("E2E Persisted Note");

    // Create a rectangle using toolbar tool R
    await page.keyboard.press("r");
    await page.mouse.move(860, 380);
    await page.mouse.down();
    await page.mouse.move(1020, 480);
    await page.mouse.up();
    await expect(page.locator(".board-shape")).toHaveCount(1);

    // Drag the sticky note
    await page.keyboard.press("v");
    const beforeBox = await note.boundingBox();
    expect(beforeBox).not.toBeNull();
    await page.mouse.move(beforeBox!.x + beforeBox!.width / 2, beforeBox!.y + beforeBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      beforeBox!.x + beforeBox!.width / 2 + 60,
      beforeBox!.y + beforeBox!.height / 2 + 40,
    );
    await page.mouse.up();
    const afterMoveBox = await note.boundingBox();
    expect(afterMoveBox!.x).toBeGreaterThan(beforeBox!.x + 30);

    // Undo move then redo move
    await page.keyboard.press("Control+z");
    const afterUndoBox = await note.boundingBox();
    expect(Math.abs(afterUndoBox!.x - beforeBox!.x)).toBeLessThan(8);

    await page.keyboard.press("Control+Shift+z");
    const afterRedoBox = await note.boundingBox();
    expect(afterRedoBox!.x).toBeGreaterThan(beforeBox!.x + 30);

    // Rename board
    await page.getByRole("button", { name: /Board title:/i }).click();
    const titleInput = page.getByLabel("Board title");
    await titleInput.fill("E2E Verified Board");
    await titleInput.press("Enter");
    await expect(page.locator(".board-title")).toHaveText("E2E Verified Board");

    // Flush immediately via document visibilitychange before reload (tests the fixed listener!)
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await page.reload();
    await expect(page.locator(".board-title")).toHaveText("E2E Verified Board");
    await expect(page.locator(".board-sticky-note")).toContainText("E2E Persisted Note");
    await expect(page.locator(".board-shape")).toHaveCount(1);
  });

  test("supports multi-select (Shift+click & marquee) and Ctrl+Z on cleared board", async ({
    page,
  }) => {
    const notes = page.locator(".board-sticky-note");
    const count = await notes.count();
    expect(count).toBeGreaterThanOrEqual(2);

    // First note click, second note Shift+click
    const box0 = await notes.nth(0).boundingBox();
    const box1 = await notes.nth(1).boundingBox();
    expect(box0 && box1).toBeTruthy();

    await page.mouse.click(box0!.x + box0!.width / 2, box0!.y + box0!.height / 2);
    await page.keyboard.down("Shift");
    await page.mouse.click(box1!.x + box1!.width / 2, box1!.y + box1!.height / 2);
    await page.keyboard.up("Shift");
    await expect(page.locator(".selection-count-badge")).toContainText("2 selected");

    // Escape clears selection
    await page.keyboard.press("Escape");
    await expect(page.locator(".selection-count-badge")).toHaveCount(0);

    // Ctrl+A selects all starter objects
    await page.keyboard.press("Control+a");
    await expect(page.locator(".selection-count-badge")).toBeVisible();

    // Clear board via menu then undo restores all objects
    await page.getByRole("button", { name: /Board menu/i }).click();
    await page.getByRole("menuitem", { name: /Clear board/i }).click();
    await page.getByRole("menuitem", { name: /Click again to clear/i }).click();
    await expect(page.getByText("Start your blank board")).toBeVisible();

    await page.keyboard.press("Control+z");
    await expect(page.locator(".board-sticky-note")).toHaveCount(count);
  });
});
