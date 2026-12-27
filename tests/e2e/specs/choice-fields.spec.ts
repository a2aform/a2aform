import { expect, test } from "@playwright/test";
import { chooseOption, switchLanguage } from "../support/fill";
import { requireReachable, requireTarget } from "../support/fixtures";

test("Practice form choices are independent, keyboard accessible and control conditional fields", async ({ page }, testInfo) => {
  const origin = requireTarget(testInfo);
  await requireReachable(testInfo, page.request, origin);
  await page.goto(origin + "/simulate/onboarding?lang=zh-CN");
  await page.getByTestId("mode-tab-self").click();

  const work = page.getByTestId("gfr-field-workMode");
  const pickup = page.getByTestId("gfr-field-pickupMethod");
  const address = page.getByTestId("gfr-field-shippingAddress");
  await chooseOption(work, "remote");
  await chooseOption(pickup, "courier");
  await expect(address).toBeVisible();
  await chooseOption(pickup, "onsite");
  await expect(address).toHaveCount(0);
  await switchLanguage(page, "en");
  await expect(work.getByRole("radio", { checked: true })).toHaveValue("remote");

  await work.getByRole("button").click();
  await expect(work.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(work.getByRole("radio").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(work.getByRole("radio", { checked: true })).toHaveValue("remote");
  await page.keyboard.press("ArrowRight");
  await expect(work.getByRole("radio", { checked: true })).toHaveValue("onsite");
  await expect(pickup.getByRole("radio", { checked: true })).toHaveValue("onsite");
});

test("Builder preview uses the same choices without changing the application's language", async ({ page }, testInfo) => {
  const origin = requireTarget(testInfo);
  await requireReachable(testInfo, page.request, origin);
  await page.goto(origin + "/builder?lang=zh-CN");
  await page.getByTestId("g05-mode-trial").click();
  const delivery = page.getByTestId("g05-trial-field-deliveryMode").getByRole("radiogroup");
  const address = page.getByTestId("g05-trial-field-shippingAddress");
  await chooseOption(delivery, "shipping");
  await expect(address).toBeVisible();
  await chooseOption(page.getByTestId("g05-trial-locale"), "ja");
  await expect(page.getByTestId("g05-trial-viewport")).toHaveAttribute("lang", "ja");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(delivery.getByRole("radio", { checked: true })).toHaveValue("shipping");
  await chooseOption(delivery, "onsite_pickup");
  await expect(address).toHaveCount(0);
});
