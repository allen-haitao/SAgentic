import { test, expect } from "@playwright/test";
for (const width of [1360, 390, 304])
  test("工作台与登记表 · " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/");
    await page.getByRole("button", { name: "工程负责人" }).click();
    await expect(
      page.getByRole("heading", { name: "安全工作台" }),
    ).toBeVisible();
    await expect(page.getByText("有证据支持")).toBeVisible();
    await page.getByRole("button", { name: "登记部署", exact: true }).click();
    await page.getByLabel("部署名称").fill("测试助手-" + width);
    for (const label of ["业务负责人", "工程负责人", "应急负责人"])
      await page.locator("form").getByLabel(label).fill("测试团队");
    await page.getByRole("button", { name: "创建部署" }).click();
    await expect(page.getByRole("heading", { name: "任务契约" })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBeTruthy();
  });
test("管理员维护组映射", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "系统管理员" }).click();
  await page.getByText("治理中心", { exact: true }).first().click();
  await page.getByLabel("OIDC 用户组").fill("AppSec-Team");
  await page.getByLabel("映射角色").selectOption("reviewer");
  await page.getByRole("button", { name: "保存映射" }).click();
  await expect(page.getByText("AppSec-Team", { exact: true })).toBeVisible();
});
test("模型安全网关 · 独立审批、离线调用和停用", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "系统管理员" }).click();
  await page.getByText("运行与审批", { exact: true }).first().click();
  await page.getByLabel("选择部署").selectOption("SOC-006");
  const change = async (name: string) => {
    await page.locator(".account").click();
    await page.locator(".popover").getByRole("button", { name }).click();
    await expect(page.locator(".account")).toContainText(name);
  };
  const press = async (name: string) => {
    await page.getByRole("button", { name, exact: true }).click();
    await page
      .locator("form")
      .getByRole("button", { name: "确认提交" })
      .click();
    await expect(page.locator("form")).toHaveCount(0);
  };
  await press("配置模型路由");
  await expect(
    page.getByText("今日调用 0 / 50 次", { exact: false }),
  ).toBeVisible();
  await change("安全评审员");
  await press("批准模型路由");
  await expect(page.getByText(/审批人 reviewer/)).toBeVisible();
  await change("工程负责人");
  await press("模拟任务");
  await page.getByRole("button", { name: "模拟模型调用" }).click();
  await expect(page.getByText(/已结算 · 5 Token/)).toBeVisible();
  await change("系统管理员");
  await press("停用路由");
  await expect(page.getByText("已停用", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 850 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});
