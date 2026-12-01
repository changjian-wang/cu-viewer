import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { ready } from "./viewerAssertions";

async function upload(page: Page, value: unknown, name = "result-usability.json") {
    await page.getByLabel("Choose saved Analyze JSON", { exact: true }).setInputFiles({
        name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)),
    });
    await page.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(page.getByRole("tree", { name: "Original Analyze result JSON", exact: true })).toBeVisible();
}

function document(markdown = "Original Markdown") {
    return { kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
        markdown, fields: { Anchor: { type: "string", valueString: "Keep source", source: "D(1,1,1,2,0.2)" } } };
}

async function expand(page: Page, paths: readonly string[]) {
    for (const path of paths) {
        const toggle = page.locator(`[data-json-path="${path}"]`)
            .locator(":scope > .cu-json-toggle, :scope > .cu-json-span-trigger > .cu-json-toggle");
        if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    }
}

async function visibleMatch(viewport: Locator) {
    await expect.poll(async () => {
        const match = await viewport.locator("[data-json-search-active]").first().boundingBox();
        const bounds = await viewport.boundingBox();
        return Boolean(match && bounds && match.y >= bounds.y && match.y + match.height <= bounds.y + bounds.height);
    }).toBe(true);
}

async function expectPreviewClearOfSpan(entry: Locator, popup: Locator, expectedSide?: "right" | "above" | "below") {
    if (expectedSide) await expect(popup).toHaveAttribute("data-side", expectedSide);
    await expect.poll(async () => {
        const bounds = await popup.boundingBox();
        const offset = await entry.locator('[data-json-path$="/offset"] .cu-json-number').boundingBox();
        const length = await entry.locator('[data-json-path$="/length"] .cu-json-number').boundingBox();
        if (!bounds || !offset || !length) return false;
        const side = await popup.getAttribute("data-side");
        if (side === "right") return bounds.x > Math.max(offset.x + offset.width, length.x + length.width);
        return side === "above" ?
            bounds.y + bounds.height < Math.min(offset.y, length.y) :
            bounds.y > Math.max(offset.y + offset.height, length.y + length.height);
    }).toBe(true);
}

test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await ready(page);
});

test("Result previews each raw source box and jumps only on request", async ({ page }) => {
    const related = {
        ...document(),
        pages: [1, 2, 5].map(pageNumber => ({ pageNumber, width: 17, height: 22 })),
        review: {
            "part/1": { source: "D(5,2,2,1,1);D(2,2,2,1,0.2);D(2,3,3,4,3,4,3.3,3,3.3);D(1,10,1,1,0.2);D(1,10,1.3,1,0.2)" },
            invalid: { source: "D(2,2,2,0,1)" },
            missing: { source: "D(5,2,2,1,1)" },
        },
    };
    await upload(page, { status: "Succeeded", result: { apiVersion: "2025-11-01", contents: [document(), related] } });
    const review = "/result/contents/1/review";
    await expand(page, ["/result", "/result/contents", "/result/contents/1", review, `${review}/part~11`]);
    const path = `${review}/part~11/source`;
    const row = page.locator(`[data-json-path="${path}"]`);
    const result = page.getByRole("tab", { name: "Result", exact: true });
    const canvas = page.getByTestId("source-canvas");
    const overlay = page.getByTestId("json-source-overlay");
    const regions = overlay.locator("polygon");
    const trigger = row.getByRole("button", { name: "Locate source", exact: true });
    await expect(trigger).toBeVisible();
    await row.hover();
    await expect(overlay).toHaveAttribute("data-json-source-path", path);
    await expect(regions).toHaveCount(2);
    await expect(regions.first()).toHaveAttribute("stroke-dasharray", /\d/);
    await expect(trigger).not.toHaveAttribute("aria-current", "location");
    const previewBackground = await row.evaluate(element => getComputedStyle(element).backgroundColor);
    await expect.poll(() => regions.evaluateAll(items => items.map(item => item.getAttribute("data-region-index")))).toEqual(["3", "4"]);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(row.getByRole("button")).toHaveCount(1);
    await result.hover();
    await expect(overlay).toHaveCount(0);

    await row.locator(".cu-json-string").click();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-current", "location");
    await expect(regions.first()).toHaveCSS("stroke-dasharray", "none");
    await expect(row).not.toHaveCSS("background-color", previewBackground);
    await result.hover();
    await expect(trigger).toHaveAttribute("aria-current", "location");
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(regions).toHaveCount(2);
    await result.press("Escape");
    await expect(overlay).toHaveCount(0);
    await expect(trigger).not.toHaveAttribute("aria-current", "location");

    const sourceToolbar = page.getByRole("group", { name: "Source document toolbar", exact: true });
    await sourceToolbar.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 4");
    await trigger.focus();
    await expect(overlay).toHaveCount(0);
    await expect(canvas).toHaveAccessibleName("Rendered source page 4");
    await trigger.press("Enter");
    await expect(trigger).toBeFocused();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(regions).toHaveCount(2);
    await expect.poll(() => regions.evaluateAll(items => items.map(item => item.getAttribute("data-region-index")))).toEqual(["1", "2"]);
    await result.focus();
    await expect(overlay).toHaveAttribute("data-json-source-path", path);
    await expect(trigger).toHaveAttribute("aria-current", "location");
    await result.press("Escape");
    await expect(overlay).toHaveCount(0);

    await expand(page, [`${review}/invalid`, `${review}/missing`]);
    const invalid = page.locator(`[data-json-path="${review}/invalid/source"]`);
    await invalid.hover();
    await expect(invalid.getByRole("button")).toHaveCount(0);
    await expect(invalid.getByRole("status")).toHaveText("Source rectangle dimensions must be positive.");
    await expect(overlay).toHaveCount(0);
    const missing = page.locator(`[data-json-path="${review}/missing/source"]`);
    await missing.hover();
    await expect(missing.getByRole("button")).toHaveCount(0);
    await expect(missing.getByRole("status")).toContainText("Page 5 is not present in the loaded source.");
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveCount(0);
});

test("Result locates OCR line and table cell sources without hovering their parents", async ({ page }) => {
    const result = page.getByRole("tab", { name: "Result", exact: true });
    await result.click();
    const root = "/result/contents/0";
    await expand(page, ["/result", "/result/contents", root]);
    const overlay = page.getByTestId("json-source-overlay");
    const line = `${root}/pages/0/lines/0`, cell = `${root}/tables/0/cells/0`;
    for (const [path, ancestors] of [[line, ["pages", "pages/0", "pages/0/lines"]],
        [cell, ["tables", "tables/0", "tables/0/cells"]]] as const) {
        await expand(page, [...ancestors.map(item => `${root}/${item}`), path]);
        await page.locator(`[data-json-path="${path}"] > .cu-json-toggle`).hover();
        await expect(overlay).toHaveCount(0);
        const row = page.locator(`[data-json-path="${path}/source"]`);
        await row.locator(".cu-json-label").hover();
        await expect(overlay).toHaveAttribute("data-json-source-path", `${path}/source`);
        await expect(overlay.locator("polygon")).toHaveCount(1);
        await result.hover();
        await expect(overlay).toHaveCount(0);
    }
    const pageTwo = `${root}/pages/1`;
    await expand(page, [pageTwo, `${pageTwo}/lines`, `${pageTwo}/lines/0`]);
    const offPage = page.locator(`[data-json-path="${pageTwo}/lines/0/source"]`);
    const locate = offPage.getByRole("button", { name: "Locate source", exact: true });
    const canvas = page.getByTestId("source-canvas");
    await locate.hover();
    await expect(offPage.getByRole("button")).toHaveCount(1);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(overlay).toHaveCount(0);
    const blank = await offPage.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const point = { x: bounds.width - 8, y: 8 };
        if (element.ownerDocument.elementFromPoint(bounds.left + point.x, bounds.top + point.y) !== element) {
            throw new Error("The source row has no clickable whitespace at the test point.");
        }
        return point;
    });
    await offPage.click({ position: blank });
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveAttribute("data-json-source-path", `${pageTwo}/lines/0/source`);
    await expect(overlay.locator("polygon")).toHaveCount(1);
});

test("Result source coordinates can be selected or opened in full without locating the row", async ({ page }) => {
    const content = {
        ...document(),
        pages: [1, 2].map(pageNumber => ({ pageNumber, width: 8.5, height: 11 })),
        inspection: { source: Array(250).fill("D(2,1,1,0.5,0.25)").join(";") },
    };
    await upload(page, { apiVersion: "2025-11-01", contents: [content] });
    await expand(page, ["/contents", "/contents/0", "/contents/0/inspection"]);
    const row = page.locator('[data-json-path="/contents/0/inspection/source"]');
    const locate = row.getByRole("button", { name: "Locate source", exact: true });
    const canvas = page.getByTestId("source-canvas");
    const text = row.locator(".cu-json-string");
    await text.scrollIntoViewIfNeeded();
    const { x, y } = await text.evaluate(element => {
        const line = element.getClientRects()[0];
        if (!line || line.width < 60) throw new Error("The source coordinate text is not visible.");
        return { x: line.left + 5, y: line.top + line.height / 2 };
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 50, y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => text.evaluate(element => element.ownerDocument.getSelection()?.toString().length ?? 0))
        .toBeGreaterThan(0);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(locate).not.toHaveAttribute("aria-current", "location");

    await row.getByRole("button", { name: "View full text for /contents/0/inspection/source", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "source", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.press("Escape");
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(locate).not.toHaveAttribute("aria-current", "location");
});

test("Result spans preview their own content in all declared encodings without changing source or raw data", async ({ page }) => {
    for (const [encoding, offset] of [["codePoint", 3], ["utf16", 4], ["utf8", 8]] as const) {
        const value = { result: { apiVersion: "2025-11-01", stringEncoding: encoding, contents: [
            document("WRONG CONTENT"), { ...document("A😀中$610.00"), fields: {
                Amount: { type: "number", valueNumber: 610, spans: [{ offset, length: 7 }] },
                Invalid: { type: "string", valueString: "Invalid source", spans: [{ offset: 999, length: 7 }] },
            } },
        ] } };
        await upload(page, value, `${encoding}.result.json`);
        await expand(page, ["/result", "/result/contents", "/result/contents/1", "/result/contents/1/fields",
            "/result/contents/1/fields/Amount"]);
        const spans = page.locator('[data-json-path="/result/contents/1/fields/Amount/spans"]');
        await spans.locator(":scope > .cu-json-span-trigger").hover();
        const popup = page.getByRole("tooltip", { name: "Span preview", exact: true });
        await expect(popup).toHaveText("$610.00");
        await expect(spans).not.toHaveAttribute("title");
        const preview = await popup.evaluate(element => {
            const bounds = element.getBoundingClientRect();
            return { arrow: getComputedStyle(element, "::before").content,
                insideViewport: bounds.left >= 8 && bounds.top >= 8 &&
                    bounds.right <= innerWidth - 8 && bounds.bottom <= innerHeight - 8 };
        });
        expect(preview.arrow).not.toBe("none");
        expect(preview.insideViewport).toBe(true);
        const triggerBounds = await spans.locator(":scope > .cu-json-span-trigger").boundingBox();
        const popupBounds = await popup.boundingBox();
        if (!triggerBounds || !popupBounds) throw new Error("The span preview or its trigger is not visible.");
        const side = await popup.getAttribute("data-side");
        if (side === "right") {
            await page.mouse.move((triggerBounds.x + triggerBounds.width + popupBounds.x) / 2,
                triggerBounds.y + triggerBounds.height / 2);
        } else {
            const gapY = side === "above" ? (popupBounds.y + popupBounds.height + triggerBounds.y) / 2 :
                (triggerBounds.y + triggerBounds.height + popupBounds.y) / 2;
            await page.mouse.move(triggerBounds.x + Math.min(18, triggerBounds.width / 2), gapY);
        }
        await expect(popup).toBeVisible();
        await popup.hover();
        await expect(popup).toBeVisible();
        await expand(page, ["/result/contents/1/fields/Amount/spans"]);
        const entry = page.locator('[data-json-path="/result/contents/1/fields/Amount/spans/0"]');
        const toggle = entry.locator(":scope > .cu-json-span-trigger > .cu-json-toggle");
        await toggle.focus();
        await expect(popup).toHaveText("$610.00");
        await expect(toggle).toHaveAttribute("aria-description", "$610.00");
        await expect(toggle).toHaveAttribute("aria-describedby", `${await popup.getAttribute("id")}-content`);
        await expand(page, ["/result/contents/1/fields/Amount/spans/0"]);
        await expect(entry.locator('[data-json-path$="/offset"]')).toContainText(String(offset));
        await expect(entry.locator('[data-json-path$="/length"]')).toContainText("7");
        await expectPreviewClearOfSpan(entry, popup);
        await toggle.press("Escape");
        await expect(popup).toHaveCount(0);
        await expect(toggle).toBeFocused();
        await expand(page, ["/result/contents/1/fields/Invalid"]);
        await page.locator('[data-json-path="/result/contents/1/fields/Invalid/spans"] > .cu-json-span-trigger').hover();
        await expect(popup).toHaveText(/Span preview unavailable/);
        await expect(page.getByTestId("rendered-page")).toBeVisible();
    }
});

test("the invoice span hover preview leaves offset and length visible and reachable", async ({ page }) => {
    await page.goto("/?sample=labels");
    await ready(page);
    await page.getByRole("tab", { name: "Result", exact: true }).click();
    const spans = "/result/contents/0/fields/RemittanceAddress/spans";
    await expand(page, ["/result", "/result/contents", "/result/contents/0", "/result/contents/0/fields",
        "/result/contents/0/fields/RemittanceAddress", spans, `${spans}/0`]);
    const entry = page.locator(`[data-json-path="${spans}/0"]`);
    const popup = page.getByRole("tooltip", { name: "Span preview", exact: true });
    const tab = page.getByRole("tab", { name: "Result", exact: true });
    await tab.focus();
    await entry.scrollIntoViewIfNeeded();
    await tab.hover();
    await entry.locator(":scope > .cu-json-span-trigger").hover();
    await expect(popup).toHaveText("123 Remit St");
    await expectPreviewClearOfSpan(entry, popup, "right");
    await entry.locator('[data-json-path$="/length"] .cu-json-number').hover();
    await expect(popup).toBeVisible();
    await popup.hover();
    await expect(popup).toBeVisible();
    await tab.hover();
    await expect(popup).toHaveCount(0);

    await page.setViewportSize({ width: 900, height: 1000 });
    await entry.evaluate(element => {
        const viewport = element.closest(".cu-rich-result-scroll");
        const length = element.querySelector('[data-json-path$="/length"]');
        if (!viewport || !length) throw new Error("The span or its JSON viewport is unavailable.");
        viewport.scrollTop += length.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom + 4;
    });
    await entry.locator(":scope > .cu-json-span-trigger").hover();
    await expect(popup).toHaveText("123 Remit St");
    await expectPreviewClearOfSpan(entry, popup, "above");
});

test("the AmountDue span preview sits to the right of either expanded heading and leaves following rows visible", async ({ page }) => {
    await page.goto("/?sample=labels");
    await ready(page);
    const tab = page.getByRole("tab", { name: "Result", exact: true });
    await tab.click();
    const field = "/result/contents/0/fields/AmountDue";
    const amount = `${field}/valueObject/Amount`;
    const spans = `${amount}/spans`;
    await expand(page, ["/result", "/result/contents", "/result/contents/0", "/result/contents/0/fields",
        field, `${field}/valueObject`, amount, spans, `${spans}/0`]);
    const entry = page.locator(`[data-json-path="${spans}/0"]`);
    const list = page.locator(`[data-json-path="${spans}"]`);
    const popup = page.getByRole("tooltip", { name: "Span preview", exact: true });
    await tab.focus();
    await list.evaluate(element => element.scrollIntoView({ block: "center" }));
    for (const heading of [list, entry]) {
        await tab.hover();
        await heading.locator(":scope > .cu-json-span-trigger").hover();
        await expect(popup).toHaveText("610.00");
        await expectPreviewClearOfSpan(entry, popup, "right");
        const following = page.locator(`[data-json-path="${amount}/confidence"], [data-json-path="${amount}/source"]`);
        await expect(following).toHaveCount(2);
        await expect.poll(async () => {
            const bounds = await popup.boundingBox();
            const tops = await following.evaluateAll(rows => rows.map(row => row.getBoundingClientRect().top));
            return Boolean(bounds && bounds.y + bounds.height < Math.min(...tops));
        }).toBe(true);
    }
});

test("Result keeps expansion, collection pages and scroll across tabs/content changes, then resets on replacement", async ({ page }) => {
    const value = { apiVersion: "2025-11-01", contents: [document(), document("Second content")],
        diagnostic: { entries: Array.from({ length: 250 }, (_, index) => ({ value: `node-${index}` })) } };
    await upload(page, value);
    await expand(page, ["/diagnostic", "/diagnostic/entries"]);
    await page.getByRole("button", { name: "Next JSON entries at /diagnostic/entries page", exact: true }).click();
    await expand(page, ["/diagnostic/entries/100"]);
    const scroll = page.getByRole("tree", { name: "Original Analyze result JSON", exact: true }).locator("..");
    const position = await scroll.evaluate(element => {
        element.scrollTop = Math.min(320, element.scrollHeight - element.clientHeight);
        return element.scrollTop;
    });
    expect(position).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Fields", exact: true }).click();
    await page.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(page.locator('[data-json-path="/diagnostic/entries/100"] > .cu-json-toggle')).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-json-path="/diagnostic/entries/0"]')).toHaveCount(0);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(position);
    await page.getByRole("combobox", { name: "Result content", exact: true }).selectOption("1");
    await expect(page.locator('[data-json-path="/diagnostic/entries/100"] > .cu-json-toggle')).toHaveAttribute("aria-expanded", "true");
    expect(await page.getByRole("treeitem").count()).toBeLessThan(120);
    await upload(page, { ...value, diagnostic: { entries: ["replacement"] } }, "replacement.result.json");
    await expect(page.locator('[data-json-path="/diagnostic"] > .cu-json-toggle')).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator('[data-json-path="/diagnostic/entries/100"]')).toHaveCount(0);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(0);
});

test("full-text match arrows frame the count and do not select the body", async ({ page }) => {
    const raw = "First needle, second needle. " + "padding ".repeat(600);
    await upload(page, { apiVersion: "2025-11-01", contents: [document(raw)] });
    await expand(page, ["/contents", "/contents/0"]);
    await page.getByRole("button", { name: "View full text for /contents/0/markdown", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "markdown", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    const status = dialog.getByRole("status", { name: "Full text search results", exact: true });
    const previous = dialog.getByRole("button", { name: "Previous text match", exact: true });
    const next = dialog.getByRole("button", { name: "Next text match", exact: true });
    await dialog.getByRole("searchbox", { name: "Search full text", exact: true }).fill("needle");
    await expect(status).toHaveText("1 / 2");
    for (const [arrow, count] of [[next, "2 / 2"], [previous, "1 / 2"]] as const) {
        await text.locator("[data-json-search-active]").click();
        await expect(text).toBeFocused();
        await arrow.click({ modifiers: ["Shift"] });
        await expect(status).toHaveText(count);
        await expect(arrow).toBeFocused();
        expect(await text.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe("");
    }
    const [before, count, after] = await Promise.all([previous.boundingBox(), status.boundingBox(), next.boundingBox()]);
    if (!before || !count || !after) throw new Error("The full-text navigation is not visible.");
    expect(before.x + before.width).toBeLessThan(count.x);
    expect(count.x + count.width).toBeLessThan(after.x);
});

test("full-text search reaches late and cross-fragment matches, preserves escapes/copy and keeps a bounded viewport", async ({ page }) => {
    const raw = "x".repeat(4_093) + "Needle " + String.raw`\n` + "\n<b>Needle</b>\n" +
        "padding ".repeat(12_000) + "NEEDLE_TAIL [a+b]";
    await upload(page, { apiVersion: "2025-11-01", contents: [document(raw)] });
    await expand(page, ["/contents", "/contents/0"]);
    const trigger = page.getByRole("button", { name: "View full text for /contents/0/markdown", exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "markdown", exact: true });
    const input = dialog.getByRole("searchbox", { name: "Search full text", exact: true });
    const status = dialog.getByRole("status", { name: "Full text search results", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    await text.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
    await expect(input).toBeFocused();
    await input.fill("needle");
    await expect(status).toHaveText("1 / 3");
    await expect.poll(async () => (await text.locator("[data-json-search-active]").allTextContents()).join("")).toBe("Needle");
    await input.press("Enter");
    await expect(status).toHaveText("2 / 3");
    await input.press("Enter");
    await expect(status).toHaveText("3 / 3");
    await visibleMatch(text);
    expect(await text.locator("pre").count()).toBeLessThan(8);
    await input.press("Enter");
    await expect(status).toHaveText("1 / 3");
    await input.press("Shift+Enter");
    await expect(status).toHaveText("3 / 3");
    await visibleMatch(text);
    await input.fill("[a+b]");
    await expect(status).toHaveText("1 / 1");
    await visibleMatch(text);
    await input.fill(String.raw`\n`);
    const escapes = JSON.stringify(raw).split(String.raw`\n`).length - 1;
    await expect(status).toHaveText(`1 / ${escapes}`);
    await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
            writeText: (value: string): Promise<void> => { Reflect.set(globalThis, "__searchCopiedText", value); return Promise.resolve(); },
        } });
    });
    await dialog.getByRole("button", { name: "Copy full text", exact: true }).click();
    expect(await page.evaluate(() => {
        const value: unknown = Reflect.get(globalThis, "__searchCopiedText");
        return typeof value === "string" ? value : null;
    })).toBe(raw);
    await input.fill("not-present");
    await expect(status).toHaveText("No matches");
    await expect(dialog.getByRole("button", { name: "Next text match", exact: true })).toBeDisabled();
    await input.fill("");
    await expect(text.locator(".cu-json-find-match")).toHaveCount(0);
    await input.fill("needle");
    await expect(status).toHaveText("1 / 3");
    await input.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
});

test("dense full-text matches stay bounded and a replacement query reveals a Unicode boundary match", async ({ page }) => {
    const count = 4_096 * 147 - 2;
    const raw = "a".repeat(count) + "😀END";
    await upload(page, { apiVersion: "2025-11-01", contents: [document(raw)] });
    await expand(page, ["/contents", "/contents/0"]);
    await page.getByRole("button", { name: "View full text for /contents/0/markdown", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "markdown", exact: true });
    const input = dialog.getByRole("searchbox", { name: "Search full text", exact: true });
    const status = dialog.getByRole("status", { name: "Full text search results", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    await input.fill("a");
    await expect(status).toHaveText(`1 / ${count.toLocaleString("en-US")}`);
    expect(await text.locator(".cu-json-find-match").count()).toBeLessThan(20);
    await input.fill("aa");
    await input.fill("😀END");
    await expect(status).toHaveText("1 / 1");
    await visibleMatch(text);
    await expect.poll(async () => (await text.locator("[data-json-search-active]").allTextContents()).join("")).toBe("😀END");
    expect(await text.locator("pre").count()).toBeLessThan(8);
});
