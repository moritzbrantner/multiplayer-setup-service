import { expect, test, type Page } from "@playwright/test";

test("the table plays a duel and a shared round with two private phones", async ({ page, browser }, info) => {
  await page.goto("/couch-cards.html");
  const phones: Page[] = [];
  async function pair(player: number) {
    await page.getByRole("button", { name: "Player " + player + " · Pair phone" }).click();
    const link = page.getByRole("link", { name: "Open on this device" });
    const url = await link.getAttribute("href");
    const phone = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    phones.push(phone);
    await phone.goto(url!);
    await expect(phone.getByRole("status")).toHaveText("Connected");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return phone;
  }
  async function capture(name: string) {
    for (const [i, device] of [page, ...phones].entries()) {
      await device.screenshot({ path: info.outputPath(name + "-" + i + ".png") });
    }
  }
  const deal = page.getByRole("button", { name: "Deal cards" });
  try {
    const one = await pair(1);
    await expect(deal).toBeDisabled();
    const two = await pair(2);
    await deal.click();
    for (const phone of phones) {
      await expect(phone.getByRole("button", { name: /^Play / })).toHaveCount(0);
      await phone.getByRole("button", { name: "Show hand" }).tap();
      await expect(phone.getByRole("button", { name: /^Play / })).toHaveCount(7);
    }
    await expect(page.getByRole("button", { name: /^Play / })).toHaveCount(0);
    await expect(two.getByRole("button", { name: "Draw one" })).toBeDisabled();
    await capture("duel");
    await one.getByRole("button", { name: "Draw one" }).tap();
    await expect(two.getByRole("status")).toHaveText("Your turn");
    await expect(page.getByText("8 cards")).toBeVisible();
    await expect(one.getByRole("button", { name: /^Play / })).toHaveCount(8);
    await capture("draw");
    await expect(two.getByRole("button", { name: /^Play / })).toHaveCount(7);
    await one.getByRole("button", { name: "Hide hand" }).tap();
    await expect(one.getByRole("button", { name: /^Play / })).toHaveCount(0);
    await page.getByRole("button", { name: "End round" }).click();
    await page.getByRole("button", { name: "Co-op" }).click();
    await deal.click();
    for (const phone of phones) {
      await phone.getByRole("button", { name: "Show hand" }).tap();
    }
    for (let turn = 0; turn < 20; turn++) {
      const phone = phones[turn % 2]!;
      await expect(phone.getByRole("status")).toHaveText(/Your turn|Team /);
      if ((await phone.getByRole("status").innerText()).startsWith("Team ")) { break; }
      if (turn === 2 || turn === 3) {
        await expect(phones[1 - turn % 2]!.getByRole("status")).toHaveText(/Player [12]’s turn/);
        await capture(turn === 2 ? "before" : "together");
      }
      await phone.locator(".hand button:enabled").first().tap();
    }
    await expect(page.getByRole("status")).toHaveText(/Team wins|Team out of draws/);
    await deal.click();
    await expect(one.getByRole("status")).toHaveText("Your turn");
    await page.getByRole("button", { name: "Player 1 · Disconnect" }).click();
    await expect(two.getByRole("status")).toHaveText("Connected");
    await expect(two.getByRole("button", { name: "Show hand" })).toHaveCount(0);
    await expect(one.getByRole("status")).toHaveText("Disconnected");
    await expect(deal).toBeDisabled();
    const replacement = await pair(1);
    await expect(replacement.getByRole("button", { name: "Show hand" })).toHaveCount(0);
    await deal.click();
    await expect(replacement.getByRole("status")).toHaveText("Your turn");
  } finally {
    await Promise.all(phones.map(phone => phone.close()));
  }
});
