import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { inspectJson } from "../../frontend/src/model/resultLimits";
import { contrast, expandField, openFieldsSettings, ready, selectContent } from "./viewerAssertions";
import { reviewPdf, standardFontPdf } from "./pdfFixtures";

const host = `/@fs/${resolve("tests", "e2e", "source-inputs.html").replaceAll("\\", "/")}`;
const cli = `/@fs/${resolve("frontend", "app", "index.html").replaceAll("\\", "/")}`;
const fixture = (name: string) => readFileSync(resolve("tests", "fixtures", "labels", name));
const text = (valueString: string) => ({ type: "string", valueString });
const roots = (page: Page) => page.locator('.cu-fields-table > tbody > tr[aria-level="1"]');

async function openCli(page: Page, result: unknown, labels: unknown, initialOrder: unknown) {
    let order = initialOrder;
    const writes: unknown[] = [];
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: "./source/invoice.pdf", name: "invoice.pdf", result, labels, fieldOrderUrl: "./field-order",
    } }));
    await page.route("**/frontend/app/source/invoice.pdf", route => route.fulfill({
        contentType: "application/pdf", body: fixture("invoice.pdf"),
    }));
    await page.route("**/frontend/app/field-order", async route => {
        if (route.request().method() === "PUT") {
            order = route.request().postDataJSON();
            writes.push(order);
            await route.fulfill({ status: 204 });
        } else {
            expect(route.request().method()).toBe("GET");
            await route.fulfill({ json: order });
        }
    });
    await page.goto(cli);
    return writes;
}

test("CLI displays Markdown in place of an unsupported source without requesting the file", async ({ page }) => {
    const result = { status: "Succeeded", result: { apiVersion: "2027-01-01", contents: [
        { kind: "document", markdown: "# Extracted notes" },
    ] } };
    const sourceRequests: string[] = [];
    page.on("request", request => {
        if (new URL(request.url()).pathname.includes("/frontend/app/source/")) sourceRequests.push(request.url());
    });
    await page.route("**/frontend/app/session.json", route => route.fulfill({
        json: { source: null, name: "notes.docx", result },
    }));
    await page.goto(cli);
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const notice = source.getByRole("status").filter({ hasText: /^Source preview unavailable\. Showing Markdown\.$/ });
    const markdown = source.getByRole("heading", { name: "Extracted notes", exact: true });
    await expect(notice).toBeVisible();
    await expect(markdown).toBeVisible();
    const colors = await notice.evaluate(element => {
        const { color, backgroundColor } = getComputedStyle(element);
        return { color, backgroundColor };
    });
    expect(contrast(colors.color, colors.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    const [sourceBox, noticeBox, markdownBox] = await Promise.all([source.boundingBox(), notice.boundingBox(), markdown.boundingBox()]);
    if (!sourceBox || !noticeBox || !markdownBox) throw new Error("The result-only source layout is not visible.");
    expect(noticeBox.y).toBe(sourceBox.y);
    expect(noticeBox.height).toBeLessThanOrEqual(40);
    expect(markdownBox.y).toBeGreaterThanOrEqual(noticeBox.y + noticeBox.height);
    await expect(source.getByRole("group", { name: "Source document toolbar", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Markdown", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON", exact: true })).toBeVisible();
    await expect(markdown).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(sourceRequests).toEqual([]);
});

test("CLI ZIP member preview follows the exact path and does not locate another member's geometry", async ({ page }) => {
    const pdf = (path: string, markdown: string) => ({
        kind: "document", unit: "inch", path, markdown,
        pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
        paragraphs: [{ content: markdown, source: "D(1,1,1,1,0.2)" }],
    });
    const first = "input1/a/report.pdf", second = "input1/nested.zip/report.pdf";
    const deeper = "input1/nested.zip/deeper.zip/report.pdf";
    const routes: [string, Buffer][] = [
        ["./archive-source/1/report.pdf", standardFontPdf()], ["./archive-source/3/report.pdf", reviewPdf()],
    ];
    const fetched: string[] = [];
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: null, name: "files.zip", contentSources: { [first]: routes[0]![0], [second]: routes[1]![0] },
        result: { status: "Succeeded", result: { apiVersion: "2027-01-01", contents: [
            { kind: "document", path: "input1", markdown: " \n\t" }, pdf(first, "First report"),
            pdf(deeper, "Nested result only"), pdf(second, "Second report"),
        ] } },
    } }));
    for (const [url, body] of routes) {
        await page.route(`**/frontend/app/${url.slice(2)}`, route => {
            fetched.push(url);
            return route.fulfill({ contentType: "application/pdf", body });
        });
    }
    await page.goto(cli);
    const picker = page.getByRole("button", { name: "Result contents", exact: true });
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const canvas = page.getByTestId("source-canvas");
    const unavailable = source.getByRole("status").filter({ hasText: /^Source preview unavailable\./ });
    const sourceToolbar = source.getByRole("group", { name: "Source document toolbar", exact: true });
    const markdownTab = pane.getByRole("tab", { name: "Markdown", exact: true });
    await expect(unavailable).toHaveText("Source preview unavailable.");
    await expect(source.getByRole("heading", { name: "No Markdown returned", exact: true })).toBeVisible();
    expect(fetched).toEqual([]);
    await selectContent(pane, 1);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(source.getByLabel("Source information")).toContainText("1 page");
    expect(fetched).toEqual([routes[0]![0]]);

    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    for (const path of ["/result", "/result/contents", "/result/contents/3",
        "/result/contents/3/paragraphs", "/result/contents/3/paragraphs/0"]) {
        await pane.locator(`[data-json-path="${path}"] > .cu-json-toggle`).click();
    }
    const otherSource = pane.locator('[data-json-path="/result/contents/3/paragraphs/0/source"]');
    await otherSource.hover();
    await expect(otherSource.getByRole("status")).toContainText("Select this contents entry");
    await expect(page.getByTestId("json-source-overlay")).toHaveCount(0);

    await markdownTab.click();
    await expect(pane.getByText("First report", { exact: true })).toBeVisible();
    await picker.click();
    const deeperItem = pane.getByRole("treeitem", { name: `2: ${deeper}`, exact: true });
    await expect(deeperItem.getByText("Result only", { exact: true })).toBeVisible();
    const nestedItem = pane.getByRole("treeitem", { name: `3: ${second}`, exact: true });
    await expect(nestedItem).toBeVisible();
    await expect(nestedItem.getByText("Result only", { exact: true })).toHaveCount(0);
    await selectContent(pane, 2);
    await expect(unavailable).toHaveText("Source preview unavailable. Showing Markdown.");
    await expect(canvas).not.toBeVisible();
    await expect(source.getByText("Nested result only", { exact: true })).toBeVisible();
    await expect(sourceToolbar).toHaveCount(0);
    await expect(markdownTab).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Paragraphs", exact: true })).toHaveAttribute("aria-selected", "true");
    expect(fetched).toHaveLength(1);

    await selectContent(pane, 3);
    await expect(unavailable).toHaveCount(0);
    await expect(sourceToolbar).toBeVisible();
    await expect(source.getByLabel("Source information")).toContainText("2 pages");
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await markdownTab.click();
    await expect(pane.getByText("Second report", { exact: true })).toBeVisible();
    await source.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await selectContent(pane, 1);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(source.getByLabel("Source information")).toContainText("1 page");
    expect(fetched).toEqual([routes[0]![0], routes[1]![0], routes[0]![0]]);
});

test("labeled Fields honor saved host order, emit changes and retain them across viewer sessions", async ({ page }) => {
    await page.goto(host);
    await page.getByRole("checkbox", { name: "Controlled field order", exact: true }).check();
    await page.getByRole("checkbox", { name: "Include PDF labels", exact: true }).check();
    await page.getByRole("button", { name: "Load PDF", exact: true }).click();
    const viewer = page.locator(".cu-viewer");
    const roots = viewer.locator('.cu-fields-table > tbody > tr[aria-level="1"]');
    await expect(roots.first()).toHaveAttribute("data-comparison-path", "/InvoiceId");
    await viewer.getByRole("button", { name: "InvoiceId", exact: true }).press("Alt+ArrowDown");
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":1');
    await expect(roots.first()).toHaveAttribute("data-comparison-path", "/CustomerName");
    await page.getByRole("button", { name: "Unmount viewer", exact: true }).click();
    await page.getByRole("button", { name: "Mount viewer", exact: true }).click();
    await expect(roots.first()).toHaveAttribute("data-comparison-path", "/CustomerName");
    await page.getByRole("checkbox", { name: "Handle order changes", exact: true }).uncheck();
    await viewer.getByRole("button", { name: "CustomerName", exact: true }).press("Alt+ArrowDown");
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":1');
    const readOnly = await openFieldsSettings(viewer);
    await expect(readOnly.getByRole("button", { name: "Reset Field Order", exact: true })).toBeDisabled();
    await page.getByRole("checkbox", { name: "Handle order changes", exact: true }).check();
    const settings = await openFieldsSettings(viewer);
    await settings.getByRole("button", { name: "Reset Field Order", exact: true }).click();
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":2');
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("cu-viewer:review:v1:")))).toEqual([]);
    await page.getByRole("button", { name: "Inspect caller data", exact: true }).click();
    await expect(page.getByTestId("caller-result-unchanged")).toHaveText("true");
});

test("CLI label comparison saves real invoice order to the host and restores it after reload", async ({ page }) => {
    const result: unknown = JSON.parse(fixture("invoice.pdf.result.json").toString("utf8"));
    const labels: unknown = JSON.parse(fixture("invoice.pdf.labels.json").toString("utf8"));
    const writes = await openCli(page, result, labels, { $root: ["/VendorAddress", "/CustomerAddress"] });
    await ready(page);
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/VendorAddress");
    expect(writes).toHaveLength(0);
    const customer = page.locator('tr[data-comparison-path="/CustomerAddress"]');
    const vendor = page.locator('tr[data-comparison-path="/VendorAddress"]');
    await customer.hover();
    await customer.getByRole("button", { name: "Reorder CustomerAddress", exact: true }).dragTo(vendor, {
        targetPosition: { x: 48, y: 1 },
    });
    await expect.poll(() => writes.length).toBe(1);
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/CustomerAddress");
    expect(writes[0]).toEqual({ $root: await roots(page).evaluateAll(rows => rows.map(row => row.getAttribute("data-comparison-path"))) });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await ready(page);
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/CustomerAddress");
    expect(writes).toHaveLength(1);
    const settings = await openFieldsSettings(page);
    await settings.getByRole("button", { name: "Reset Field Order", exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]).toEqual({});
    await page.reload();
    await ready(page);
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/AmountDue");
    expect(writes).toHaveLength(2);
});

test("CLI restores and saves field order when valid labels exceed the synchronous JSON budget", async ({ page }) => {
    const result = { apiVersion: "2025-11-01", contents: [{ kind: "document", fields: { A: text("A"), B: text("B") } }] };
    const labels = { fieldLabels: {
        A: text("A"),
        LabelOnly: text("Label only"),
        Rows: { type: "array", valueArray: Array.from({ length: 2400 }, () => ({
            type: "object", valueObject: { Item: text("A"), Qty: { type: "number", valueNumber: 1 } },
        })) },
    } };
    expect(Buffer.byteLength(JSON.stringify(labels))).toBeLessThan(500_000);
    expect(inspectJson(labels).status).toBe("limit");
    const writes = await openCli(page, result, labels, { $root: ["/B", "/LabelOnly", "/A"] });
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/B");
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(writes).toHaveLength(0);
    await page.getByRole("button", { name: "LabelOnly", exact: true }).press("Alt+ArrowUp");
    await expect.poll(() => writes.at(0)).toEqual({ $root: ["/LabelOnly", "/B", "/A", "/Rows"] });
    await page.reload();
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/LabelOnly");
    expect(writes).toHaveLength(1);
});

test("CLI projects saved order per content and retains label-only and object order when saving another content", async ({ page }) => {
    const result = { apiVersion: "2025-11-01", contents: [
        { kind: "document", fields: { A: text("A"), Group: {
            type: "object", valueObject: { Left: text("left"), Right: text("right") },
        }, B: text("B") } },
        { kind: "document", fields: { A: text("A"), Group: text("now scalar"), B: text("B") } },
    ] };
    const labels = { fieldLabels: { LabelOnly: text("Label only"), Group: {
        type: "object", valueObject: { Left: text("left"), LabelChild: text("Label child"), Right: text("right") },
    } } };
    const saved = {
        $root: ["/LabelOnly", "/A", "/Group", "/B"],
        "/Group": ["/Group/Right", "/Group/LabelChild", "/Group/Left"],
    };
    const writes = await openCli(page, result, labels, saved);
    const groupChildren = page.locator('tr[data-comparison-path^="/Group/"]');
    await expandField(page, "Group");
    await expect(groupChildren.first()).toHaveAttribute("data-comparison-path", "/Group/Right");
    expect(writes).toHaveLength(0);
    await page.getByRole("button", { name: "LabelChild", exact: true }).press("Alt+ArrowUp");
    const updatedGroup = ["/Group/LabelChild", "/Group/Right", "/Group/Left"];
    await expect.poll(() => writes.at(0)).toEqual({ ...saved, "/Group": updatedGroup });

    await selectContent(page, 1);
    await expect(page.getByRole("button", { name: "B", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "B", exact: true }).press("Alt+ArrowUp");
    await expect.poll(() => writes.at(1)).toEqual({ $root: ["/LabelOnly", "/A", "/B", "/Group"], "/Group": updatedGroup });
    await page.reload();
    await expect(roots(page).first()).toHaveAttribute("data-comparison-path", "/LabelOnly");
    await expect(roots(page).nth(2)).toHaveAttribute("data-comparison-path", "/B");
    await expandField(page, "Group");
    await expect(groupChildren.first()).toHaveAttribute("data-comparison-path", "/Group/LabelChild");
    expect(writes).toHaveLength(2);
});

test("CLI keeps extracted Fields order writable when adjacent labels fail typed-value validation", async ({ page }) => {
    const result = { apiVersion: "2025-11-01", contents: [{ kind: "document", fields: { A: text("A"), B: text("B") } }] };
    const labels = { fieldLabels: { A: { type: "string", valueNumber: 123 } } };
    const writes = await openCli(page, result, labels, { $root: ["/B", "/A"] });
    await expect(page.getByRole("alert").filter({ hasText: "Labels could not be read" })).toBeVisible();
    const extracted = page.locator('tr[data-field-depth="0"]');
    await expect(extracted.first()).toHaveAttribute("data-field-id", "/contents/0/fields/B");
    await page.getByRole("button", { name: "A", exact: true }).press("Alt+ArrowUp");
    await expect.poll(() => writes.at(0)).toEqual({ $root: ["/A", "/B"] });
});

test("UI6 controlled order renders host changes, is read-only without a handler and preserves caller JSON", async ({ page }) => {
    await page.goto(host);
    await page.getByRole("checkbox", { name: "Controlled field order", exact: true }).check();
    await page.getByRole("button", { name: "Load PDF", exact: true }).click();
    const viewer = page.locator(".cu-viewer");
    await expect(viewer.getByRole("button", { name: "Zoom in", exact: true })).toBeEnabled({ timeout: 15000 });
    const roots = viewer.locator('.cu-fields-table > tbody > tr[data-field-depth="0"]');
    await expect(roots.first()).toHaveAttribute("data-field-id", "/contents/0/fields/InvoiceId");
    const position = viewer.locator(".cu-field-navigation > span");
    const selected = viewer.getByRole("button", { name: "InvoiceId", exact: true });
    await expect(position).toHaveText("— / 73 fields");
    await selected.click();
    await expect(position).toHaveText("1 / 73 fields");
    await viewer.getByRole("button", { name: "InvoiceId", exact: true }).press("Alt+ArrowDown");
    await expect(roots.first()).toHaveAttribute("data-field-id", "/contents/0/fields/CustomerName");
    await expect(position).toHaveText("2 / 73 fields");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":1');
    await page.getByRole("checkbox", { name: "Handle order changes", exact: true }).uncheck();
    await viewer.getByRole("button", { name: "InvoiceId", exact: true }).press("Alt+ArrowUp");
    await expect(roots.first()).toHaveAttribute("data-field-id", "/contents/0/fields/CustomerName");
    await expect(position).toHaveText("2 / 73 fields");
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":1');
    const readOnlySettings = await openFieldsSettings(viewer);
    await expect(readOnlySettings.getByRole("switch", { name: "Use Customized Field Order", exact: true })).toHaveCount(0);
    await expect(readOnlySettings.getByRole("button", { name: "Reset Field Order", exact: true })).toBeDisabled();
    await expect(readOnlySettings.getByRole("button", { name: "Reset Field Order", exact: true }))
        .toHaveAttribute("title", /Field order is read-only/);
    await page.getByRole("checkbox", { name: "Handle order changes", exact: true }).check();
    const settings = await openFieldsSettings(viewer);
    await settings.getByRole("button", { name: "Reset Field Order", exact: true }).click();
    await settings.getByRole("button", { name: "Close fields settings", exact: true }).click();
    await expect(position).toHaveText("13 / 73 fields");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":2');
    await viewer.getByRole("button", { name: "Next field", exact: true }).click();
    await expect(position).toHaveText("14 / 73 fields");
    await viewer.getByRole("button", { name: "Previous field", exact: true }).click();
    await expect(position).toHaveText("13 / 73 fields");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Inspect caller data", exact: true }).click();
    await expect(page.getByTestId("caller-result-unchanged")).toHaveText("true");
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("cu-viewer:review:v1:")))).toEqual([]);
});

test("UI6 two embedded viewers have unique IDs and isolated menus, pins, focus and clear intents", async ({ page }) => {
    await page.goto(host);
    await page.getByRole("combobox", { name: "Source input", exact: true }).selectOption("ArrayBuffer");
    await page.getByRole("checkbox", { name: "Show second viewer", exact: true }).check();
    await page.getByRole("button", { name: "Load PDF", exact: true }).click();
    const first = page.locator(".cu-viewer").nth(0), second = page.locator(".cu-viewer").nth(1);
    await expect(first.getByRole("button", { name: "Zoom in", exact: true })).toBeEnabled({ timeout: 15000 });
    await expect(second.getByRole("button", { name: "Zoom in", exact: true })).toBeEnabled({ timeout: 15000 });
    await first.getByRole("button", { name: "InvoiceId", exact: true }).click();
    await second.getByRole("button", { name: "BillingAddress", exact: true }).click();
    await first.getByRole("button", { name: "InvoiceId", exact: true }).press("Shift+F10");
    await page.keyboard.press("Escape");
    await expect(first.getByTestId("source-overlay")).toBeVisible();
    await expect(second.getByTestId("source-overlay")).toBeVisible();
    await second.getByRole("button", { name: "BillingAddress", exact: true }).press("Escape");
    await expect(second.getByTestId("source-overlay")).toHaveCount(0);
    await expect(first.getByTestId("source-overlay")).toBeVisible();
    expect(await page.locator("[id]").evaluateAll(elements => {
        const ids = elements.map(element => element.id);
        return ids.length - new Set(ids).size;
    })).toBe(0);
    await page.getByRole("button", { name: "Inspect caller data", exact: true }).click();
    await expect(page.getByTestId("caller-result-unchanged")).toHaveText("true");
});

test("bulk object actions preserve controlled order and independent manual table state", async ({ page }) => {
    await page.goto(host);
    await page.getByRole("checkbox", { name: "Controlled field order", exact: true }).check();
    await page.getByRole("button", { name: "Load PDF", exact: true }).click();
    const viewer = page.locator(".cu-viewer");
    await expect(viewer.getByRole("button", { name: "Zoom in", exact: true })).toBeEnabled({ timeout: 15000 });
    const amount = viewer.getByRole("button", { name: "AmountDue", exact: true });
    const table = viewer.getByRole("button", { name: "LineItems", exact: true });
    await expect(amount).toHaveAttribute("aria-expanded", "false");
    await expect(table).toHaveAttribute("aria-expanded", "true");
    await viewer.getByRole("button", { name: "Collapse LineItems", exact: true }).click();
    let settings = await openFieldsSettings(viewer);
    for (let repeat = 0; repeat < 2; repeat++) {
        await settings.getByRole("button", { name: "Expand all object values", exact: true }).click();
        await expect(amount).toHaveAttribute("aria-expanded", "true");
        await expect(table).toHaveAttribute("aria-expanded", "false");
        await settings.getByRole("button", { name: "Collapse all object fields", exact: true }).click();
        await expect(amount).toHaveAttribute("aria-expanded", "false");
        await expect(table).toHaveAttribute("aria-expanded", "false");
    }
    await expect(page.getByTestId("host-field-order")).toContainText('"changes":0');
    await page.getByRole("checkbox", { name: "Handle order changes", exact: true }).uncheck();
    settings = await openFieldsSettings(viewer);
    await expect(settings.getByRole("button", { name: "Reset Field Order", exact: true })).toBeDisabled();
    await expect(settings.getByRole("button", { name: "Expand all object values", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Inspect caller data", exact: true }).click();
    await expect(page.getByTestId("caller-result-unchanged")).toHaveText("true");
});
