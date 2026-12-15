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
