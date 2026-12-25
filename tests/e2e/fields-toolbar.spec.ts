import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { loadReviewFixture } from "./uiRedesignFixtures";
import { expandField, openFieldsSettings, ready, setShowConfidence, tabTo } from "./viewerAssertions";
import { standardFontPdf } from "./pdfFixtures";

test.use({ reducedMotion: "reduce" });

test("page and field navigation have native tooltips and cycle at their boundaries without navigating on hover", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const previousPage = page.getByRole("button", { name: "Previous page", exact: true });
    const nextPage = page.getByRole("button", { name: "Next page", exact: true });
    const previousField = page.getByRole("button", { name: "Previous field", exact: true });
    const nextField = page.getByRole("button", { name: "Next field", exact: true });
    const pageNumber = page.getByRole("textbox", { name: "Page number", exact: true });
    const position = page.locator(".cu-field-navigation > span");
    for (const [button, title] of [
        [previousPage, "Previous page (last page)"], [nextPage, "Next page"],
        [previousField, "Previous field"], [nextField, "Next field"],
    ] as const) {
        await button.hover();
        await expect(button).toHaveAttribute("title", title);
        await expect(pageNumber).toHaveValue("1");
        await expect(position).toHaveText("— / 73 fields");
    }
    await expect(previousPage).toBeEnabled();
    await nextPage.click();
    await ready(page);
    await expect(pageNumber).toHaveValue("2");
    await expect(previousPage).toBeEnabled();
    await expect(previousPage).toHaveAttribute("title", "Previous page");
    await expect(nextPage).toHaveAttribute("title", "Next page");
    await pageNumber.fill("4");
    await pageNumber.press("Enter");
    await ready(page);
    await expect(nextPage).toBeEnabled();
    await expect(nextPage).toHaveAttribute("title", "Next page (first page)");
    await nextPage.press("Enter");
    await ready(page);
    await expect(pageNumber).toHaveValue("1");
    await expect(nextPage).toBeFocused();
    await previousPage.click();
    await ready(page);
    await expect(pageNumber).toHaveValue("4");
    await expect(previousPage).toBeFocused();
    await previousField.click();
    await expect(position).toHaveText("73 / 73 fields");
    await expect(previousField).toHaveAttribute("title", "Previous field");
    await nextField.click();
    await expect(position).toHaveText("1 / 73 fields");
    await expect(nextField).toHaveAttribute("title", "Next field");
    await page.getByRole("searchbox", { name: "Search fields or values", exact: true }).fill("no-matching-field-1793865297562");
    for (const button of [previousField, nextField]) {
        await expect(button).toBeDisabled();
        await button.hover();
        await expect(button).toHaveAttribute("title", "No matching fields");
    }
    await expect(position).toHaveText("— / 0 fields");
});

test("source first/last page cycling preserves the selected field and manual zoom", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const invoice = page.getByRole("button", { name: "InvoiceId", exact: true });
    await invoice.click();
    const position = page.locator(".cu-field-navigation > span");
    const selectedPosition = await position.innerText();
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    await zoom.selectOption("150");
    await ready(page);
    const pageNumber = page.getByRole("textbox", { name: "Page number", exact: true });
    for (let cycle = 0; cycle < 2; cycle++) {
        await page.getByRole("button", { name: "Previous page", exact: true }).click();
        await ready(page);
        await expect(pageNumber).toHaveValue("4");
        await expect(invoice).toHaveAttribute("aria-pressed", "true");
        await expect(position).toHaveText(selectedPosition);
        await expect(zoom).toHaveValue("150");
        await page.getByRole("button", { name: "Next page", exact: true }).click();
        await ready(page);
        await expect(pageNumber).toHaveValue("1");
        await expect(invoice).toHaveAttribute("aria-pressed", "true");
        await expect(position).toHaveText(selectedPosition);
        await expect(zoom).toHaveValue("150");
    }
});

test("a real single-page PDF keeps page arrows disabled and rejects out-of-range input", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    await page.getByLabel("Choose saved Analyze JSON").setInputFiles({
        name: "single-page-navigation.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 400 / 72, height: 200 / 72 }],
            fields: { Single: { type: "string", valueString: "Single page" } },
        }] })),
    });
    await expect(page.getByRole("button", { name: "Single", exact: true })).toBeVisible();
    await page.getByLabel("Choose source file").setInputFiles({
        name: "single-page.pdf", mimeType: "application/pdf", buffer: standardFontPdf(),
    });
    await ready(page);
    for (const name of ["Previous page", "Next page"]) {
        const button = page.getByRole("button", { name, exact: true });
        await expect(button).toBeDisabled();
        await expect(button).toHaveAttribute("title", "Single-page document");
    }
    const pageNumber = page.getByRole("textbox", { name: "Page number", exact: true });
    await expect(pageNumber).toHaveValue("1");
    await expect(page.locator(".cu-page-controls > span")).toHaveText("/ 1");
    for (const value of ["0", "2"]) {
        await pageNumber.fill(value);
        await pageNumber.press("Enter");
        await expect(page.getByRole("alert")).toHaveText("Enter an existing page number.");
    }
    await pageNumber.fill("1");
    await pageNumber.press("Enter");
    await ready(page);
    await expect(page.getByRole("alert")).toHaveCount(0);
});

test("right-hand tabs and Fields table start against the pane divider", async ({ page }) => {
    await page.setViewportSize({ width: 1030, height: 850 });
    for (const sample of ["/", "/?sample=labels"]) {
        await page.goto(sample);
        await ready(page);
        const results = page.getByRole("region", { name: "Extraction results", exact: true });
        const [divider, tabs, table] = await Promise.all([
            page.getByRole("separator", { name: "Source and results width", exact: true }).boundingBox(),
            results.getByRole("tablist", { name: "Result views", exact: true }).boundingBox(),
            results.getByRole("treegrid").boundingBox(),
        ]);
        if (!divider || !tabs || !table) throw new Error("The divider, result tabs, or Fields table is not laid out.");
        const edge = divider.x + divider.width;
        expect(Math.abs(tabs.x - edge)).toBeLessThanOrEqual(1);
        expect(Math.abs(table.x - edge)).toBeLessThanOrEqual(1);
    }
});

for (const viewport of [{ width: 1030, height: 540 }, { width: 1440, height: 1000 }, { width: 1800, height: 1000 }]) {
    test(`Fields controls occupy one symmetric bottom toolbar at ${viewport.width}px`, async ({ page }) => {
        page.on("pageerror", error => { throw error; });
        await page.setViewportSize(viewport);
        await page.goto("/");
        await ready(page);
        const toolbar = page.getByRole("group", { name: "Fields toolbar", exact: true });
        await expect(toolbar).toHaveCount(1);
        await expect(toolbar).toHaveCSS("height", "44px");
        await expect(toolbar.getByRole("searchbox", { name: "Search fields or values", exact: true }))
            .toHaveAttribute("placeholder", "Search field names or values...");
        await expect(toolbar.locator(".cu-search-box")).toHaveAttribute("title", "Search field names or values");
        await expect(page.locator(".cu-fields-controls, .cu-layout-switch, .cu-review-toolbar")).toHaveCount(0);
        await expect(page.getByRole("switch", { name: "Hide missing fields", exact: true })).toHaveCount(0);
        await expect(toolbar.getByRole("button", { name: "Reset Field Order", exact: true })).toHaveCount(0);
        await expect(toolbar.locator(".cu-fields-toolbar-actions > button")).toHaveCount(1);
        const position = toolbar.locator(".cu-field-navigation > span");
        await expect(position).toHaveText("— / 73 fields");
        expect(await position.evaluate(element => ({
            previous: element.previousElementSibling?.getAttribute("aria-label"),
            next: element.nextElementSibling?.getAttribute("aria-label"),
        }))).toEqual({ previous: "Previous field", next: "Next field" });
        const bounds = await toolbar.boundingBox(), left = await page.getByRole("group", {
            name: "Source document toolbar", exact: true,
        }).boundingBox();
        if (!bounds || !left) throw new Error("Both bottom toolbars must be laid out.");
        expect(bounds.height).toBe(left.height);
        expect(Math.abs(bounds.y - left.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(bounds.y + bounds.height - viewport.height)).toBeLessThanOrEqual(1);
        await expect(page.locator(".prototype-footer")).toHaveCount(0);
        const metrics = await toolbar.evaluate(element => {
            const pane = element.closest(".cu-fields-pane")!.getBoundingClientRect();
            const bar = element.getBoundingClientRect();
            const search = element.querySelector(".cu-search-box")!.getBoundingClientRect();
            const nav = element.querySelector(".cu-field-navigation")!.getBoundingClientRect();
            const actions = element.querySelector(".cu-fields-toolbar-actions")!.getBoundingClientRect();
            return { centerError: Math.abs((nav.left + nav.right - pane.left - pane.right) / 2),
                leftGap: nav.left - search.right, rightGap: actions.left - nav.right,
                overflow: element.scrollWidth - element.clientWidth,
                controls: [...element.querySelectorAll("button, input")].map(control => {
                    const box = control.getBoundingClientRect();
                    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                    return { width: box.width, height: box.height,
                        inside: box.left >= bar.left && box.right <= bar.right && box.top >= bar.top && box.bottom <= bar.bottom,
                        hit: hit === control || control.contains(hit) };
                }) };
        });
        expect(metrics.centerError).toBeLessThanOrEqual(1);
        expect(metrics.leftGap).toBeGreaterThanOrEqual(4);
        expect(metrics.rightGap).toBeGreaterThanOrEqual(4);
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        for (const control of metrics.controls) {
            expect(control.width).toBeGreaterThanOrEqual(24);
            expect(control.height).toBeGreaterThanOrEqual(24);
            expect(control.inside).toBe(true);
            expect(control.hit).toBe(true);
        }
        const trigger = toolbar.getByRole("button", { name: "Fields settings", exact: true });
        await trigger.click();
        const panel = page.getByRole("dialog", { name: "Fields settings", exact: true });
        await expect(panel.getByRole("switch", { name: "Show Confidence", exact: true })).toBeFocused();
        await expect(panel.getByRole("switch")).toHaveCount(2);
        await expect(panel.getByRole("button")).toHaveCount(4);
        const customized = panel.getByRole("switch", { name: "Use Customized Field Order", exact: true });
        const reset = panel.getByRole("button", { name: "Reset Field Order", exact: true });
        await expect(reset).toBeEnabled();
        await page.keyboard.press("Tab");
        await expect(customized).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(reset).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(customized).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(panel.getByRole("switch", { name: "Show Confidence", exact: true })).toBeFocused();
        await expect(panel.getByRole("button", { name: /Low confidence/ })).toHaveCount(0);
        await expect(panel.locator("p")).toHaveCount(0);
        await expect(panel).not.toContainText("Preferences stay in this browser.");
        const popup = await panel.boundingBox(), pane = await page.locator(".cu-fields-pane").boundingBox();
        if (!popup || !pane) throw new Error("The Fields settings panel is missing.");
        expect(popup.y).toBeGreaterThanOrEqual(pane.y);
        expect(popup.y + popup.height).toBeLessThanOrEqual(bounds.y - 7);
        expect(popup.x).toBeGreaterThanOrEqual(pane.x);
        expect(popup.x + popup.width).toBeLessThanOrEqual(pane.x + pane.width);
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await expect(trigger).toBeFocused();
    });
}

test("Show Confidence text, row space and switch use native toggling without dismissing Settings", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const panel = await openFieldsSettings(page);
    const checkbox = panel.getByRole("switch", { name: "Show Confidence", exact: true });
    const close = panel.getByRole("button", { name: "Close fields settings", exact: true });
    await expect(checkbox).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(close).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(checkbox).toBeFocused();
    const label = panel.locator("label.cu-confidence-toggle");
    const box = await label.boundingBox();
    if (!box) throw new Error("The Confidence label is missing.");
    await label.click({ position: { x: 45, y: box.height / 2 } });
    await expect(panel).toBeVisible();
    await expect(checkbox).toBeChecked();
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toBeVisible();
    await label.click({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(panel).toBeVisible();
    await expect(checkbox).not.toBeChecked();
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toHaveCount(0);
    await checkbox.click();
    await expect(panel).toBeVisible();
    await expect(checkbox).toBeChecked();
    await checkbox.press("Space");
    await expect(panel).toBeVisible();
    await expect(checkbox).not.toBeChecked();
    const search = page.getByRole("searchbox", { name: "Search fields or values", exact: true });
    await search.click();
    await expect(panel).toHaveCount(0);
    await expect(search).toBeFocused();
});

test("Fields Settings uses the shared compact switch and actionable full-width rows", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    await page.getByRole("button", { name: "Highlighting legend", exact: true }).click();
    const legendTrack = await page.getByRole("dialog", { name: "Legend", exact: true }).locator(".cu-switch-track").first().boundingBox();
    if (!legendTrack) throw new Error("The reference Legend switch is unavailable.");
    const panel = await openFieldsSettings(page);
    const confidence = panel.getByRole("switch", { name: "Show Confidence", exact: true });
    const label = panel.locator(".cu-confidence-toggle");
    const track = await label.locator(".cu-switch-track").boundingBox(), hit = await confidence.boundingBox();
    const caption = await label.getByText("Show Confidence", { exact: true }).boundingBox();
    if (!track || !hit || !caption) throw new Error("The Confidence label or switch is unavailable.");
    expect(track.width).toBe(legendTrack.width);
    expect(track.height).toBe(legendTrack.height);
    expect(hit.width).toBe(35);
    expect(hit.height).toBe(28);
    expect(hit.x).toBeGreaterThan(caption.x + caption.width);
    expect(Math.abs(track.x + track.width / 2 - hit.x - hit.width / 2)).toBeLessThanOrEqual(1);
    const actions = panel.locator(".cu-fields-settings-actions");
    const actionBounds = await actions.boundingBox();
    if (!actionBounds) throw new Error("The Settings action rows are unavailable.");
    const names = ["Reset Field Order", "Collapse all object fields", "Expand all object values"];
    for (const name of names) {
        const button = actions.getByRole("button", { name, exact: true });
        const box = await button.boundingBox();
        if (!box) throw new Error(`The ${name} action is unavailable.`);
        expect(box.width).toBe(actionBounds.width);
        await button.hover({ position: { x: box.width - 8, y: box.height / 2 } });
        await expect(button).toHaveCSS("background-color", "rgb(237, 243, 249)");
        await panel.getByRole("heading", { name: "Settings", exact: true }).hover();
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    await expect(page.getByRole("button", { name: "AmountDue", exact: true })).toHaveAttribute("aria-expanded", "false");
    await confidence.focus();
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("switch", { name: "Use Customized Field Order", exact: true })).toBeFocused();
    for (const name of names) {
        await page.keyboard.press("Tab");
        const button = actions.getByRole("button", { name, exact: true });
        await expect(button).toBeFocused();
        await expect(button).toHaveCSS("background-color", "rgb(237, 243, 249)");
    }
    await panel.getByRole("button", { name: "Close fields settings", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search fields or values", exact: true }).fill("610");
    const filtered = await openFieldsSettings(page);
    for (const name of names.slice(1)) {
        const button = filtered.getByRole("button", { name, exact: true });
        await expect(button).toBeDisabled();
        await button.hover();
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
});

test("Show Confidence controls the third column without changing source, selection or saved order", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const invoice = page.getByRole("button", { name: "InvoiceId", exact: true });
    await invoice.click();
    const canvas = page.getByTestId("source-canvas");
    const pixels = await canvas.evaluate(element => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error("Expected a source canvas.");
        return element.toDataURL();
    });

    const sourceFrame = await page.getByTestId("rendered-page").boundingBox();
    const rows = await page.locator(".cu-fields-table > tbody > tr[data-field-depth='0']").evaluateAll(elements =>
        elements.map(element => element.getAttribute("data-field-id")));
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toHaveCount(0);
    await setShowConfidence(page, true);
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toBeVisible();
    await expect(page.locator('[data-field-id="/contents/0/fields/CountryRegion"] .cu-confidence')).toHaveText("N/A");
    await expect(invoice).toHaveAttribute("aria-pressed", "true");
    expect(await page.getByTestId("rendered-page").boundingBox()).toEqual(sourceFrame);
    expect(await canvas.evaluate(element => {
        if (!(element instanceof HTMLCanvasElement)) throw new Error("Expected a source canvas.");
        return element.toDataURL();
    })).toBe(pixels);
    expect(await page.locator(".cu-fields-table > tbody > tr[data-field-depth='0']").evaluateAll(elements =>
        elements.map(element => element.getAttribute("data-field-id")))).toEqual(rows);
    await page.reload();
    await ready(page);
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toBeVisible();
    await setShowConfidence(page, false);
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toHaveCount(0);
});

test("bottom search and field navigation preserve actual field values without a score filter", async ({ page }) => {
    await loadReviewFixture(page);
    const search = page.getByRole("searchbox", { name: "Search fields or values", exact: true });
    const count = page.locator(".cu-field-navigation > span");
    const initial = (await count.innerText()).match(/^— \/ (\d+) fields$/);
    if (!initial?.[1]) throw new Error("The unfiltered field total is inconsistent.");
    const total = initial[1];
    const missing = page.getByRole("button", { name: "Missing", exact: true });
    await search.fill("Missing");
    await expect(missing).toBeVisible();
    await expect(count).toHaveText("— / 1 fields");
    await search.fill("INV-100");
    await expect(count).toHaveText("— / 1 fields");
    await page.getByRole("button", { name: "Next field", exact: true }).click();
    await expect(count).toHaveText("1 / 1 fields");
    await expect(page.getByRole("button", { name: "InvoiceId", exact: true })).toHaveAttribute("aria-pressed", "true");
    await search.fill("no such field value");
    await expect(page.getByRole("heading", { name: "No matching fields", exact: true })).toBeVisible();
    await expect(count).toHaveText("— / 0 fields");
    await expect(page.getByRole("button", { name: "Next field", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(missing).toBeVisible();
    await setShowConfidence(page, true);
    await expect(count).toHaveText(`1 / ${total} fields`);
    await expect(missing).toBeVisible();
});

const orderedResult = {
    apiVersion: "2025-11-01", analyzerId: "field-position-navigation",
    contents: [{
        kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
        fields: {
            Alpha: { type: "string", valueString: "alpha" },
            Group: { type: "object", valueObject: {
                A: { type: "string", valueString: "group-a" },
                B: { type: "string", valueString: "group-b" },
            } },
            Beta: { type: "string", valueString: "beta" },
            Rows: { type: "array", valueArray: [
                { type: "object", valueObject: {
                    B: { type: "string", valueString: "row1-b" }, A: { type: "string", valueString: "row1-a" },
                } },
                { type: "object", valueObject: {
                    A: { type: "string", valueString: "row2-a" }, B: { type: "string", valueString: "row2-b" },
                    C: { type: "string", valueString: "row2-c" },
                } },
            ] },
            Last: { type: "string", valueString: "last" },
        },
    }],
};

for (const mode of ["unlabeled", "reference", "comparison"] as const) {
    test(`manual object expansion is saved and restored independently of arrays and order in ${mode} Fields`, async ({ page }) => {
        const fields = {
            Parent: { type: "object", valueObject: {
                Nested: { type: "object", valueObject: { Note: { type: "string", valueString: "Nested note" } } },
            } },
            Other: { type: "object", valueObject: { Value: { type: "string", valueString: "Other value" } } },
            Rows: orderedResult.contents[0]!.fields.Rows,
        };
        const open = async () => {
            await page.goto("/");
            await ready(page);
            await page.getByLabel("Choose source file", { exact: true })
                .setInputFiles(resolve("tests", "fixtures", "labels", "invoice.pdf"));
            await ready(page);
            if (mode !== "unlabeled") await page.getByLabel("Choose local label JSON", { exact: true }).setInputFiles({
                name: "saved-expansion.pdf.labels.json", mimeType: "application/json",
                buffer: Buffer.from(JSON.stringify({ fieldLabels: fields })),
            });
            if (mode !== "reference") await page.getByLabel("Choose saved Analyze JSON", { exact: true }).setInputFiles({
                name: "saved-expansion.pdf.result.json", mimeType: "application/json",
                buffer: Buffer.from(JSON.stringify({ ...orderedResult, analyzerId: "saved-object-expansion",
                    contents: [{ ...orderedResult.contents[0], fields }] })),
            });
            if (mode === "comparison") await expect(page.getByRole("columnheader", { name: "Extracted Value", exact: true })).toBeVisible();
        };
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const roots = page.locator('.cu-fields-table > tbody > tr[aria-level="1"] .cu-field-name');
        const saved = () => page.evaluate(() => Object.keys(localStorage)
            .filter(key => key.startsWith("cu-viewer:review:v1:")).map((key): unknown => {
                const text = localStorage.getItem(key);
                if (text === null) throw new Error("Missing browser preference record.");
                return JSON.parse(text);
            }));
        await open();
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "false");
        const search = page.getByRole("searchbox");
        await search.fill("Nested");
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "true");
        expect(await saved()).toEqual([]);
        await search.fill("");
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "false");
        await button("Other").press("Alt+ArrowUp");
        await expect(roots).toHaveText(["Other", "Parent", "Rows"]);
        await button("Expand Parent").click();
        await button("Expand Nested").click();
        await button("Collapse Parent").click();
        await button("Collapse Rows").click();
        expect(await saved()).toEqual([expect.objectContaining({ order: { $root: ["/Other", "/Parent", "/Rows"] },
            objectExpansion: { "/Parent": false, "/Parent/Nested": true } })]);

        await open();
        await expect(roots).toHaveText(["Other", "Parent", "Rows"]);
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "false");
        await expect(button("Rows")).toHaveAttribute("aria-expanded", "true");
        await button("Expand Parent").click();
        await expect(button("Nested")).toHaveAttribute("aria-expanded", "true");
        const settings = await openFieldsSettings(page);
        const customized = settings.getByRole("switch", { name: "Use Customized Field Order", exact: true });
        await expect(customized).toBeChecked();
        await customized.press("Space");
        await expect(roots).toHaveText(["Parent", "Other", "Rows"]);
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "false");
        await expect(settings.getByRole("button", { name: "Reset Field Order", exact: true })).toBeDisabled();
        await customized.press("Space");
        await expect(roots).toHaveText(["Other", "Parent", "Rows"]);
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "true");
        await expect(button("Nested")).toHaveAttribute("aria-expanded", "true");
        await settings.getByRole("button", { name: "Reset Field Order", exact: true }).click();
        await expect(roots).toHaveText(["Parent", "Other", "Rows"]);
        expect(await saved()).toEqual([expect.objectContaining({ order: {},
            objectExpansion: { "/Parent": true, "/Parent/Nested": true } })]);
        await settings.getByRole("button", { name: "Expand all object values", exact: true }).click();

        await open();
        await expect(button("Other")).toHaveAttribute("aria-expanded", "true");
        await expect(button("Nested")).toHaveAttribute("aria-expanded", "true");
        const reopened = await openFieldsSettings(page);
        await reopened.getByRole("button", { name: "Collapse all object fields", exact: true }).click();
        await expect(button("Other")).toHaveAttribute("aria-expanded", "false");
        expect(await saved()).toEqual([expect.objectContaining({
            objectExpansion: { "/Parent": false, "/Parent/Nested": false, "/Other": false } })]);
        await open();
        await expect(button("Parent")).toHaveAttribute("aria-expanded", "false");
        await expect(button("Other")).toHaveAttribute("aria-expanded", "false");
        await button("Expand Parent").click();
        await expect(button("Nested")).toHaveAttribute("aria-expanded", "false");
    });
}

for (const mode of ["unlabeled", "reference", "comparison"] as const) {
    test(`visible navigation preserves collapsed objects and manual expansion in ${mode} mode`, async ({ page }) => {
        const labelled = {
            AmountDue: { type: "object", valueObject: {
                Amount: { type: "number", valueNumber: 610 }, CurrencyCode: { type: "string", valueString: "USD" },
            } },
            TotalAmount: { type: "object", valueObject: {
                Amount: { type: "number", valueNumber: 110 }, CurrencyCode: { type: "string", valueString: "USD" },
            } },
            DueDate: { type: "string", valueString: "2019-12-15" },
            Other: { type: "string", valueString: "Other" },
        };
        const extracted = { ...labelled, TotalAmount: { ...labelled.TotalAmount, valueObject: {
            ...labelled.TotalAmount.valueObject, Extra: { type: "string", valueString: "Extra" },
        } } };
        await page.goto("/");
        await ready(page);
        await page.getByLabel("Choose source file", { exact: true })
            .setInputFiles(resolve("tests", "fixtures", "labels", "invoice.pdf"));
        await ready(page);
        if (mode !== "unlabeled") await page.getByLabel("Choose local label JSON", { exact: true }).setInputFiles({
            name: "visible-navigation.pdf.labels.json", mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify({ fieldLabels: labelled })),
        });
        if (mode !== "reference") await page.getByLabel("Choose saved Analyze JSON", { exact: true }).setInputFiles({
            name: "visible-navigation.pdf.result.json", mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify({ apiVersion: "2025-11-01", contents: [{
                kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }], fields: extracted,
            }] })),
        });
        const due = page.getByRole("button", { name: "DueDate", exact: true });
        const total = page.getByRole("button", { name: "TotalAmount", exact: true });
        const amountDue = page.getByRole("button", { name: "AmountDue", exact: true });
        await expect(due).toBeVisible();
        if (mode === "comparison") await expect(page.getByRole("columnheader", { name: "Extracted Value", exact: true })).toBeVisible();
        await due.focus();
        await due.press("Alt+ArrowUp");
        await due.press("Alt+ArrowUp");
        await total.focus();
        await total.press("Alt+ArrowUp");
        const roots = page.locator('.cu-fields-table > tbody > tr[aria-level="1"]');
        await expect.poll(() => roots.locator(".cu-field-name").allTextContents())
            .toEqual(["DueDate", "TotalAmount", "AmountDue", "Other"]);
        const row = (name: string) => roots.filter({ has: page.getByRole("button", { name, exact: true }) });
        const position = page.locator(".cu-field-navigation > span");
        const expectPosition = async (index: number, count: number) =>
            expect(position).toHaveText(`${index} / ${count}${mode === "reference" ? "" : " fields"}`);
        const preferences = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
        const beforeNavigation = await preferences();
        await due.click();
        await due.press("ArrowDown");
        await expect(total).toHaveAttribute("aria-expanded", "false");
        await expect(row("TotalAmount")).toHaveClass(/is-selected/);
        await expectPosition(2, 4);
        await page.getByRole("button", { name: "Next field", exact: true }).click();
        await expect(amountDue).toHaveAttribute("aria-expanded", "false");
        await expect(row("AmountDue")).toHaveClass(/is-selected/);
        await expectPosition(3, 4);
        await amountDue.press("ArrowUp");
        await expect(row("TotalAmount")).toHaveClass(/is-selected/);
        await expect(total).toHaveAttribute("aria-expanded", "false");
        await expectPosition(2, 4);
        expect(await preferences()).toBe(beforeNavigation);

        const expandTotal = page.getByRole("button", { name: "Expand TotalAmount", exact: true });
        const collapseTotal = page.getByRole("button", { name: "Collapse TotalAmount", exact: true });
        const expandedCount = mode === "reference" ? 6 : 7;
        await expandTotal.click();
        await expect(collapseTotal).toBeFocused();
        await expectPosition(2, expandedCount);
        const afterExpand = await preferences();
        await page.keyboard.press("ArrowUp");
        await expect(due).toHaveAttribute("aria-pressed", "true");
        await expectPosition(1, expandedCount);
        await expect(total).toHaveAttribute("aria-expanded", "true");
        await page.keyboard.press("ArrowDown");
        await expectPosition(2, expandedCount);
        await collapseTotal.press("Space");
        await expectPosition(2, 4);
        await expandTotal.click();
        await expect(collapseTotal).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(total).toHaveAttribute("aria-expanded", "true");
        await expect(page.getByRole("button", { name: "Amount", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expectPosition(3, expandedCount);
        await page.keyboard.press("ArrowDown");
        await expectPosition(4, expandedCount);
        await expect(total).toHaveAttribute("aria-expanded", "true");
        expect(await preferences()).toBe(afterExpand);
        await page.getByRole("button", { name: mode === "reference" ? "CurrencyCode" : "Extra", exact: true }).click();
        await collapseTotal.click();
        await expect(total).toHaveAttribute("aria-expanded", "false");
        await expect(row("TotalAmount")).toHaveClass(/is-selection-proxy/);
        await expectPosition(2, 4);
        const afterCollapse = await preferences();
        await page.getByRole("button", { name: "Next field", exact: true }).click();
        await expect(row("AmountDue")).toHaveClass(/is-selected/);
        await expect(amountDue).toHaveAttribute("aria-expanded", "false");
        await expect(total).toHaveAttribute("aria-expanded", "false");
        await expectPosition(3, 4);
        expect(await preferences()).toBe(afterCollapse);

        const search = page.getByRole("searchbox");
        await search.fill("TotalAmount");
        const afterSearch = await preferences();
        await expect(total).toHaveAttribute("aria-expanded", "true");
        await page.getByRole("button", { name: "Next field", exact: true }).click();
        await expectPosition(1, expandedCount - 3);
        await total.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        if (mode !== "reference") await page.keyboard.press("ArrowDown");
        await expectPosition(expandedCount - 3, expandedCount - 3);
        await search.fill("");
        await expect(total).toHaveAttribute("aria-expanded", "false");
        await expect(row("TotalAmount")).toHaveClass(/is-selection-proxy/);
        await expectPosition(2, 4);
        await page.getByRole("button", { name: "Next field", exact: true }).click();
        await expect(row("AmountDue")).toHaveClass(/is-selected/);
        await expectPosition(3, 4);
        expect(await preferences()).toBe(afterSearch);
    });
}

const orderedIds = [
    "/Alpha", "/Group", "/Beta", "/Rows",
    "/Rows/valueArray/0/valueObject/B", "/Rows/valueArray/0/valueObject/A",
    "/Rows/valueArray/1/valueObject/B", "/Rows/valueArray/1/valueObject/A",
    "/Rows/valueArray/1/valueObject/C", "/Last",
].map(id => "/contents/0/fields" + id);

async function loadOrderedFields(page: Parameters<typeof ready>[0]): Promise<void> {
    await page.goto("/");
    await ready(page);
    await page.getByLabel("Choose saved Analyze JSON").setInputFiles({
        name: "ordered-navigation.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(orderedResult)),
    });
    await expect(page.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
}

test("the field toolbar keeps focus during repeated navigation and wraps in both directions", async ({ page }) => {
    await loadOrderedFields(page);
    const position = page.locator(".cu-field-navigation > span");
    const next = page.getByRole("button", { name: "Next field", exact: true });
    const previous = page.getByRole("button", { name: "Previous field", exact: true });
    await expect(position).toHaveText("— / 10 fields");
    await tabTo(page, next);
    for (const [index, id] of orderedIds.entries()) {
        await page.keyboard.press(index === 1 ? "Space" : "Enter");
        await expect(next).toBeFocused();
        await expect(position).toHaveText(`${index + 1} / 10 fields`);
        const group = id.endsWith("/Group") || id.endsWith("/Rows");
        if (group) await expect(page.locator(`.cu-fields-table > tbody > tr[data-field-id="${id}"]`)).toHaveClass(/is-group-selected/);
        else await expect(page.locator(`[data-review-focus="${id}"][aria-pressed="true"]`)).toHaveCount(1);
    }
    await page.keyboard.press("Enter");
    await expect(next).toBeFocused();
    await expect(position).toHaveText("1 / 10 fields");
    await previous.press("Enter");
    await expect(previous).toBeFocused();
    await expect(position).toHaveText("10 / 10 fields");
    await page.keyboard.press("Enter");
    await expect(previous).toBeFocused();
    await expect(position).toHaveText("9 / 10 fields");
    const grid = page.getByRole("table", { name: "Rows values", exact: true });
    await expect(grid.getByRole("columnheader")).toHaveText(["#", "B", "A", "C"]);
    await expect(grid.getByRole("rowheader")).toHaveText(["1", "2"]);
});

test("Fields arrows move by row and column in arrays and leave through the vertical edges", async ({ page }) => {
    await loadOrderedFields(page);
    const alpha = page.getByRole("button", { name: "Alpha", exact: true });
    const alphaValue = page.getByRole("button", { name: "Select value of Alpha", exact: true });
    await alpha.press("ArrowRight");
    await expect(alphaValue).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(alpha).toBeFocused();

    const rows = page.getByRole("button", { name: "Rows", exact: true });
    const grid = page.getByRole("table", { name: "Rows values", exact: true });
    const cell = (row: number, column: string) => grid.getByRole("button", {
        name: `Select value of Rows / Item ${row} / ${column}`, exact: true,
    });
    await rows.press("ArrowDown");
    await expect(cell(1, "B")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cell(1, "A")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cell(1, "A")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(cell(2, "A")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(cell(2, "B")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Select value of Last", exact: true })).toBeFocused();
    await cell(2, "C").press("ArrowUp");
    await expect(rows).toBeFocused();
});

test("real root and nested drags reindex the same selected field and Reset Field Order restores navigation", async ({ page }) => {
    await loadOrderedFields(page);
    await expandField(page, "Group");
    const position = page.locator(".cu-field-navigation > span");
    const selectedId = "/contents/0/fields/Group/valueObject/B";
    const selected = page.locator(`[data-review-focus="${selectedId}"]`);
    await selected.click();
    await expect(position).toHaveText("4 / 12 fields");
    const group = page.locator('.cu-fields-table > tbody > tr[data-field-id="/contents/0/fields/Group"]');
    const alpha = page.locator('.cu-fields-table > tbody > tr[data-field-id="/contents/0/fields/Alpha"]');
    await group.hover();
    await group.getByRole("button", { name: "Reorder Group", exact: true }).dragTo(alpha, {
        targetPosition: { x: 80, y: 4 },
    });
    await expect(page.locator(".cu-fields-table > tbody > tr[data-field-depth='0']").first())
        .toHaveAttribute("data-field-id", "/contents/0/fields/Group");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(position).toHaveText("3 / 12 fields");
    const rowB = page.locator(`.cu-fields-table > tbody > tr[data-field-id="${selectedId}"]`);
    const rowA = page.locator('.cu-fields-table > tbody > tr[data-field-id="/contents/0/fields/Group/valueObject/A"]');
    await rowB.hover();
    await rowB.getByRole("button", { name: "Reorder Group / B", exact: true }).dragTo(rowA, {
        targetPosition: { x: 80, y: 4 },
    });
    await expect(position).toHaveText("2 / 12 fields");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Next field", exact: true }).click();
    await expect(position).toHaveText("3 / 12 fields");
    await expect(page.locator('[data-review-focus="/contents/0/fields/Group/valueObject/A"]')).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Previous field", exact: true }).click();
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    const settings = await openFieldsSettings(page);
    await settings.getByRole("button", { name: "Reset Field Order", exact: true }).click();
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("button", { name: "Reset Field Order", exact: true })).toBeFocused();
    await settings.getByRole("button", { name: "Close fields settings", exact: true }).click();
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(position).toHaveText("4 / 12 fields");
    await page.getByRole("button", { name: "Previous field", exact: true }).click();
    await expect(position).toHaveText("3 / 12 fields");
    await expect(page.locator('[data-review-focus="/contents/0/fields/Group/valueObject/A"]')).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await ready(page);
    await page.getByLabel("Choose saved Analyze JSON").setInputFiles({
        name: "ordered-navigation.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(orderedResult)),
    });
    await expandField(page, "Group");
    await selected.click();
    await expect(position).toHaveText("4 / 12 fields");
});

test("Fields retains a keyboard entry after filtering or collapsing hides the last focused row", async ({ page }) => {
    await loadOrderedFields(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const last = button("Last"), group = button("Group");
    const search = page.getByRole("searchbox", { name: "Search fields or values", exact: true });
    await tabTo(page, button("Alpha"));
    await page.keyboard.press("Enter");
    await search.fill("Last");
    await page.keyboard.press("ArrowUp");
    await expect(search).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(last).toBeFocused();
    await expect(last).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
    await search.clear();
    await expect(button("Alpha")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowUp");
    await expect(last).toBeFocused();

    await group.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    const child = button("Select value of Group / A");
    await expect(child).toBeFocused();
    await (await openFieldsSettings(page)).getByRole("button", { name: "Collapse all object fields", exact: true }).press("Enter");
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(child).toHaveCount(0);
    await page.keyboard.press("Escape");
    await tabTo(page, search);
    await page.keyboard.press("Shift+Tab");
    await expect(group).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(child).toHaveAttribute("aria-pressed", "true");
});

test("search navigation includes visible matching-path groups without persisting temporary expansion", async ({ page }) => {
    await loadOrderedFields(page);
    const position = page.locator(".cu-field-navigation > span");
    const search = page.getByRole("searchbox", { name: "Search fields or values", exact: true });
    await page.getByRole("button", { name: "Last", exact: true }).click();
    await expect(position).toHaveText("10 / 10 fields");
    await search.fill("Group");
    await expect(position).toHaveText("— / 3 fields");
    await search.press("ArrowDown");
    await expect(position).toHaveText("— / 3 fields");
    await expect(position).toHaveAttribute("title", /3 visible fields in this navigation range/);
    await page.getByRole("button", { name: "Next field", exact: true }).click();
    await expect(position).toHaveText("1 / 3 fields");
    await page.getByRole("button", { name: "Group", exact: true }).press("ArrowDown");
    await expect(position).toHaveText("2 / 3 fields");
    await page.keyboard.press("ArrowDown");
    await expect(position).toHaveText("3 / 3 fields");
    await search.fill("");
    await expect(position).toHaveText("2 / 10 fields");
    await expect(page.getByRole("button", { name: "Group", exact: true })).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator('.cu-fields-table > tbody > tr[data-field-id="/contents/0/fields/Group"]')).toHaveClass(/is-selection-proxy/);
    await page.getByRole("button", { name: "Next field", exact: true }).click();
    await expect(position).toHaveText("3 / 10 fields");
    await expect(page.getByRole("button", { name: "Beta", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("group", { name: "Source viewport", exact: true }).press("Escape");
    await expect(position).toHaveText("— / 10 fields");
    await page.getByRole("button", { name: "Previous field", exact: true }).click();
    await expect(position).toHaveText("10 / 10 fields");
    await search.fill("not-an-existing-field");
    await expect(position).toHaveText("— / 0 fields");
    await expect(page.getByRole("button", { name: "Previous field", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Next field", exact: true })).toBeDisabled();
});

test("Settings Reset Field Order restores the input order without resetting Show Confidence", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const roots = page.locator(".cu-fields-table > tbody > tr[data-field-depth='0']");
    const original = await roots.evaluateAll(elements => elements.map(element => element.getAttribute("data-field-id")));
    await setShowConfidence(page, true);
    const invoice = page.getByRole("button", { name: "InvoiceId", exact: true });
    await invoice.focus();
    await invoice.press("Alt+ArrowUp");
    expect(await roots.evaluateAll(elements => elements.map(element => element.getAttribute("data-field-id")))).not.toEqual(original);
    const search = page.getByRole("searchbox", { name: "Search fields or values", exact: true });
    await search.fill("InvoiceId");
    const settings = await openFieldsSettings(page);
    const reset = settings.getByRole("button", { name: "Reset Field Order", exact: true });
    await expect(reset).toBeEnabled();
    await reset.press("Enter");
    await expect(reset).toBeFocused();
    await expect(settings).toBeVisible();
    await expect(search).toHaveValue("InvoiceId");
    await expect(page.getByRole("columnheader", { name: "Confidence", exact: true })).toBeVisible();
    await expect(settings.getByRole("switch", { name: "Show Confidence", exact: true })).toBeChecked();
    await settings.getByRole("button", { name: "Close fields settings", exact: true }).click();
    await expect(page.getByRole("button", { name: "Fields settings", exact: true })).toBeFocused();
    await search.fill("");
    expect(await roots.evaluateAll(elements => elements.map(element => element.getAttribute("data-field-id")))).toEqual(original);
});

for (const [mode, url] of [["unlabeled", "/"], ["comparison", "/?sample=labels"]] as const) {
    test(`custom field order switch previews JSON and restores saved order and objects in ${mode} Fields`, async ({ page }) => {
        await page.goto(url);
        await ready(page);
        if (mode === "comparison") await expect(page.getByRole("columnheader", { name: "Extracted Value", exact: true })).toBeVisible();
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const roots = page.locator('.cu-fields-table > tbody > tr[aria-level="1"] .cu-field-name');
        const expectOrder = (order: string[]) => expect(roots.filter({ hasText: /^(AmountDue|BalanceForward)$/ })).toHaveText(order);
        const panel = page.getByRole("dialog", { name: "Fields settings", exact: true });
        const customized = panel.getByRole("switch", { name: "Use Customized Field Order", exact: true });
        const reset = panel.getByRole("button", { name: "Reset Field Order", exact: true });
        const close = () => panel.getByRole("button", { name: "Close fields settings", exact: true }).click();

        await expectOrder(["AmountDue", "BalanceForward"]);
        await button("BalanceForward").press("Alt+ArrowUp");
        await expectOrder(["BalanceForward", "AmountDue"]);
        await button("Expand AmountDue").click();
        await button("Collapse LineItems").click();
        await button("Amount").click();
        await openFieldsSettings(page);
        await expect(customized).toBeChecked();
        await customized.press("Space");
        await expect(customized).not.toBeChecked();
        await expect(customized).toBeFocused();
        await expect(reset).toBeDisabled();
        await expectOrder(["AmountDue", "BalanceForward"]);
        await expect(button("AmountDue")).toHaveAttribute("aria-expanded", "false");
        await expect(button("LineItems")).toHaveAttribute("aria-expanded", "false");
        await expect(page.locator(".cu-fields-table > tbody > tr.is-selection-proxy .cu-field-name")).toHaveText("AmountDue");
        await panel.getByRole("button", { name: "Expand all object values", exact: true }).click();
        await expect(button("BalanceForward")).toHaveAttribute("aria-expanded", "true");
        await customized.press("Space");
        await expect(button("Amount")).toHaveAttribute("aria-pressed", "true");
        await expect(button("BalanceForward")).toHaveAttribute("aria-expanded", "false");
        await expect(button("LineItems")).toHaveAttribute("aria-expanded", "false");
        await customized.press("Space");
        await close();
        await button("BalanceForward").press("Alt+ArrowUp");
        await expect(button("Reorder BalanceForward")).toBeDisabled();
        await expectOrder(["AmountDue", "BalanceForward"]);

        await page.reload();
        await ready(page);
        await expectOrder(["AmountDue", "BalanceForward"]);
        await expect(button("AmountDue")).toHaveAttribute("aria-expanded", "false");
        await expect(button("BalanceForward")).toHaveAttribute("aria-expanded", "false");
        await expect(button("LineItems")).toHaveAttribute("aria-expanded", "true");
        await openFieldsSettings(page);
        await expect(customized).not.toBeChecked();
        await customized.press("Space");
        await expect(customized).toBeChecked();
        await expect(reset).toBeEnabled();
        await expectOrder(["BalanceForward", "AmountDue"]);
        await expect(button("AmountDue")).toHaveAttribute("aria-expanded", "true");
        await expect(button("BalanceForward")).toHaveAttribute("aria-expanded", "false");
        await reset.click();
        await expect(customized).toBeChecked();
        await expectOrder(["AmountDue", "BalanceForward"]);
        await expect(button("AmountDue")).toHaveAttribute("aria-expanded", "true");
        await customized.press("Space");
        await customized.press("Space");
        await expectOrder(["AmountDue", "BalanceForward"]);
        await expect(button("AmountDue")).toHaveAttribute("aria-expanded", "true");
    });
}

test("field details stay above the toolbar without breaking bottom symmetry", async ({ page }) => {
    await page.goto("/");
    await ready(page);
    const toolbar = page.getByRole("group", { name: "Fields toolbar", exact: true });
    const original = await toolbar.boundingBox();
    const invoice = page.getByRole("button", { name: "InvoiceId", exact: true });
    await invoice.press("F2");
    const details = page.getByRole("region", { name: "Full value and confidence", exact: true });
    await expect(details).toBeVisible();
    expect(await toolbar.boundingBox()).toEqual(original);
    const inspector = await details.boundingBox();
    if (!inspector || !original) throw new Error("The details and toolbar must both be laid out.");
    expect(inspector.y + inspector.height).toBeLessThanOrEqual(original.y);
    const value = details.locator('[aria-label="Full extracted value"]');
    await tabTo(page, details.getByRole("button", { name: "Copy full value", exact: true }));
    await page.keyboard.press("ArrowUp");
    await expect(value).toBeFocused();
    const markdown = page.getByRole("tab", { name: "Markdown", exact: true });
    await markdown.click();
    await expect(markdown).toBeFocused();
    await expect(details).toContainText("INV-100");
    await page.getByRole("tab", { name: "Fields", exact: true }).click();
    await expect(details).toBeVisible();
    expect(await toolbar.boundingBox()).toEqual(original);
    await page.getByRole("button", { name: "Close full value details", exact: true }).click();
    await expect(details).toHaveCount(0);
    expect(await toolbar.boundingBox()).toEqual(original);
    await expect(invoice).toBeFocused();
});
