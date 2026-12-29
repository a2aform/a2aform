import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Fill a text input or textarea and confirm the value actually landed.
 *
 * Playwright's fill() on text inputs and textareas inserts the text through
 * keyboard.insertText and does not check the result. On Playwright's WebKit
 * (desktop and mobile) that insertion intermittently does not reach the page,
 * so the field stays empty although fill() reports success. Reading the value
 * back and filling again keeps the test about the product rather than about
 * that automation glitch; the final assertion still fails if the field cannot
 * hold the value.
 */
export async function fillField(locator: Locator, value: string, attempts = 3): Promise<void> {
  for (let i = 1; i < attempts; i++) {
    await locator.fill(value);
    if ((await locator.inputValue()) === value) return;
  }
  await locator.fill(value);
  await expect(locator, "field holds the filled value").toHaveValue(value);
}

/** Choose an option by its stable value, independent of its translated label. */
export async function chooseOption(group: Locator, value: string): Promise<void> {
  await expect(group).toHaveRole("radiogroup");
  const option = group.locator(`input[type="radio"][value="${value}"]`);
  await expect(option).toBeVisible();
  await option.check();
  await expect(option).toBeChecked();
}

export async function switchLanguage(page: Page, locale: string): Promise<void> {
  const control = page.getByTestId("language-switcher");
  await expect(control).toBeVisible();
  if (await control.evaluate((el) => el.tagName === "SELECT")) {
    await expect(control).toHaveRole("combobox");
    await control.selectOption({ value: locale });
  } else {
    // Applicant pages still expose the selected language as a radio button.
    await chooseOption(control, locale);
  }
  await expect(selectedLanguage(page)).toHaveValue(locale);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

/** Either the native select or exactly one checked option in the applicant shell. */
export function selectedLanguage(page: Page): Locator {
  const control = page.getByTestId("language-switcher");
  return control.and(page.getByRole("combobox")).or(control.getByRole("radio", { checked: true }));
}
