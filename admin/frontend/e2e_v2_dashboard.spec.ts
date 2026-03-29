import { test, expect } from "@playwright/test";

test.describe("ForgeFlow V2 Dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("http://localhost:5174");
    // Wait for initial data load
    await expect(page.locator("header select")).toHaveValue("huanjie-2", { timeout: 10000 });
    await expect(page.locator("text=Loading snapshot…")).toHaveCount(0, { timeout: 10000 });
  });

  test("loads project selector and snapshot", async ({ page }) => {
    // Hero stats should show in header panel
    await expect(page.locator(".hero-panel")).toContainText("Objectives");
    await expect(page.locator(".hero-panel")).toContainText("Sessions");
    await expect(page.locator(".hero-panel")).toContainText("Events");

    // Pipeline should be visible
    await expect(page.locator("text=Pipeline")).toBeVisible();
    await expect(page.locator("text=空闲")).toBeVisible();
  });

  test("switches to Objectives tab", async ({ page }) => {
    await page.click("button:has-text('Objectives')");
    await expect(page.locator("text=待规划")).toBeVisible();
    await expect(page.locator("text=就绪")).toBeVisible();
    await expect(page.locator("text=进行中")).toBeVisible();
  });

  test("switches to Sessions tab", async ({ page }) => {
    await page.click("button:has-text('Sessions')");
    await expect(page.locator("text=无 Session 记录")).toBeVisible();
  });

  test("switches to Agents tab and shows agents", async ({ page }) => {
    await page.click("button:has-text('Agents')");
    // Wait for agent list to load
    await expect(page.getByText("Claude", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("Codex", { exact: true })).toBeVisible();
    await expect(page.getByText("Implementer", { exact: true })).toBeVisible();
  });

  test("switches to Goals tab", async ({ page }) => {
    await page.click("button:has-text('Goals')");
    await expect(page.locator("text=目标管理")).toBeVisible();
    await expect(page.locator("text=未设定目标")).toBeVisible();
  });

  test("overview shows pipeline state", async ({ page }) => {
    await expect(page.locator("text=Pipeline")).toBeVisible();
    await expect(page.locator("text=空闲")).toBeVisible();
    // Use more specific selector for project name in Pipeline panel
    await expect(page.locator(".panel:has-text('Pipeline')")).toContainText("幻界 2.0");
  });
});
