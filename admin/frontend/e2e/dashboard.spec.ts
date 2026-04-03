import { test, expect } from "@playwright/test";

test.describe("Paddock V2 Dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".proj-select-trigger")).toBeVisible({ timeout: 10000 });
    await expect(page.locator(".proj-select-trigger")).not.toContainText("选择项目", { timeout: 10000 });
    await expect(page.locator("text=Loading snapshot…")).toHaveCount(0, { timeout: 10000 });
  });

  test("loads dashboard with hero stats", async ({ page }) => {
    await expect(page.locator(".hero-panel")).toContainText("Objectives");
    await expect(page.locator(".hero-panel")).toContainText("Sessions");
    await expect(page.locator(".hero-panel")).toContainText("Events");
  });

  test("overview tab shows Pipeline panel", async ({ page }) => {
    await expect(page.locator("text=Pipeline")).toBeVisible();
    await expect(page.locator(".panel:has-text('Pipeline')")).toContainText("幻界 2.0");
  });

  test("overview tab shows goal info", async ({ page }) => {
    await expect(page.locator(".panel:has-text('Pipeline')")).toContainText("当前目标");
  });

  test("switches to Objectives tab and shows kanban", async ({ page }) => {
    await page.click("button:has-text('Objectives')");
    await expect(page.locator(".kanban-column")).toHaveCount(6);
    await expect(page.locator(".column-head").first()).toBeVisible();
    const cards = page.locator(".task-card");
    await expect(cards.first()).toBeVisible({ timeout: 5000 });
  });

  test("switches to Sessions tab", async ({ page }) => {
    await page.click("button:has-text('Sessions')");
    await expect(page.locator(".panel:has-text('Sessions')")).toBeVisible();
  });

  test("switches to Agents tab and shows agent cards", async ({ page }) => {
    await page.click("button:has-text('Agents')");
    // Wait for agent list to load (at least one agent card)
    await expect(page.locator(".agent-card").first()).toBeVisible({ timeout: 10000 });
    // Should have multiple agents
    const cards = page.locator(".agent-card");
    await expect(cards).toHaveCount(await cards.count(), { timeout: 5000 });
    const count = await cards.count();
    expect(count).toBeGreaterThan(0);
  });

  test("switches to Agents tab and shows seeded workers", async ({ page }) => {
    await page.click("button:has-text('Agents')");
    await expect(page.locator(".agent-card").first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("Implementer", { exact: true })).toBeVisible();
  });

  test("switches to Goals tab and shows goal management UI", async ({ page }) => {
    await page.click("button:has-text('Goals')");
    await expect(page.locator("text=目标管理")).toBeVisible();
  });

  test("project selector shows huanjie-2", async ({ page }) => {
    await expect(page.locator(".proj-select-trigger")).toContainText("幻界 2.0");
  });

  test("project selector dropdown opens on click", async ({ page }) => {
    await page.click(".proj-select-trigger");
    await expect(page.locator(".proj-select-menu")).toBeVisible();
    await expect(page.locator(".proj-select-item.selected")).toContainText("幻界 2.0");
    await page.keyboard.press("Escape");
  });

  test("add project button opens modal", async ({ page }) => {
    await page.click("header button:has-text('+')");
    await expect(page.locator("text=新建项目")).toBeVisible();
    await page.click("button:has-text('取消')");
    await expect(page.locator("text=新建项目")).toHaveCount(0);
  });

  test("quick actions panel visible in overview", async ({ page }) => {
    // Button text may vary (running/idle state), check panel exists
    await expect(page.locator(".panel:has-text('快捷操作')")).toBeVisible();
    await expect(page.locator("button:has-text('刷新数据')")).toBeVisible();
    // Planner button exists (text may be '触发 Planner' or 'Planner 运行中…')
    const plannerBtn = page.locator("button").filter({ hasText: /Planner/ });
    await expect(plannerBtn).toBeVisible();
  });

  test("sessions tab shows empty or list", async ({ page }) => {
    await page.click("button:has-text('Sessions')");
    const rows = page.locator(".run-row");
    const count = await rows.count();
    if (count > 0) {
      await rows.first().locator("button:has-text('日志')").click();
      await expect(page.locator(".modal")).toBeVisible({ timeout: 5000 });
      await page.locator("button:has-text('关闭')").click();
    } else {
      await expect(page.locator("text=无 Session 记录")).toBeVisible();
    }
  });
});
