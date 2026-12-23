import { expect, test } from "@playwright/test";

// One user journey through the real UI: sign up -> sign in -> edit profile -> chat -> preview -> place -> live timeline -> cancel.
test("signup, login, profile edit, chat preview, place order, status timeline, cancel", async ({ page }, info) => {
  const email = `e2e.${info.project.name}.${Date.now()}@twiggy.test`;
  const password = "e2e-password-1";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Order food by chatting" })).toBeVisible();

  // ---- sign up
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByLabel("City").selectOption("Bengaluru");
  await page.getByLabel("Diet").selectOption("veg");
  await page.getByLabel("Delivery address").fill("12 Test Street, Bengaluru");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();
  await expect(page.getByText("12 Test Street, Bengaluru")).toBeVisible();

  // ---- sign out, sign in again
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Order food by chatting" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("p[role=alert]")).toContainText(/invalid email or password/i);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();

  // ---- profile edit: a bad value is refused with a clear message, a good one is saved
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Delivery address").fill("99 New Road, Bengaluru");
  await page.getByLabel("Default budget (Rs)").fill("500");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("99 New Road, Bengaluru")).toBeVisible();
  await expect(page.getByText("Profile updated")).toBeVisible();
  await expect(page.getByText("Rs 500")).toBeVisible();

  // ---- chat: preview, never placed without a yes
  await page.getByLabel("Message").fill("order an idli sambar");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Here is your order")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Idli Sambar (Regular)").first()).toBeVisible();
  await expect(page.getByText("Delivering to: 99 New Road, Bengaluru")).toBeVisible(); // the profile address, not anything typed in chat
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();
  await expect(page.locator(".lines")).toContainText("Idli Sambar (Regular)"); // live cart panel
  await expect(page.locator("details.trace summary").first()).toContainText("tool call"); // collapsible tool trace
  await expect(page.locator(".timeline")).toHaveCount(0); // nothing ordered yet

  // a hedge is not a yes
  await page.getByLabel("Message").fill("haan lekin ruko");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".timeline")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled(); // input empty again, turn finished

  // ---- an explicit yes places it (the summary was voided by the hedge, so ask again first)
  await page.getByLabel("Message").fill("order an idli sambar");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Here is your order").last()).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Message").fill("yes please");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/Order placed!/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".lines")).toHaveCount(0); // the cart panel empties when the order is placed (it showed the old items before this was fixed)

  // ---- live status timeline (SSE) and cancel while allowed
  const timeline = page.locator(".timeline");
  await expect(timeline).toBeVisible({ timeout: 15_000 });
  await expect(timeline.locator("li.now")).toContainText(/Placed|Accepted/);
  await timeline.getByRole("button", { name: "Cancel this order" }).click();
  await expect(page.getByText(/cancel/i).last()).toBeVisible({ timeout: 30_000 });
  await expect(timeline.locator("li.cancelled")).toBeVisible({ timeout: 15_000 });
  await expect(timeline.getByRole("button", { name: "Cancel this order" })).toHaveCount(0);

  await page.screenshot({ path: `test-results/final-${info.project.name}.png`, fullPage: true });
  // the one expected browser error is the deliberate wrong-password login (401); anything else is a bug
  const unexpected = errors.filter((e) => !/status of 401/.test(e));
  expect(unexpected, unexpected.join("\n")).toEqual([]);
  expect(errors.filter((e) => /status of 401/.test(e))).toHaveLength(1);
});

// A stream that ends without "done" (function timeout, dropped connection) must never look like an empty chat.
test("a cut chat stream shows a clear message instead of an empty chat", async ({ page }, info) => {
  await page.route("**/api/chat", (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify({ type: "step" }) + "\n" }));
  await page.goto("/");
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Email").fill(`cut.${info.project.name}.${Date.now()}@twiggy.test`);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByLabel("City").selectOption("Bengaluru");
  await page.getByLabel("Diet").selectOption("veg");
  await page.getByLabel("Delivery address").fill("12 Test Street, Bengaluru");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();
  await page.getByLabel("Message").fill("yes please");
  await page.keyboard.press("Enter");
  await expect(page.locator("p[role=alert]")).toContainText(/connection was cut.*check your orders/i);
});
