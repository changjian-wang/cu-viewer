import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { MAX_JSON_CHARACTERS, MAX_JSON_VALUES } from "../../frontend/src/components/JsonPane";
import { MARKDOWN_STATIC_CHARACTERS } from "../../frontend/src/components/MarkdownPane";
import { contrast, expandField, ready, rotateSource, selectContent } from "./viewerAssertions";

const amountId = "/contents/0/fields/AmountDue/valueObject/Amount";
const verifyProductScreenshots = process.env.CU_VERIFY_PRODUCT_SCREENSHOTS !== "false";

function syntheticResult(markdown?: string, extra: Record<string, unknown> = {}): unknown {
    const content: Record<string, unknown> = {
        kind: "document",
        unit: "pixel",
        pages: [{ pageNumber: 1, width: 1743, height: 878, angle: 0 }],
        fields: {},
    };
    if (markdown !== undefined) content.markdown = markdown;
    return {
        apiVersion: "2025-11-01",
        analyzerId: "synthetic-rich-result-verification",
        contents: [content],
        ...extra,
    };
}

async function uploadResult(page: Page, result: unknown, name: string): Promise<void> {
    await page.getByLabel("Choose saved Analyze JSON").setInputFiles({
        name,
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(result)),
    });
}

test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await ready(page);
});

for (const sample of ["pdf", "labels"]) {
    test(`Result JSON search aligns with Fields on the ${sample} demo when the pane is resized`, async ({ page }) => {
        if (sample === "labels") {
            await page.goto("/?sample=labels");
            await ready(page);
        }
        const pane = page.getByRole("region", { name: "Extraction results", exact: true });
        const toolbar = pane.getByRole("group", { name: "Result JSON toolbar", exact: true });
        const search = toolbar.getByRole("searchbox", { name: "Search result JSON", exact: true });
        const count = toolbar.getByRole("status", { name: "JSON search results", exact: true });
        const number = toolbar.getByRole("textbox", { name: "Match number", exact: true });
        const previous = toolbar.getByRole("button", { name: "Previous match", exact: true });
        const next = toolbar.getByRole("button", { name: "Next match", exact: true });
        const checkAlignment = async () => {
            await pane.getByRole("tab", { name: "Fields", exact: true }).click();
            const fieldsToolbar = pane.getByRole("group", { name: "Fields toolbar", exact: true });
            const fields = await fieldsToolbar.locator(".cu-search-box").boundingBox();
            const fieldArrow = await fieldsToolbar.getByRole("button", { name: "Previous field", exact: true }).boundingBox();
            if (!fields || !fieldArrow) throw new Error("The Fields toolbar controls are missing.");

            await pane.getByRole("tab", { name: "Result", exact: true }).click();
            for (const query of ["", "AmountDue"]) {
                await search.fill(query);
                if (query) await expect(count).toHaveText(/^1 \/ [\d,]+$/);
                const result = await toolbar.locator(".cu-search-box").boundingBox();
                if (!result) throw new Error("The Result search box is missing.");
                expect(result.x).toBeCloseTo(fields.x, 0);
                expect(result.width).toBeCloseTo(fields.width, 0);
                const actions = toolbar.locator(".cu-json-bulk-actions");
                const last = actions.getByRole("button", { name: "Expand all", exact: true });
                await expect(last).toBeInViewport({ ratio: 1 });
                const bounds = await toolbar.boundingBox(), right = await last.boundingBox();
                if (!bounds || !right) throw new Error("The Result toolbar controls are missing.");
                expect(bounds.x + bounds.width - right.x - right.width).toBeCloseTo(fields.x - bounds.x, 0);
                if (query) {
                    for (const control of [previous, number, next]) {
                        await expect(control).toBeInViewport({ ratio: 1 });
                    }
                    const [before, match, after, buttons] = await Promise.all([
                        previous.boundingBox(), number.boundingBox(), next.boundingBox(), actions.boundingBox(),
                    ]);
                    if (!before || !match || !after || !buttons) throw new Error("The Result navigation or bulk actions are missing.");
                    expect(result.x + result.width).toBeLessThan(before.x);
                    expect(before.x + before.width).toBeLessThan(match.x);
                    expect(match.x + match.width).toBeLessThan(after.x);
                    expect(after.x + after.width).toBeLessThan(buttons.x);
                    for (const arrow of [before, after]) {
                        expect(arrow.width).toBeCloseTo(fieldArrow.width, 0);
                        expect(arrow.height).toBeCloseTo(fieldArrow.height, 0);
                    }
                }
            }
        };
        await checkAlignment();
        await page.getByRole("separator", { name: "Source and results width", exact: true }).press("End");
        await expect(toolbar).toHaveCSS("width", "440px");
        await checkAlignment();
    });
}

test("Result JSON has a direct toolbar aligned to Preview and finds a collapsed invoice field", async ({ page }) => {
    await page.goto("/?sample=labels");
    await ready(page);
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    const toolbar = pane.getByRole("group", { name: "Result JSON toolbar", exact: true });
    const sourceToolbar = page.getByRole("group", { name: "Source document toolbar", exact: true });
    const search = toolbar.getByRole("searchbox", { name: "Search result JSON", exact: true });
    for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        const source = await sourceToolbar.boundingBox(), result = await toolbar.boundingBox();
        if (!source || !result) throw new Error("The source and JSON toolbars are not laid out.");
        expect(result.height).toBe(44);
        expect(result.y).toBeCloseTo(source.y, 0);
        expect(result.y + result.height).toBeCloseTo(source.y + source.height, 0);
        const geometry = await toolbar.evaluate(element => ({
            scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
        }));
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    }

    await expect(toolbar.getByRole("button")).toHaveText(["Collapse all", "Expand all"]);
    const root = pane.locator('[data-json-path=""]');
    await toolbar.getByRole("button", { name: "Collapse all", exact: true }).click();
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await search.fill("AmountDue");
    const hit = pane.locator('mark[data-json-tree-match]');
    await expect(hit).toHaveText("AmountDue");
    await expect(hit).toBeInViewport();
    await expect(search).toBeFocused();
    await expect(toolbar.locator(".cu-json-bulk-actions").getByRole("button")).toHaveText(["Collapse all", "Expand all"]);
    await expect(root).toHaveAttribute("aria-expanded", "true");
    await toolbar.getByRole("button", { name: "Collapse all", exact: true }).click();
    await pane.getByRole("tab", { name: "Fields", exact: true }).click();
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(search).toHaveValue("AmountDue");
    await expect(root).toHaveAttribute("aria-expanded", "false");
    await search.clear();
    await toolbar.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(pane.locator('[data-json-path$="/fields/AmountDue/valueObject/Amount"]')).toBeVisible();

    await search.fill("123 service st,");
    const count = toolbar.getByRole("status", { name: "JSON search results", exact: true });
    await expect(count).toHaveText("1 / 2");
    await toolbar.getByRole("button", { name: "Previous match", exact: true }).click();
    await expect(count).toHaveText("2 / 2");
    await expect(hit).toBeInViewport();
    await toolbar.getByRole("button", { name: "Next match", exact: true }).click();
    await expect(count).toHaveText("1 / 2");
    await expect(hit).toBeInViewport();
});

test("Result JSON protects the 41-page demo from bulk expansion while preserving search", async ({ page }) => {
    await page.goto("/?sample=large");
    await ready(page);
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    const tree = pane.getByRole("tree", { name: "Original Analyze result JSON", exact: true });
    const toolbar = pane.getByRole("group", { name: "Result JSON toolbar", exact: true });
    await expect(tree).toBeVisible();
    const before = await tree.getByRole("treeitem").count();
    await toolbar.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(pane.getByText("This result is too large to expand all at once.", { exact: false })).toBeVisible();
    await expect(tree.getByRole("treeitem")).toHaveCount(before);
    await toolbar.getByRole("searchbox", { name: "Search result JSON", exact: true }).fill("endPageNumber");
    await expect(tree.locator("mark[data-json-tree-match]")).toHaveText("endPageNumber");
    await expect(tree.getByRole("treeitem").first()).toHaveAttribute("aria-expanded", "true");
});

test("real Markdown and original JSON preserve source page, zoom, rotation and pinned field state", async ({ page }) => {
    const pane = page.getByRole("region", { name: "Extraction results" });
    await expandField(page, "AmountDue");
    await pane.locator(`[data-field-id="${amountId}"]`).getByRole("button", { name: "Amount", exact: true }).click();
    await page.locator(".prototype-banner").hover();
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await ready(page);
    await rotateSource(page);
    await ready(page);
    await page.getByRole("textbox", { name: "Page number" }).fill("4");
    await page.getByRole("textbox", { name: "Page number" }).press("Enter");
    await ready(page);
    const beforePan = await page.getByTestId("rendered-page").boundingBox();
    const sourceViewport = await page.locator(".cu-document-container").boundingBox();
    if (!beforePan || !sourceViewport) throw new Error("The source viewport is not laid out.");
    await page.mouse.move(sourceViewport.x + 24, sourceViewport.y + 24);
    await page.mouse.down();
    await page.mouse.move(sourceViewport.x + 47, sourceViewport.y + 41);
    await page.mouse.up();
    const zoom = await page.getByLabel("Zoom percentage").textContent();
    const sourceBounds = await page.getByTestId("rendered-page").boundingBox();
    if (!sourceBounds) throw new Error("The source page is not laid out.");
    expect(sourceBounds.x - beforePan.x).toBeCloseTo(23, 0);
    expect(sourceBounds.y - beforePan.y).toBeCloseTo(17, 0);

    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "INVOICE", exact: true })).toBeVisible();
    await expect(pane.getByRole("table")).toHaveCount(9);
    await expect(pane.getByRole("columnheader", { name: "SALESPERSON", exact: true })).toBeVisible();
    await expect(pane.locator(".cu-rich-result-scroll")).toHaveJSProperty("scrollLeft", 0);
    await expect(page.getByRole("textbox", { name: "Page number" })).toHaveValue("4");
    await expect(page.getByLabel("Zoom percentage")).toHaveText(zoom ?? "");
    await expect(pane.getByRole("status")).toHaveText("Pinned: AmountDue / Amount");
    if (verifyProductScreenshots) await expect(pane).toHaveScreenshot("rich-markdown.png");

    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tab", { name: "Result", exact: true })).toHaveAttribute("aria-selected", "true");
    const tree = pane.getByRole("tree", { name: "Original Analyze result JSON" });
    await expect(tree).toBeVisible();
    await expect(tree.locator(".cu-json-label", { hasText: /^"?id"?:$/ })).toBeVisible();
    await expect(tree.locator(".cu-json-label", { hasText: /^"?usage"?:$/ })).toBeVisible();
    await tree.locator(".cu-json-label", { hasText: /^"?result"?:$/ }).click();
    await expect(tree.locator(".cu-json-label", { hasText: /^"?analyzerId"?:$/ })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Page number" })).toHaveValue("4");
    await expect(page.getByLabel("Zoom percentage")).toHaveText(zoom ?? "");
    const afterSwitchBounds = await page.getByTestId("rendered-page").boundingBox();
    expect(afterSwitchBounds?.width).toBeCloseTo(sourceBounds.width, 1);
    expect(afterSwitchBounds?.height).toBeCloseTo(sourceBounds.height, 1);
    if (verifyProductScreenshots) await expect(pane).toHaveScreenshot("rich-json.png");

    await pane.getByRole("tab", { name: "Fields", exact: true }).click();
    await expect(pane.locator(`[data-field-id="${amountId}"]`).getByRole("button", { name: "Amount", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("textbox", { name: "Page number" })).toHaveValue("4");
    await expect(page.getByLabel("Zoom percentage")).toHaveText(zoom ?? "");

    const address = pane.locator('[data-field-id="/contents/0/fields/BillingAddress"]');
    await address.getByRole("button", { name: "BillingAddress", exact: true }).click();
    await page.locator(".prototype-banner").hover();
    await page.getByTestId("result-overlay").locator('polygon[data-outline-id="/contents/0/fields/BillingAddress"]').nth(1).press("Enter");
    const selectedFrame = page.getByTestId("source-overlay").locator("polygon");
    const addressPoints = await selectedFrame.getAttribute("points");
    if (!addressPoints) throw new Error("The selected address frame is missing.");
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await pane.getByRole("tab", { name: "Fields", exact: true }).click();
    await expect(address.getByRole("button", { name: "BillingAddress", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(selectedFrame).toHaveAttribute("points", addressPoints);
});

test("Markdown sanitizes active content while retaining headings, lists, tables and code", async ({ page }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("request", request => {
        if (request.url().startsWith("https://example.invalid/")) externalRequests.push(request.url());
    });
    page.on("pageerror", error => pageErrors.push(error.message));
    const markdown = [
        "# Safe rich result",
        "",
        "- first",
        "- second",
        "",
        "<table><tr><th>Item</th></tr><tr><td>Surface</td></tr></table>",
        "",
        "`inline`",
        "",
        "```text",
        "code block",
        "```",
        "",
        "[safe](https://example.com/result)",
        "[unsafe](javascript:window.__cuMarkdownExecuted=true)",
        "<a href=\"javascript:window.__cuMarkdownExecuted=true\">raw unsafe</a>",
        "<script>window.__cuMarkdownExecuted = true</script>",
        "<iframe src=\"https://example.invalid/frame\"></iframe>",
        "<img src=\"https://example.invalid/tracker.png\" onerror=\"window.__cuMarkdownExecuted=true\" alt=\"receipt\">",
    ].join("\n");
    await uploadResult(page, syntheticResult(markdown), "safe-rich-result.json");

    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Safe rich result" })).toBeVisible();
    await expect(pane.getByRole("listitem")).toHaveCount(2);
    await expect(pane.getByRole("table")).toContainText("Surface");
    await expect(pane.locator("pre code")).toHaveText("code block\n");
    await expect(pane.getByRole("link", { name: "safe" })).toHaveAttribute("href", "https://example.com/result");
    await expect(pane.getByRole("link", { name: /unsafe/ })).toHaveCount(0);
    await expect(pane.locator("script, iframe, img, [onerror], [onclick], a[href^='javascript:']")).toHaveCount(0);
    await expect(pane.getByText("Image omitted: receipt")).toBeVisible();
    expect(await page.evaluate(() => "__cuMarkdownExecuted" in globalThis)).toBe(false);
    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
});

test("Markdown fits captioned tables to a narrow pane and keeps wider tables scrollable", async ({ page }) => {
    await page.setViewportSize({ width: 1150, height: 850 });
    await ready(page);
    const title = "Ranking by business use and annual benefits, with the estimates explained over several lines. ".repeat(3).trim();
    const ordinary = `<table><caption>${title}</caption><tr><th>Rank</th><th>Business use</th><th>Annual benefits</th></tr>` +
        "<tr><td>1</td><td>Infrastructure management and long-term investment in community planning</td><td>$369</td></tr></table>";
    const columns = Array.from({ length: 10 }, (_, index) => `<td>Value ${index + 1}</td>`).join("");
    const wide = `<table><caption>Many columns</caption><tr>${columns}</tr></table>`;
    await uploadResult(page, syntheticResult(`${ordinary}\n\n${wide}`), "markdown-table-widths.json");
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const table = pane.getByRole("table", { name: title, exact: true });
    await expect(table).toBeVisible();
    const layout = await table.evaluate(element => {
        if (!(element instanceof HTMLTableElement) || !element.caption || !element.parentElement || !element.rows[0]?.cells[0]) {
            throw new Error("Expected an ordinary table with its native caption and a header.");
        }
        return {
            viewport: element.parentElement.clientWidth, overflow: element.parentElement.scrollWidth - element.parentElement.clientWidth,
            width: element.getBoundingClientRect().width, rank: element.rows[0].cells[0].getBoundingClientRect().width,
            captionHeight: element.caption.getBoundingClientRect().height, lineHeight: Number.parseFloat(getComputedStyle(element.caption).lineHeight),
        };
    });
    expect(layout.viewport).toBeLessThan(450);
    expect(layout.width).toBeCloseTo(layout.viewport, 0);
    expect(layout.overflow).toBe(0);
    expect(layout.rank).toBeLessThan(layout.viewport / 3);
    expect(layout.captionHeight).toBeGreaterThan(layout.lineHeight);

    const wideTable = pane.getByRole("table", { name: "Many columns", exact: true });
    const lastCell = wideTable.getByRole("cell", { name: "Value 10", exact: true });
    await lastCell.scrollIntoViewIfNeeded();
    await expect(lastCell).toBeInViewport({ ratio: 1 });
    await expect.poll(() => wideTable.evaluate(element => element.parentElement?.scrollLeft)).toBeGreaterThan(0);
});

test("missing and malformed results remain explicit while large content stays accessible", async ({ page }, testInfo) => {
    const pane = page.getByRole("region", { name: "Extraction results" });
    await uploadResult(page, syntheticResult(), "no-markdown.json");
    await expect(pane.getByRole("tab", { name: "Markdown", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Fields", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Result", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("rendered-page")).toBeVisible();

    const markdownStart = Date.now();
    await uploadResult(page, syntheticResult(`${"x".repeat(MARKDOWN_STATIC_CHARACTERS + 1)}markdown-tail`), "large-markdown.json");
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const markdownScroll = pane.getByRole("region", { name: "Markdown content", exact: true });
    await expect(markdownScroll).toBeVisible();
    await markdownScroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(markdownScroll).toContainText("markdown-tail");
    await expect(pane.getByRole("alert")).toHaveCount(0);
    const markdownMilliseconds = Date.now() - markdownStart;

    const jsonStart = Date.now();
    await uploadResult(page, syntheticResult(undefined, {
        oversized: `${"x".repeat(4_095)}\u{1f600}${"x".repeat(MAX_JSON_CHARACTERS * 2)}original-json-tail`,
    }), "oversized-json.json");
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON" })).toBeVisible();
    const fullText = pane.getByRole("button", { name: "View full text for /oversized", exact: true });
    await fullText.click();
    const dialog = page.getByRole("dialog", { name: "oversized", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    await expect(text).toBeVisible();
    for (const fragment of await text.locator("pre").allTextContents()) {
        expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(fragment)).toBe(false);
    }
    await text.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(text).toContainText("original-json-tail");
    expect(await text.locator("pre").count()).toBeLessThan(8);
    await dialog.getByRole("button", { name: "Close full text", exact: true }).click();
    await expect(fullText).toBeFocused();
    const jsonMilliseconds = Date.now() - jsonStart;

    await uploadResult(page, syntheticResult(undefined, {
        oversizedValues: Array.from({ length: MAX_JSON_VALUES + 1 }, (_, index) =>
            index === MAX_JSON_VALUES ? "last-original-value" : index),
    }), "too-many-json-values.json");
    const array = pane.locator('[data-json-path="/oversizedValues"]');
    await array.getByRole("button", { name: "Expand JSON node", exact: true }).click();
    await expect(array.getByRole("treeitem")).toHaveCount(100);
    await array.getByRole("button", { name: "Last JSON entries at /oversizedValues page", exact: true }).click();
    await expect(array).toContainText("last-original-value");
    await expect(pane.getByRole("alert")).toHaveCount(0);

    await uploadResult(page, {
        apiVersion: "unsupported",
        contents: [],
        rawDiagnostic: "preserved despite parser rejection",
    }, "unsupported-result.json");
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON" })).toBeVisible();
    await expect(pane.locator('[data-json-path="/rawDiagnostic"] > .cu-json-label')).toBeVisible();
    await expect(page.getByTestId("rendered-page")).toBeVisible();

    testInfo.annotations.push({
        type: "large-result-observation",
        description: `${testInfo.project.name}: virtual Markdown ${markdownMilliseconds} ms; paged JSON ${jsonMilliseconds} ms. Static budgets: ${MARKDOWN_STATIC_CHARACTERS} Markdown characters, ${MAX_JSON_CHARACTERS} JSON characters, ${MAX_JSON_VALUES} JSON values.`,
    });
});

test("Result long strings preserve colored JSON escapes across fragments and restore tree focus, scroll and source selection", async ({ page }) => {
    const prefix = '# Not a rendered heading\r\n\t"quoted" C:\\fixtures\\sample\n\n';
    const tagged = `${prefix}${"x".repeat(4_094 - (JSON.stringify(prefix).length - 1))}<table title="2 > 1">A</table><!-- PageBreak -->`;
    const raw = `${tagged}${"y".repeat(8_191 - (JSON.stringify(tagged).length - 1))}\n${"Raw text remains literal.\n".repeat(1_500)}\n` +
        '<img src="https://example.invalid/never-load"><script>window.__rawXss = true</script>\n\u{1f600}RAW_END';
    await uploadResult(page, {
        apiVersion: "2025-11-01", contents: [{ kind: "document", unit: "inch",
            pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
            markdown: raw, fields: { Anchor: { type: "string", valueString: "Keep selection", source: "D(1,1,1,2,1)" } } }],
    }, "raw-string-viewer.json");
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    await pane.getByRole("button", { name: "Anchor", exact: true }).click();
    await ready(page);
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    for (const path of ["/contents", "/contents/0"]) {
        await pane.locator(`[data-json-path="${path}"]`).getByRole("button", { name: "Expand JSON node", exact: true }).click();
    }
    const node = pane.locator('[data-json-path="/contents/0/markdown"]');
    expect((await node.locator(".cu-json-string").textContent())?.length).toBeLessThan(300);
    await expect(node.getByRole("group", { name: /pagination/ })).toHaveCount(0);
    const trigger = node.getByRole("button", { name: "View full text for /contents/0/markdown", exact: true });
    await trigger.scrollIntoViewIfNeeded();
    const scroll = pane.locator(".cu-rich-result-scroll").first();
    const position = await scroll.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }));
    await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
            writeText: (value: string): Promise<void> => { Reflect.set(globalThis, "__rawCopiedText", value); return Promise.resolve(); },
        } });
    });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "markdown", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    await expect(text).toBeFocused();
    await expect(text).toContainText(JSON.stringify(raw).slice(0, 200));
    const displayed = (await text.locator("pre").allTextContents()).join("");
    expect(displayed).not.toContain("\n");
    expect(displayed).not.toContain("\t");
    expect(displayed).toContain("\\n");
    expect(displayed).toContain("\\t");
    expect(displayed).toContain('\\"');
    expect(displayed).toContain("\\\\");
    const first = text.locator('pre[data-index="0"]');
    const second = text.locator('pre[data-index="1"]');
    await expect(first.locator(".cu-json-syntax-tag")).toHaveText("<t");
    await expect(second.locator(".cu-json-syntax-tag").first()).toHaveText("able title=");
    await expect(second.locator(".cu-json-syntax-tag").filter({ hasText: "2 > 1" })).toHaveText("2 > 1");
    const tagColor = await first.locator(".cu-json-syntax-tag").evaluate(element => getComputedStyle(element).color);
    const escapeColor = await first.locator(".cu-json-syntax-escape").first().evaluate(element => getComputedStyle(element).color);
    const background = await dialog.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(tagColor).not.toBe(escapeColor);
    expect(contrast(tagColor, background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(escapeColor, background)).toBeGreaterThanOrEqual(4.5);
    await second.scrollIntoViewIfNeeded();
    await expect(second.locator(".cu-json-syntax-escape").last()).toHaveText("\\");
    await expect(text.locator('pre[data-index="2"] .cu-json-syntax-escape').first()).toHaveText("n");
    await expect(dialog.getByRole("heading", { name: "Not a rendered heading", exact: true })).toHaveCount(0);
    await expect(dialog.locator("img, script")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Copy full text", exact: true }).click();
    expect(await page.evaluate(() => {
        const copied: unknown = Reflect.get(globalThis, "__rawCopiedText");
        return typeof copied === "string" ? copied : null;
    })).toBe(raw);
    await text.focus();
    await text.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(text).toContainText("RAW_END");
    expect(await text.locator("pre").count()).toBeLessThan(8);
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("searchbox", { name: "Search full text", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Close full text", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await scroll.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }))).toEqual(position);
    await pane.getByRole("tab", { name: "Fields", exact: true }).click();
    await expect(pane.getByRole("button", { name: "Anchor", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("source-overlay")).toBeVisible();
});

test("Markdown soft breaks preserve phrase search and both clipboard formats", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await uploadResult(page, syntheticResult("**Hello\nWorld**<br>Hard end\n\nLiteral \\n text"), "soft-breaks.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const paragraph = pane.locator(".cu-markdown p").first();
    const marker = paragraph.locator(".cu-markdown-soft-break-mark");
    await expect(marker).toHaveAttribute("aria-hidden", "true");
    await expect(paragraph.locator("br")).toHaveCount(1);
    const settings = pane.getByRole("button", { name: "Markdown settings", exact: true });

    for (const enabled of [false, true]) {
        await settings.click();
        const toggle = pane.getByRole("switch", { name: "Show line breaks", exact: true });
        if (enabled) await toggle.check();
        else await expect(toggle).not.toBeChecked();
        await toggle.press("Escape");
        await paragraph.click({ position: { x: 2, y: 2 } });
        const measurements = await paragraph.evaluate(element => {
            const softly = element.querySelector(".cu-markdown-soft-break");
            const hard = element.querySelector("br");
            const before = softly?.previousSibling, after = softly?.nextSibling, ending = hard?.nextSibling;
            const glyph = softly?.querySelector(".cu-markdown-soft-break-mark");
            if (!before || !after || !ending || !glyph) throw new Error("Markdown text nodes are missing.");
            const line = (node: Node): number => {
                const range = document.createRange();
                range.selectNodeContents(node);
                return range.getBoundingClientRect().top;
            };
            const selection = window.getSelection();
            const find: unknown = Reflect.get(window, "find");
            if (!selection || typeof find !== "function") throw new Error("Browser selection and find are required.");
            selection.removeAllRanges();
            const found = find.call(window, "Hello World") === true;
            const match = found ? selection.getRangeAt(0).toString() : null;
            selection.selectAllChildren(element);
            return { first: line(before), second: line(after), third: line(ending), match,
                glyph: getComputedStyle(glyph, "::before").content, userSelect: getComputedStyle(glyph).userSelect };
        });
        const { first, second, third } = measurements;
        if (enabled) expect(second).toBeGreaterThan(first);
        else expect(second).toBe(first);
        expect(third).toBeGreaterThan(second);
        expect(measurements.glyph).toBe(enabled ? '"\u21b5"' : "none");
        expect(measurements.userSelect).toBe("none");
        expect(measurements.match).toBe("Hello\nWorld");
        await page.keyboard.press("Control+c");
        await expect.poll(() => page.evaluate(async () => {
            const [item] = await navigator.clipboard.read();
            if (!item?.types.includes("text/html")) return null;
            const html = await (await item.getType("text/html")).text();
            const pasted = new DOMParser().parseFromString(html, "text/html");
            return {
                text: await navigator.clipboard.readText(),
                strong: pasted.querySelector("strong")?.innerHTML,
                breaks: pasted.querySelectorAll("br").length,
                marker: html.includes("\u21b5") || html.includes("cu-markdown-soft-break"),
            };
        })).toEqual({ text: "Hello\nWorld\nHard end", strong: "Hello<br>World", breaks: 2, marker: false });
        await paragraph.locator("strong").evaluate(element => window.getSelection()?.selectAllChildren(element));
        await page.keyboard.press("Control+c");
        await expect.poll(() => page.evaluate(async () => {
            const [item] = await navigator.clipboard.read();
            if (!item?.types.includes("text/html")) return null;
            const html = await (await item.getType("text/html")).text();
            const pasted = new DOMParser().parseFromString(html, "text/html");
            return { text: await navigator.clipboard.readText(), strong: pasted.querySelector("strong")?.innerHTML };
        })).toEqual({ text: "Hello\nWorld", strong: "Hello<br>World" });
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
    }
});

async function hoverMarkdown(locator: Locator, text: string, fromEnd = false): Promise<void> {
    await locator.scrollIntoViewIfNeeded();
    const point = await locator.evaluate((element, { text, fromEnd }) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const offset = node.textContent?.indexOf(text) ?? -1;
            if (offset < 0) continue;
            const range = document.createRange();
            const start = offset + (fromEnd ? text.length - 1 : 0);
            range.setStart(node, start);
            range.setEnd(node, start + 1);
            const rect = range.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
        throw new Error(`The text ${text} is not rendered.`);
    }, { text, fromEnd });
    await locator.page().mouse.move(point.x, point.y);
}

test("Markdown hover matches paragraphs or logical lines by original offset without moving the source", async ({ page }) => {
    const repeated = "A long logical line intentionally wraps in a narrow Markdown pane to make visual wrapping different from a source line.";
    const markdown = `**same** ${repeated}\nsame <br>hard [visible](https://example.invalid/hidden)\n\nMissing`;
    const second = markdown.lastIndexOf("same");
    await uploadResult(page, syntheticResult(undefined, { contents: [{ kind: "document", unit: "inch", markdown,
        pages: [{ pageNumber: 1, width: 8.5, height: 11, words: [
            { content: "same", span: { offset: 2, length: 4 }, source: "D(1,1,1,0.5,0.15)" },
            { content: "same", span: { offset: second, length: 4 }, source: "D(1,2,1.2,0.5,0.15)" },
            { content: "hard", span: { offset: markdown.indexOf("hard"), length: 4 }, source: "D(1,3,1.4,0.5,0.15)" },
            { content: "hidden", span: { offset: markdown.indexOf("hidden"), length: 6 }, source: "D(1,4,1.4,0.5,0.15)" },
            { content: "Missing", span: { offset: markdown.indexOf("Missing"), length: 7 } },
        ] }],
    }] }), "hover-markdown.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const paragraph = pane.locator(".cu-markdown p").first();
    const overlay = page.getByTestId("markdown-source-overlay");
    const words = overlay.locator("polygon");
    const renderText = () => page.evaluate(() =>
        [...(CSS.highlights.get("cu-markdown-hover") ?? [])].map(range => range instanceof Range ? range.toString() : "").join(""));
    const camera = async () => ({
        page: await page.getByRole("textbox", { name: "Page number" }).inputValue(),
        zoom: await page.getByRole("combobox", { name: "Zoom" }).inputValue(),
        paper: await page.getByTestId("rendered-page").boundingBox(),
        scroll: await page.getByRole("group", { name: "Source viewport", exact: true })
            .evaluate(element => [element.scrollLeft, element.scrollTop]),
    });
    const initial = await camera();
    await hoverMarkdown(paragraph, "same");
    await expect(words).toHaveCount(3);
    await expect.poll(renderText).toContain("hard");
    expect(await camera()).toEqual(initial);

    await pane.getByRole("button", { name: "Markdown settings" }).click();
    const toggle = pane.getByRole("switch", { name: "Show line breaks" });
    await toggle.check();
    await toggle.press("Escape");
    await hoverMarkdown(paragraph, "source line.", true);
    await expect(words).toHaveCount(1);
    const firstRegion = await words.first().getAttribute("points");
    await expect.poll(renderText).toBe(`same ${repeated}`);
    await hoverMarkdown(paragraph, "hard");
    await expect.poll(renderText).toBe("hard visible");
    await expect(words).toHaveCount(1);
    await hoverMarkdown(paragraph.locator("[data-cu-markdown-text]").filter({ hasText: /^same $/ }), "same");
    await expect.poll(renderText).toMatch(/^same\s*$/);
    expect(await words.first().getAttribute("points")).not.toBe(firstRegion);
    expect(await camera()).toEqual(initial);
    await hoverMarkdown(pane.locator(".cu-markdown p").last(), "Missing");
    await expect(overlay).toHaveCount(0);
    await expect(pane.locator(".cu-markdown-locator")).toHaveCount(0);
    await pane.getByRole("tab", { name: "Markdown", exact: true }).hover();
    await expect.poll(renderText).toBe("");
});

test("Markdown Tab reaches the hover locator before an offscreen disclosure", async ({ page }) => {
    await page.getByLabel("Choose source file").setInputFiles(resolve("tests", "fixtures", "business-documents", "operations-review.pdf"));
    await ready(page);
    const markdown = "Locate this paragraph.\n\n" + "Filler paragraph.\n\n".repeat(60) +
        "<details><summary>Later disclosure</summary><p>Folded text.</p></details>";
    await uploadResult(page, syntheticResult(undefined, { contents: [{ kind: "document", unit: "inch", markdown,
        pages: [
            { pageNumber: 1, width: 8.5, height: 11, words: [
                { content: "Locate", span: { offset: 0, length: 6 }, source: "D(1,1,1,0.5,0.15)" },
            ] },
            { pageNumber: 2, width: 8.5, height: 11 },
        ],
    }] }), "markdown-locator-focus.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await ready(page);

    const viewport = pane.getByRole("region", { name: "Markdown content", exact: true });
    const disclosure = viewport.locator("summary");
    const locator = pane.getByRole("button", { name: "Locate in source and pin highlight", exact: true });
    const pageNumber = page.getByRole("textbox", { name: "Page number" });
    await expect(disclosure).not.toBeInViewport();
    await viewport.focus();
    await hoverMarkdown(viewport.getByText("Locate this paragraph.", { exact: true }), "Locate");
    await expect(locator).toHaveAttribute("title", "Locate in source and pin highlight \u00b7 Page 1");
    const scroll = await viewport.evaluate(element => element.scrollTop);

    await page.keyboard.press("Tab");
    await expect(locator).toBeFocused();
    expect(await locator.evaluate(element => element.matches(":focus-visible"))).toBe(true);
    await expect(viewport).toHaveJSProperty("scrollTop", scroll);
    await expect(pageNumber).toHaveValue("2");

    await page.keyboard.press("Enter");
    await expect(pageNumber).toHaveValue("1");
    await expect(page.getByTestId("markdown-source-overlay").locator('polygon[data-markdown-source="pinned"]')).toHaveCount(1);
});

test("Markdown locator stays inside the hovered table cell without covering text, and clears from the toolbar", async ({ page }) => {
    await page.getByLabel("Choose source file").setInputFiles(resolve("tests", "fixtures", "business-documents", "operations-review.pdf"));
    await ready(page);
    const markdown = "Visible on page one\n\n<table><tr><th>Week ending</th><th>Summary</th></tr>" +
        "<tr><td>06 Nov</td><td>Revised pick lists</td></tr><tr><td>13 Nov</td><td>Dimensional checks</td></tr></table>" +
        "\n\n" + "Extra text so the table can be scrolled.\n\n".repeat(50);
    const word = (content: string, source: string) => ({ content, source,
        span: { offset: markdown.indexOf(content), length: content.length } });
    await uploadResult(page, syntheticResult(undefined, { contents: [{ kind: "document", unit: "inch", markdown,
        pages: [{ pageNumber: 1, width: 8.5, height: 11, words: [
            word("Visible on page one", "D(1,1,1,2,0.15)"),
        ] }, { pageNumber: 2, width: 8.5, height: 11, words: [
            word("Week ending", "D(2,1,1,1,0.15)"),
            word("06 Nov", "D(2,1,2,0.6,0.15)"),
            word("Revised pick lists", "D(2,3,2,1.2,0.15)"),
            word("13 Nov", "D(2,1,3,0.6,0.15)"),
            word("Dimensional checks", "D(2,3,3,1.4,0.15)"),
        ] }],
    }] }), "table-locator.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const button = pane.getByRole("button", { name: "Locate in source and pin highlight", exact: true });
    const row = pane.getByRole("row", { name: "06 Nov Revised pick lists" });
    const left = row.getByRole("cell", { name: "06 Nov" });
    const right = row.getByRole("cell", { name: "Revised pick lists" });
    const toolbar = pane.getByRole("group", { name: "Markdown toolbar", exact: true });
    const sourcePage = page.getByRole("textbox", { name: "Page number", exact: true });
    const source = page.getByRole("group", { name: "Source viewport", exact: true });
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const camera = async () => ({
        page: await sourcePage.inputValue(), zoom: await zoom.inputValue(),
        scroll: await source.evaluate(element => [element.scrollTop, element.scrollLeft]),
        paper: await page.getByTestId("rendered-page").boundingBox(),
    });
    const hoverText = () => page.evaluate(() =>
        [...(CSS.highlights.get("cu-markdown-hover") ?? [])].map(range => range instanceof Range ? range.toString() : "").join(""));
    const bounds = async (locator: Locator) => {
        const box = await locator.boundingBox();
        if (!box) throw new Error("The Markdown row or locator is not laid out.");
        return box;
    };
    const center = (box: Awaited<ReturnType<typeof bounds>>) => box.y + box.height / 2;
    const text = (cell: Locator) => cell.locator("[data-cu-markdown-text]");
    const paragraph = pane.getByText("Visible on page one", { exact: true });
    const paragraphAction = async (control: Locator) => {
        const { x, y, width, height } = await bounds(control), textBox = await bounds(paragraph);
        return { x: x - textBox.x, y: center({ x, y, width, height }) - center(textBox), width, height };
    };
    const assertNextToText = async (cell: Locator) => {
        const control = await bounds(button), area = await bounds(cell), words = await bounds(text(cell));
        expect(control.x).toBeGreaterThanOrEqual(words.x + words.width);
        expect(control.x + control.width).toBeLessThanOrEqual(area.x + area.width);
        expect(control.y).toBeGreaterThanOrEqual(area.y);
        expect(control.y + control.height).toBeLessThanOrEqual(area.y + area.height);
        expect(Math.abs(center(control) - center(words))).toBeLessThanOrEqual(1);
        return control;
    };

    await hoverMarkdown(paragraph, "Visible");
    await expect(page.getByTestId("markdown-source-overlay").locator('polygon[data-markdown-source="preview"]')).toHaveCount(1);
    await expect(button).toHaveAttribute("title", "Locate in source and pin highlight · Already in view");
    const firstAction = await paragraphAction(button);
    const icon = await button.locator("svg").innerHTML();
    await expect(toolbar.getByRole("button", { name: "Clear location" })).toHaveCount(0);

    const rowStart = await bounds(row), initialText = await bounds(text(left));
    const firstCell = await bounds(left);
    await page.mouse.move(firstCell.x + 3, center(initialText));
    await expect(button).toHaveAttribute("title", "Locate in source and pin highlight · Page 2");
    expect(await button.locator("svg").innerHTML()).toBe(icon);
    await expect.poll(hoverText).toBe("06 Nov");
    const initial = await assertNextToText(left);
    expect(await bounds(row)).toEqual(rowStart);
    expect(await bounds(text(left))).toEqual(initialText);
    await hoverMarkdown(right, "Revised pick lists");
    await expect.poll(hoverText).toBe("Revised pick lists");
    const nearby = await assertNextToText(right);
    expect(nearby.x).toBeGreaterThan(initial.x + initial.width);
    const label = await bounds(text(right));
    await page.mouse.move((label.x + label.width + nearby.x) / 2, center(nearby), { steps: 6 });
    await page.clock.runFor(250);
    await expect(button).toBeVisible();
    await expect.poll(hoverText).toBe("Revised pick lists");
    await expect(sourcePage).toHaveValue("1");

    await text(right).evaluate(element => {
        const node = element.firstChild;
        if (!node) throw new Error("The cell text node is missing.");
        const range = element.ownerDocument.createRange();
        range.setStart(node, 0); range.setEnd(node, 7);
        const selection = element.ownerDocument.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
    });
    await expect.poll(hoverText).toBe("Revised");
    await page.mouse.move(nearby.x + nearby.width / 2, center(nearby), { steps: 5 });
    await button.click();
    await ready(page);
    await expect(sourcePage).toHaveValue("2");
    await expect(page.getByTestId("markdown-source-overlay").locator('polygon[data-markdown-source="pinned"]')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() =>
        [...(CSS.highlights.get("cu-markdown-pinned") ?? [])].map(range => range instanceof Range ? range.toString() : "").join("")))
        .toBe("Revised");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Revised");

    const clear = toolbar.getByRole("button", { name: "Clear location", exact: true });
    await expect(clear).toBeFocused();
    await expect(button).toHaveCount(0);
    const clearBounds = await bounds(clear);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await hoverMarkdown(pane.getByRole("cell", { name: "Dimensional checks" }), "Dimensional checks");
    await expect.poll(hoverText).toBe("Dimensional checks");
    await pane.getByRole("region", { name: "Markdown content" }).evaluate(element => { element.scrollTop = 28; });
    expect(await bounds(clear)).toEqual(clearBounds);
    await clear.click();
    await expect(sourcePage).toHaveValue("2");
    await expect(clear).toHaveCount(0);
    await expect(button).toHaveCount(0);

    await pane.getByRole("region", { name: "Markdown content" }).evaluate(element => { element.scrollTop = 0; });
    await hoverMarkdown(paragraph, "Visible");
    await expect(button).toHaveAttribute("title", "Locate in source and pin highlight · Page 1");
    expect(await paragraphAction(button)).toEqual(firstAction);
    expect(await button.locator("svg").innerHTML()).toBe(icon);
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await ready(page);
    await hoverMarkdown(paragraph, "Visible");
    await expect(button).toHaveAttribute("title", "Locate in source and pin highlight · Already in view");
    const initialCamera = await camera();
    await button.click();
    await expect(clear).toBeFocused();
    expect(await camera()).toEqual(initialCamera);

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await ready(page);
    await hoverMarkdown(right, "Revised pick lists");
    await expect(button).toHaveAttribute("title", "Locate in source and pin highlight · Already in view");
    const secondCamera = await camera();
    await button.click();
    await expect.poll(() => page.evaluate(() =>
        [...(CSS.highlights.get("cu-markdown-pinned") ?? [])].map(range => range instanceof Range ? range.toString() : "").join("")))
        .toBe("Revised pick lists");
    await expect(page.getByTestId("markdown-source-overlay").locator('polygon[data-markdown-source="pinned"]')).toHaveCount(1);
    expect(await camera()).toEqual(secondCamera);
});

test("Markdown selection locates offscreen words, pins exact text, and continues on other pages", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByLabel("Choose source file").setInputFiles(resolve("tests", "fixtures", "business-documents", "operations-review.pdf"));
    await ready(page);
    const markdown = "**First** word\n[Second](https://example.invalid) line\n\nOther";
    const word = (content: string, source: string) => ({ content, source,
        span: { offset: markdown.indexOf(content), length: content.length } });
    await uploadResult(page, syntheticResult(undefined, { contents: [{ kind: "document", unit: "inch", markdown,
        pages: [{ pageNumber: 1, width: 8.5, height: 11, words: [
            word("First", "D(1,1,9,0.6,0.15)"), word("word", "D(1,1.7,9,0.5,0.15)"), word("Other", "D(1,1,1,0.5,0.15)"),
        ] }, { pageNumber: 2, width: 8.5, height: 11, words: [
            word("Second", "D(2,1,8,0.7,0.15)"), word("line", "D(2,1.9,8,0.5,0.15)"),
        ] }],
    }] }), "select-markdown.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const zoom = page.getByRole("combobox", { name: "Zoom" });
    await zoom.selectOption("200");
    await ready(page);
    const paper = page.getByTestId("rendered-page");
    const source = page.getByRole("group", { name: "Source viewport", exact: true });
    const position = () => source.evaluate(element => [element.scrollTop, element.scrollLeft]);
    const start = { paper: await paper.boundingBox(), scroll: await position() };
    const article = pane.locator("article.cu-markdown");
    const firstParagraph = article.locator("p").first();
    const locator = pane.getByRole("button", { name: "Locate in source and pin highlight", exact: true });
    const words = (state: "preview" | "pinned") => page.getByTestId("markdown-source-overlay").locator(`polygon[data-markdown-source="${state}"]`);
    await hoverMarkdown(firstParagraph, "First");
    await expect(locator).toHaveAttribute("title", "Locate in source and pin highlight · Page 1");
    const firstLine = await firstParagraph.getByText("First", { exact: true }).boundingBox(), action = await locator.boundingBox();
    if (!firstLine || !action) throw new Error("The Markdown line and locator are not laid out.");
    expect(firstLine.x - (action.x + action.width)).toBeGreaterThanOrEqual(0);
    expect(firstLine.x - (action.x + action.width)).toBeLessThanOrEqual(6);
    await locator.hover();
    await expect(words("preview")).toHaveCount(2);
    await expect(locator).toBeVisible();
    await firstParagraph.evaluate(element => {
        const start = element.querySelector("strong [data-cu-markdown-text]")?.firstChild;
        const end = element.querySelector("a [data-cu-markdown-text]")?.firstChild;
        if (!start || !end) throw new Error("The selection endpoints are not rendered.");
        const range = document.createRange();
        range.setStart(start, 2);
        range.setEnd(end, 2);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
    });
    await hoverMarkdown(article.locator("p").last(), "Other");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("rst word Se");
    await expect(words("preview")).toHaveCount(2);
    await page.keyboard.press("Control+c");
    await expect.poll(() => page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        if (!item?.types.includes("text/html")) return null;
        const html = await (await item.getType("text/html")).text();
        return { text: await navigator.clipboard.readText(), strong: /<strong>rst<\/strong>/.test(html),
            internalMarkup: html.includes("data-cu-markdown-text") || html.includes("\u21b5") };
    })).toEqual({ text: "rst word\nSe", strong: true, internalMarkup: false });
    expect(await paper.boundingBox()).toEqual(start.paper);
    expect(await position()).toEqual(start.scroll);
    const pageNumber = page.getByRole("textbox", { name: "Page number" });
    await expect(pageNumber).toHaveValue("1");
    const markdownViewport = pane.getByRole("region", { name: "Markdown content", exact: true });
    await markdownViewport.focus();
    await page.keyboard.press("Tab");
    await expect(locator).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(pane.getByRole("link", { name: "Second" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(locator).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pane.getByRole("group", { name: "Markdown toolbar", exact: true })
        .getByRole("button", { name: "Clear location" })).toBeFocused();
    await expect(words("pinned")).toHaveCount(2);
    await expect.poll(() => position()).not.toEqual(start.scroll);
    await expect(pageNumber).toHaveValue("1");
    await expect(zoom).toHaveValue("200");
    await expect.poll(() => page.evaluate(() =>
        [...(CSS.highlights.get("cu-markdown-pinned") ?? [])].map(range => range instanceof Range ? range.toString() : "").join("")))
        .toBe("rst word\nSe");
    const nextPage = page.getByRole("button", { name: "Continues on page 2", exact: true });
    await nextPage.click();
    await ready(page);
    await expect(pageNumber).toHaveValue("2");
    await expect(words("pinned")).toHaveCount(1);
    await expect(zoom).toHaveValue("200");

    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await ready(page);
    await expect(words("pinned")).toHaveCount(2);
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await ready(page);
    await expect(words("pinned")).toHaveCount(1);
    const beforeClear = await position();
    await pane.getByRole("button", { name: "Clear location", exact: true }).click();
    await expect(page.getByTestId("markdown-source-overlay")).toHaveCount(0);
    await expect(pageNumber).toHaveValue("2");
    expect(await position()).toEqual(beforeClear);
    await expect.poll(() => page.evaluate(() => CSS.highlights.has("cu-markdown-pinned"))).toBe(false);

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await hoverMarkdown(article.locator("p").last(), "Other");
    await expect(page.getByTestId("markdown-source-overlay")).toHaveCount(0);
    await expect(pageNumber).toHaveValue("2");
    await locator.click();
    await ready(page);
    await expect(pageNumber).toHaveValue("1");
    await expect(words("pinned")).toHaveCount(1);
});

test("Markdown search navigates rendered occurrences, follows the source only on match change, and preserves focus", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByLabel("Choose source file").setInputFiles(resolve("tests", "fixtures", "business-documents", "operations-review.pdf"));
    await ready(page);
    const markdown = "**Alpha**\r\n[Beta](https://example.invalid/hidden)\r\n\r\nALPHA   beta\r\n\r\nAlpha Beta\r\n\r\n" +
        Array.from({ length: 85 }, (_, index) => `Filler paragraph ${index}.\n\n`).join("") + "Alpha Beta";
    const word = (text: string, offset: number, source: string) => ({ content: text, source, span: { offset, length: text.length } });
    const second = markdown.indexOf("ALPHA"), fourth = markdown.lastIndexOf("Alpha");
    await uploadResult(page, syntheticResult(undefined, { contents: [{ kind: "document", unit: "inch", markdown,
        pages: [{ pageNumber: 1, width: 8.5, height: 11, words: [
            word("Alpha", markdown.indexOf("Alpha"), "D(1,1,8,0.6,0.15)"),
            word("Beta", markdown.indexOf("Beta"), "D(1,1.7,8,0.5,0.15)"),
            word("Alpha", fourth, "D(1,1,9,0.6,0.15)"),
        ] }, { pageNumber: 2, width: 8.5, height: 11, words: [
            word("ALPHA", second, "D(2,1,8,0.7,0.15)"),
            word("beta", markdown.indexOf("beta", second), "D(2,1.9,8,0.5,0.15)"),
            word("Beta", markdown.lastIndexOf("Beta"), "D(2,2.5,9,0.5,0.15)"),
        ] }],
    }] }), "search-markdown.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const pageNumber = page.getByRole("textbox", { name: "Page number" });
    const zoom = page.getByRole("combobox", { name: "Zoom" });
    await zoom.selectOption("200");
    await ready(page);
    const source = page.getByRole("group", { name: "Source viewport", exact: true });
    const scroll = () => source.evaluate(element => [element.scrollTop, element.scrollLeft]);
    const originalScroll = await scroll();
    const search = pane.getByRole("searchbox", { name: "Search Markdown" });
    const status = pane.getByRole("status", { name: "Markdown search results" });
    const previous = pane.getByRole("button", { name: "Previous match", exact: true });
    const next = pane.getByRole("button", { name: "Next match", exact: true });
    const matchNumber = pane.getByRole("textbox", { name: "Match number", exact: true });
    const words = page.getByTestId("markdown-source-overlay").locator('polygon[data-markdown-source="search"]');
    const painted = (kind: "active" | "passive") => page.evaluate(name =>
        [...(CSS.highlights.get(name) ?? [])].map(range => range instanceof Range ? range.toString() : ""),
        kind === "active" ? "cu-markdown-search-active" : "cu-markdown-search");
    await expect(status).toHaveText("0 / 0");
    await expect(next).toBeDisabled();
    await search.fill("aLpHa bEtA");
    await expect(status).toHaveText("1 / 4");
    await expect(search).toBeFocused();
    await expect.poll(() => painted("active")).toEqual(["Alpha", "\r\n", "Beta"]);
    await expect.poll(() => painted("passive")).toEqual(["ALPHA   beta", "Alpha Beta", "Alpha Beta"]);
    await expect(words).toHaveCount(2);
    await expect(pageNumber).toHaveValue("1");
    await expect.poll(scroll).not.toEqual(originalScroll);
    await expect(zoom).toHaveValue("200");

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await ready(page);
    await expect(pageNumber).toHaveValue("2");
    await expect(words).toHaveCount(0);
    const manual = await scroll();
    await pane.getByRole("button", { name: "Markdown settings" }).click();
    const toggle = pane.getByRole("switch", { name: "Show line breaks" });
    await toggle.check();
    await toggle.press("Escape");
    await expect(status).toHaveText("1 / 4");
    await expect(pageNumber).toHaveValue("2");
    expect(await scroll()).toEqual(manual);

    await search.press("Enter");
    await expect(status).toHaveText("2 / 4");
    await expect(search).toBeFocused();
    await expect(pageNumber).toHaveValue("2");
    await expect(words).toHaveCount(2);
    await expect.poll(() => painted("active")).toEqual(["ALPHA   beta"]);
    await matchNumber.fill("5");
    await matchNumber.press("Enter");
    await expect(matchNumber).toHaveAttribute("aria-invalid", "true");
    await expect(status).toHaveText("2 / 4");
    await matchNumber.fill("3");
    await matchNumber.press("Enter");
    await expect(status).toHaveText("3 / 4");
    await expect(words).toHaveCount(0);
    await expect(pageNumber).toHaveValue("2");
    await next.click();
    await expect(status).toHaveText("4 / 4");
    await expect(words).toHaveCount(1);
    await expect(pageNumber).toHaveValue("2");
    const visible = pane.locator(".cu-markdown p").last();
    await expect(visible).toBeInViewport();
    await search.press("Enter");
    await expect(status).toHaveText("1 / 4");
    await ready(page);
    await expect(pageNumber).toHaveValue("1");
    await expect(zoom).toHaveValue("200");
    await expect(words).toHaveCount(2);

    const article = pane.locator("article.cu-markdown");
    await article.locator("p").first().evaluate(element => window.getSelection()?.selectAllChildren(element));
    await page.keyboard.press("Control+c");
    await expect.poll(() => page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        if (!item?.types.includes("text/html")) return null;
        const html = await (await item.getType("text/html")).text();
        return { text: (await navigator.clipboard.readText()).replaceAll("\r\n", "\n"),
            clean: !/data-cu-markdown|<mark|↵/.test(html), strong: html.includes("<strong>Alpha</strong>") };
    })).toEqual({ text: "Alpha\nBeta", clean: true, strong: true });
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await search.press("Shift+Enter");
    await expect(status).toHaveText("4 / 4");
    await expect(words).toHaveCount(1);
    await expect(pageNumber).toHaveValue("1");
    await previous.click();
    await expect(status).toHaveText("3 / 4");
    await search.fill("hidden");
    await expect(status).toHaveText("0 / 0");
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();
    await search.fill("↵");
    await expect(status).toHaveText("0 / 0");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect.poll(() => painted("active")).toEqual([]);
    await expect.poll(() => painted("passive")).toEqual([]);
    await expect(words).toHaveCount(0);
});

test("Markdown search opens only disclosures hiding the active match", async ({ page }) => {
    const markdown = "Earlier paragraph.\n\n".repeat(65) + [
        "<details><summary>Outer section</summary><details><summary>Inner section</summary><p>Needle inside</p></details></details>",
        "<details><summary>Needle in heading</summary><p>Already findable by heading.</p></details>",
        "<details><summary>Final section</summary><p>Needle at the end</p></details>",
        "<details><summary>Unrelated section</summary><p>Independent content.</p></details>",
    ].join("\n\n");
    await uploadResult(page, syntheticResult(markdown), "search-folded-markdown.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const search = pane.getByRole("searchbox", { name: "Search Markdown" });
    const status = pane.getByRole("status", { name: "Markdown search results" });
    const disclosures = pane.locator("article.cu-markdown > details");
    await expect(disclosures).toHaveCount(4);
    const outer = disclosures.nth(0), inner = outer.locator("details");
    const heading = disclosures.nth(1), final = disclosures.nth(2), unrelated = disclosures.nth(3);
    await expect(outer).toHaveJSProperty("open", false);
    await expect(inner).toHaveJSProperty("open", false);

    await search.fill("Needle");
    await expect(status).toHaveText("1 / 3");
    await expect(outer).toHaveJSProperty("open", true);
    await expect(inner).toHaveJSProperty("open", true);
    await expect(inner.getByText("Needle inside")).toBeInViewport({ ratio: 1 });
    await expect(final).toHaveJSProperty("open", false);
    await expect(search).toBeFocused();

    await search.press("Enter");
    await expect(status).toHaveText("2 / 3");
    await expect(heading.getByText("Needle in heading")).toBeInViewport({ ratio: 1 });
    await expect(heading).toHaveJSProperty("open", false);
    await expect(final).toHaveJSProperty("open", false);
    await expect(search).toBeFocused();

    const position = pane.getByRole("textbox", { name: "Match number", exact: true });
    await position.fill("3");
    await position.press("Enter");
    await expect(status).toHaveText("3 / 3");
    await expect(final).toHaveJSProperty("open", true);
    await expect(final.getByText("Needle at the end")).toBeInViewport({ ratio: 1 });
    await expect(unrelated).toHaveJSProperty("open", false);
    await expect(pane.getByRole("alert")).toHaveCount(0);
});

test("Markdown search reaches paginated virtual blocks and deep rows, columns and long cells", async ({ page }) => {
    const columns = 44, rows = 108;
    const markdown = `# Initial\n\n${"draft ".repeat(8_400)}\n\n<!-- PageBreak -->\n\n` +
        `${"more draft text ".repeat(3_600)}CrossFragmentTarget\n\n<table>${Array.from({ length: rows }, (_, row) =>
            `<tr>${Array.from({ length: columns }, (_, column) =>
                `<td>${row === rows - 1 && column === columns - 1 ? `${"Long cell ".repeat(600)}DeepCellTarget` : "Entry"}</td>`).join("")}</tr>`,
        ).join("")}</table>`;
    await uploadResult(page, syntheticResult(markdown), "search-virtual-markdown.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    const search = pane.getByRole("searchbox", { name: "Search Markdown" });
    const status = pane.getByRole("status", { name: "Markdown search results" });
    await search.fill("CrossFragmentTarget");
    await expect(status).toHaveText("1 / 1");
    await expect(pane.getByRole("textbox", { name: "Markdown page number" })).toHaveValue("2");
    const activeRects = () => page.evaluate(() => {
        const highlight = CSS.highlights.get("cu-markdown-search-active");
        return [...(highlight ?? [])].flatMap(range => {
            if (!(range instanceof Range)) return [];
            const hit = range.getBoundingClientRect();
            const text = range.startContainer.parentElement;
            let visible = hit.width > 0 && hit.height > 0 && hit.left >= 0 && hit.top >= 0 &&
                hit.right <= innerWidth && hit.bottom <= innerHeight;
            for (let element = text?.parentElement; element && element !== document.body; element = element.parentElement) {
                if (!element.matches(".cu-rich-result-scroll, .cu-markdown-table-scroll, .cu-markdown-cell-scroll")) continue;
                const clip = element.getBoundingClientRect();
                visible &&= hit.top >= clip.top && hit.bottom <= clip.bottom && hit.left >= clip.left && hit.right <= clip.right;
            }
            return [{ text: range.toString(), visible }];
        });
    });
    await expect.poll(activeRects, { timeout: 15_000 }).toEqual([{ text: "CrossFragmentTarget", visible: true }]);
    await search.fill("DeepCellTarget");
    await expect(status).toHaveText("1 / 1");
    await expect.poll(activeRects, { timeout: 15_000 }).toEqual([{ text: "DeepCellTarget", visible: true }]);
    await expect(search).toBeFocused();
    await expect(pane.locator("tbody tr[data-markdown-row]")).not.toHaveCount(rows);
});

test("large CU Markdown reaches its last page and preserves that page across result tabs", async ({ page }) => {
    const pane = page.getByRole("region", { name: "Extraction results" });
    const markdown = Array.from({ length: 41 }, (_, index) =>
        `# Large page ${index + 1}\n\n${"Saved document text.\n\n".repeat(80)}\n\n<table><tr><td>Page ${index + 1} cell</td></tr></table>\n`)
        .join("\n<!-- PageBreak -->\n\n");
    await page.getByRole("textbox", { name: "Page number", exact: true }).fill("4");
    await page.getByRole("textbox", { name: "Page number", exact: true }).press("Enter");
    await ready(page);
    await uploadResult(page, syntheticResult(markdown), "large-paged-markdown.json");
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Large page 1", exact: true })).toBeVisible();
    await expect(pane.locator(".cu-markdown table")).toHaveCount(1);
    const pagination = pane.getByRole("group", { name: "Markdown pagination", exact: true });
    await expect(pane.locator(".cu-results-footer")).toHaveCount(0);
    await expect(pagination.locator(".cu-page-controls").getByRole("button")).toHaveCount(2);
    const input = pagination.getByRole("textbox", { name: "Markdown page number", exact: true });
    for (const viewport of [{ width: 1030, height: 760 }, { width: 1440, height: 1000 }]) {
        await page.setViewportSize(viewport);
        await ready(page);
        const bar = await pagination.boundingBox();
        const source = await page.getByRole("group", { name: "Source document toolbar", exact: true }).boundingBox();
        const paneBounds = await pane.boundingBox();
        const controls = await pagination.locator(".cu-page-controls").boundingBox();
        const query = pagination.getByRole("searchbox", { name: "Search Markdown" });
        const navigation = pagination.getByRole("group", { name: "Markdown match navigation" });
        const search = await query.boundingBox();
        const match = await navigation.boundingBox();
        const settings = await pagination.getByRole("button", { name: "Markdown settings" }).boundingBox();
        if (!bar || !source || !paneBounds || !controls || !search || !match || !settings) {
            throw new Error("The document toolbars are not laid out.");
        }
        expect(bar.height).toBe(44);
        expect(Math.abs(bar.y + bar.height - source.y - source.height)).toBeLessThanOrEqual(1);
        expect(search.width).toBeGreaterThanOrEqual(80);
        expect(search.x + search.width).toBeLessThanOrEqual(controls.x);
        expect(controls.x + controls.width).toBeLessThanOrEqual(match.x);
        expect(match.x + match.width).toBeLessThanOrEqual(settings.x);
        expect(settings.x + settings.width).toBeLessThanOrEqual(paneBounds.x + paneBounds.width);
        await query.fill("Saved document text.");
        await expect(navigation.getByRole("status")).toHaveText("1 / 3,280");
        const populatedSearch = await query.boundingBox();
        const populatedPages = await pagination.locator(".cu-page-controls").boundingBox();
        const manyMatches = await navigation.boundingBox();
        if (!populatedSearch || !populatedPages || !manyMatches) throw new Error("The populated Markdown toolbar is not laid out.");
        expect(populatedSearch.width).toBeGreaterThanOrEqual(80);
        expect(populatedSearch.x + populatedSearch.width).toBeLessThanOrEqual(populatedPages.x);
        expect(populatedPages.x + populatedPages.width).toBeLessThanOrEqual(manyMatches.x);
        expect(manyMatches.x + manyMatches.width).toBeLessThanOrEqual(settings.x);
        await query.press("Escape");
        for (const control of [page.getByRole("textbox", { name: "Page number", exact: true }), input]) {
            await pane.getByRole("tab", { name: "Markdown", exact: true }).focus();
            await page.locator(".prototype-banner").hover();
            await expect(control).toBeEnabled();
            const bounds = await control.boundingBox();
            const normal = await control.evaluate(element => {
                const style = getComputedStyle(element);
                const toolbar = element.closest(".cu-source-view-toolbar");
                if (!toolbar) throw new Error("The page input toolbar is unavailable.");
                const color = style.boxShadow.match(/rgba?\([^)]+\)/)?.[0];
                const offset = style.boxShadow.replace(/rgba?\([^)]+\)/, "").match(/-?[\d.]+px/g)?.[1];
                if (!color || offset === undefined || !style.boxShadow.includes("inset")) throw new Error("The page input hairline is unavailable.");
                return { color, shadow: style.boxShadow, offset,
                    lineHeight: Math.abs(Number.parseFloat(offset)), background: getComputedStyle(toolbar).backgroundColor,
                    fill: style.backgroundColor, frame: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor] };
            });
            expect(normal.lineHeight).toBeGreaterThan(0);
            expect(normal.lineHeight).toBeLessThan(1);
            expect(normal.fill).toBe("rgba(0, 0, 0, 0)");
            expect(normal.frame.every(color => color === "rgba(0, 0, 0, 0)")).toBe(true);
            expect(contrast(normal.color, normal.background)).toBeGreaterThanOrEqual(3);
            await control.hover();
            expect(await control.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe(normal.shadow);
            expect(await control.evaluate(element => getComputedStyle(element).boxShadow)).toContain(normal.offset);
            expect(await control.boundingBox()).toEqual(bounds);
            await control.click();
            await expect(control).toBeFocused();
            await expect(control).toHaveCSS("outline-style", "none");
            expect(await control.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe(normal.shadow);
            await control.press("Tab");
            const next = control === input
                ? pagination.getByRole("button", { name: "Next Markdown page", exact: true })
                : page.getByRole("button", { name: "Next page", exact: true });
            await expect(next).toBeFocused();
            await expect(next).toHaveCSS("outline-style", "solid");
            expect(await next.evaluate(element => Number.parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThanOrEqual(2);
            await page.keyboard.press("Shift+Tab");
            await expect(control).toBeFocused();
            await expect(control).toHaveCSS("outline-style", "none");
            const focusColors = await control.evaluate(element => {
                const style = getComputedStyle(element);
                const line = style.boxShadow.match(/rgba?\([^)]+\)/)?.[0];
                if (!line) throw new Error("The focused page input hairline is unavailable.");
                return { line, caret: style.caretColor };
            });
            expect(focusColors.line).not.toBe(normal.color);
            expect(contrast(focusColors.line, normal.background)).toBeGreaterThanOrEqual(3);
            expect(contrast(focusColors.caret, normal.background)).toBeGreaterThanOrEqual(4.5);
            expect(await control.evaluate(element => getComputedStyle(element).boxShadow)).toContain(normal.offset);
            expect(await control.boundingBox()).toEqual(bounds);
        }
        const scroll = pane.locator(".cu-rich-result-scroll");
        expect(await scroll.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
        await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
        expect(await pagination.boundingBox()).toEqual(bar);
    }
    await input.fill("41");
    await input.press("Enter");
    await expect(pane.getByRole("heading", { name: "Large page 41", exact: true })).toBeVisible();
    await expect(pane.getByRole("table")).toContainText("Page 41 cell");
    await expect(page.getByRole("textbox", { name: "Page number", exact: true })).toHaveValue("4");
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await pane.getByRole("tab", { name: "Markdown", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Large page 41", exact: true })).toBeVisible();
    await expect(pane.getByRole("alert")).toHaveCount(0);
});

test("GA and Preview derive Studio tabs from selected content without changing the source or inventing renderers", async ({ page }) => {
    const pane = page.getByRole("region", { name: "Extraction results" });
    await expect(pane.getByRole("tab", { includeHidden: true })).toHaveText(["Fields", "Markdown", "Paragraphs", "Info", "Result"]);
    await expect(pane.locator('[role="tab"][disabled]')).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: /version/i })).toHaveCount(0);

    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
    await ready(page);
    await rotateSource(page);
    await ready(page);
    const zoom = await page.getByLabel("Zoom percentage").textContent();
    const bounds = await page.getByTestId("rendered-page").boundingBox();
    if (!bounds) throw new Error("The source frame is unavailable.");

    await uploadResult(page, {
        status: "Succeeded",
        result: {
            apiVersion: "2026-06-01-preview",
            analyzerId: "synthetic-preview-tabs",
            futureProperty: { retained: false },
            contents: [{
                kind: "document", unit: "pixel",
                pages: [{ pageNumber: 1, width: 1743, height: 878 }],
                fields: { False: { type: "boolean", valueBoolean: false } },
                markdown: "# Synthetic Preview tabs",
                paragraphs: [{ content: "Synthetic paragraph" }],
                tables: [{ rowCount: 1, columnCount: 1, cells: [{ rowIndex: 0, columnIndex: 0, content: "Synthetic cell" }] }],
                figures: [{ id: "synthetic-figure" }],
                signatures: [{ id: "synthetic-signature" }],
                metadata: { Author: "Synthetic metadata" },
            }, {
                kind: "document", fields: {}, markdown: " \n",
                paragraphs: [], tables: [], figures: null, signatures: [], metadata: {},
            }],
        },
        usage: { units: 0 },
    }, "synthetic-preview-tabs.json");
    await expect(pane.getByRole("tab", { includeHidden: true })).toHaveText([
        "Fields", "Markdown", "Paragraphs", "Figures", "Signatures", "Info", "Result",
    ]);
    await pane.getByRole("tab", { name: "Fields", exact: true }).press("End");
    await expect(pane.getByRole("tab", { name: "Result", exact: true })).toBeFocused();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON" })).toBeVisible();
    await expect(pane.locator('[data-json-path="/usage"] > .cu-json-toggle')).toBeVisible();
    await pane.locator('[data-json-path="/result"] > .cu-json-toggle').click();
    await expect(pane.locator('[data-json-path="/result/futureProperty"]')).toBeVisible();
    await pane.getByRole("tab", { name: "Result", exact: true }).press("ArrowLeft");
    await expect(pane.getByRole("table", { name: "Result information" })).toBeVisible();
    await expect(page.getByLabel("Zoom percentage")).toHaveText(zoom ?? "");
    const afterSwitch = await page.getByTestId("rendered-page").boundingBox();
    expect(afterSwitch?.width).toBeCloseTo(bounds.width, 1);
    expect(afterSwitch?.height).toBeCloseTo(bounds.height, 1);
    expect(afterSwitch?.x).toBeCloseTo(bounds.x, 1);
    expect(afterSwitch?.y).toBeCloseTo(bounds.y, 1);

    const picker = pane.getByRole("button", { name: "Result contents", exact: true });
    await picker.focus();
    await selectContent(pane, 1);
    await expect(pane.getByRole("tab")).toHaveText(["Info", "Result"]);
    await expect(pane.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(picker).toBeFocused();
    await selectContent(pane, 0);
    await expect(pane.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");

    await page.getByRole("button", { name: "Receipt PNG", exact: true }).click();
    await ready(page);
    await expect(pane.getByRole("tab", { includeHidden: true })).toHaveText(["Fields", "Markdown", "Paragraphs", "Info", "Result"]);
    await expect(pane.getByRole("tab", { name: "Figures", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Signatures", exact: true })).toHaveCount(0);
});

test("malformed detail values produce visible warnings while valid fields and original Result remain inspectable", async ({ page }) => {
    await uploadResult(page, {
        apiVersion: "2026-06-01-preview",
        contents: [{
            kind: "document",
            fields: { Name: { type: "string", valueString: "Retained field" } },
            paragraphs: "not an array",
            metadata: { Invalid: 42 },
        }],
    }, "synthetic-malformed-details.json");
    const pane = page.getByRole("region", { name: "Extraction results" });
    await expect(pane.getByRole("tab")).toHaveText(["Fields", "Info", "Result"]);
    await expect(pane.locator(".cu-field-value")).toHaveText("Retained field");
    await pane.locator(".cu-issues summary").click();
    await expect(pane.locator(".cu-issues")).toContainText("invalid-content-detail");
    await expect(pane.locator(".cu-issues")).toContainText("/contents/0/metadata/Invalid");
    await pane.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(pane.getByRole("table", { name: "Result information", exact: true }).getByText("42", { exact: true })).toBeVisible();
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON" })).toBeVisible();
    await expect(page.getByTestId("rendered-page")).toBeVisible();
});
