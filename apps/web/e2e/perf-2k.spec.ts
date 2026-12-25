import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { LARGE_BOARD_ID, createLargeBoardSnapshot } from "../src/testing/large-board-fixture.js";

interface FrameMetrics {
  readonly label: string;
  readonly frames: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly longTasks: number;
  readonly maxLongTaskMs: number;
  readonly domNodes: number;
  readonly selectionBoxes: number;
}

declare global {
  interface Window {
    __mirroPerf?: {
      start: () => void;
      stop: (label: string) => FrameMetrics;
    };
  }
}

async function installPerfProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let running = false;
    let lastTs = 0;
    let rafId = 0;
    let deltas: number[] = [];
    let longTasks: number[] = [];

    try {
      const observer = new PerformanceObserver((list) => {
        if (!running) return;
        for (const entry of list.getEntries()) {
          longTasks.push(entry.duration);
        }
      });
      observer.observe({ type: "longtask", buffered: false });
    } catch {
      // Ignore browsers/contexts that do not support the longtask entry type.
    }

    const tick = (now: number) => {
      if (!running) return;
      if (lastTs > 0) {
        deltas.push(now - lastTs);
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    const percentile = (sorted: number[], p: number): number => {
      if (sorted.length === 0) return 0;
      const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
      return sorted[idx] ?? 0;
    };

    window.__mirroPerf = {
      start: () => {
        deltas = [];
        longTasks = [];
        lastTs = 0;
        running = true;
        rafId = window.requestAnimationFrame(tick);
      },
      stop: (label: string) => {
        running = false;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        const sorted = [...deltas].sort((a, b) => a - b);
        return {
          label,
          frames: deltas.length,
          medianMs: Number(percentile(sorted, 50).toFixed(2)),
          p95Ms: Number(percentile(sorted, 95).toFixed(2)),
          maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
          longTasks: longTasks.length,
          maxLongTaskMs: Number(Math.max(0, ...longTasks).toFixed(2)),
          domNodes: document.querySelectorAll("*").length,
          selectionBoxes: document.querySelectorAll(".selection-box").length,
        };
      },
    };
  });
}

async function runMeasured(page: Page, label: string, action: () => Promise<void>): Promise<FrameMetrics> {
  await page.evaluate(() => window.__mirroPerf?.start());
  await action();
  // Let final animation frame settle
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return page.evaluate((lbl) => window.__mirroPerf!.stop(lbl), label);
}

test.describe("2,000-object whiteboard performance scenario", () => {
  test("exercises pan, zoom, select, marquee, Ctrl+A, drag, and undo/redo on 2,000 objects", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const snapshot = createLargeBoardSnapshot();
    const serialized = JSON.stringify(snapshot);
    expect(snapshot.objects).toHaveLength(2000);

    await installPerfProbe(page);
    await page.addInitScript(
      ({ key, value }) => {
        window.localStorage.setItem(key, value);
      },
      { key: `mirro:board:${LARGE_BOARD_ID}`, value: serialized },
    );

    const loadStart = Date.now();
    await page.goto("/");
    await expect(page.locator(".board-title")).toHaveText("2,000-Object Performance Board");
    await expect(page.locator(".react-flow__pane")).toBeVisible();
    await page.waitForTimeout(300);
    const loadMs = Date.now() - loadStart;

    const initialStats = await page.evaluate(() => {
      const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      return {
        domNodes: document.querySelectorAll("*").length,
        rfNodes: document.querySelectorAll(".react-flow__node").length,
        minimapElements: document.querySelectorAll(".minimap-svg *").length,
        minimapCanvas: Boolean(document.querySelector(".minimap-canvas")),
        heapMB: mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null,
      };
    });

    const results: FrameMetrics[] = [];

    // 1. Zoom in / zoom out (multiple steps to test zoomed-in & zoomed-out states)
    results.push(
      await runMeasured(page, "zoom_in_3x", async () => {
        const zoomIn = page.getByRole("button", { name: /Zoom in/i });
        for (let i = 0; i < 3; i += 1) {
          await zoomIn.click();
          await page.waitForTimeout(260);
        }
      }),
    );

    // 2. Pan with Hand tool drag
    await page.keyboard.press("h");
    results.push(
      await runMeasured(page, "pan_hand_drag", async () => {
        await page.mouse.move(720, 450);
        await page.mouse.down();
        for (let step = 1; step <= 20; step += 1) {
          await page.mouse.move(720 - step * 18, 450 - step * 10);
        }
        await page.mouse.up();
        await page.waitForTimeout(100);
      }),
    );

    // 3. Fit to content (zooms out so all 2,000 objects enter the viewport)
    results.push(
      await runMeasured(page, "fit_to_content", async () => {
        await page.getByRole("button", { name: /Fit to content/i }).click();
        await page.waitForTimeout(300);
      }),
    );

    // 4. Pan while zoomed out (worst-case: all 2,000 objects in viewport)
    results.push(
      await runMeasured(page, "pan_zoomed_out", async () => {
        await page.mouse.move(720, 450);
        await page.mouse.down();
        for (let step = 1; step <= 15; step += 1) {
          await page.mouse.move(720 + step * 12, 450 + step * 8);
        }
        await page.mouse.up();
        await page.waitForTimeout(100);
      }),
    );

    // Switch back to select tool and zoom to 100% centered
    await page.keyboard.press("v");
    await page.keyboard.press("Control+0");
    await page.waitForTimeout(280);

    // 5. Marquee selection drag
    results.push(
      await runMeasured(page, "marquee_drag", async () => {
        await page.mouse.move(300, 200);
        await page.mouse.down();
        for (let step = 1; step <= 15; step += 1) {
          await page.mouse.move(300 + step * 40, 200 + step * 25);
        }
        await page.mouse.up();
        await page.waitForTimeout(100);
      }),
    );

    // 6. Select All (Ctrl+A = 2,000 selected) + pan
    results.push(
      await runMeasured(page, "select_all_2000", async () => {
        await page.keyboard.press("Control+a");
        await page.waitForTimeout(150);
      }),
    );
    await expect(page.locator(".selection-count-badge")).toContainText("2000 selected");

    await page.keyboard.press("h");
    results.push(
      await runMeasured(page, "pan_with_2000_selected", async () => {
        await page.mouse.move(720, 450);
        await page.mouse.down();
        for (let step = 1; step <= 12; step += 1) {
          await page.mouse.move(720 - step * 14, 450 - step * 8);
        }
        await page.mouse.up();
        await page.waitForTimeout(100);
      }),
    );

    // Deselect & switch to select mode
    await page.keyboard.press("Escape");
    await page.keyboard.press("v");
    await page.waitForTimeout(100);

    // 7. Click & drag a single visible object (sticky note / shape)
    const targetNode = page.locator(".board-sticky-note").first();
    await expect(targetNode).toBeVisible();
    const box = await targetNode.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      results.push(
        await runMeasured(page, "drag_single_object", async () => {
          await page.mouse.move(cx, cy);
          await page.mouse.down();
          for (let step = 1; step <= 15; step += 1) {
            await page.mouse.move(cx + step * 8, cy + step * 5);
          }
          await page.mouse.up();
          await page.waitForTimeout(100);
        }),
      );
    }

    // 8. Undo & Redo
    results.push(
      await runMeasured(page, "undo_redo", async () => {
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(120);
        await page.keyboard.press("Control+Shift+z");
        await page.waitForTimeout(120);
      }),
    );

    // Print structured report for baseline/after comparison
    console.log(
      JSON.stringify(
        {
          loadMs,
          initialStats,
          serializedKB: Number((serialized.length / 1024).toFixed(1)),
          results,
        },
        null,
        2,
      ),
    );

    expect(errors).toEqual([]);
  });
});
