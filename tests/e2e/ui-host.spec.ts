import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { inspectJson } from "../../frontend/src/model/resultLimits";
import { contrast, expandField, openFieldsSettings, ready, screenshotPixels, selectContent, selectResultView, tabTo } from "./viewerAssertions";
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

test("CLI keyboard intake keeps focus while adding and after the empty screen is replaced", async ({ page }) => {
    const name = "invoice-multipage.pdf";
    let added = false;
    let finishUpload!: () => void;
    const uploading = new Promise<void>(resolve => { finishUpload = resolve; });
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-invoice"],
        files: added ? [{ id: "1", name, directory: "", status: "pending" }] : [],
    } }));
    await page.route("**/frontend/app/files", async route => {
        expect(route.request().method()).toBe("POST");
        await uploading;
        added = true;
        await route.fulfill({ status: 201 });
    });

    await page.goto(cli);
    const choose = page.getByRole("button", { name: "Choose files", exact: true });
    const add = page.getByRole("button", { name: "Add files", exact: true });
    await expect(choose).toBeEnabled();
    await tabTo(page, choose);
    await page.keyboard.press("ArrowLeft");
    await expect(add).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(choose).toBeFocused();
    let chooserCount = 0;
    page.on("filechooser", () => { chooserCount++; });
    const chooser = page.waitForEvent("filechooser");
    try {
        await page.keyboard.press("Enter");
        await (await chooser).setFiles(resolve("tests", "fixtures", "labels", name));
        await expect(choose).toBeDisabled();
        await expect(choose).toBeFocused();
        await page.keyboard.press("Enter");
        expect(chooserCount).toBe(1);
    } finally {
        finishUpload();
    }
    await expect(page.getByRole("button", { name: `${name}, Pending`, exact: true })).toBeVisible();
    await expect(add).toBeFocused();
});

test("CLI keyboard analysis and retry keep focus by the action and then enter the results", async ({ page }) => {
    const name = "invoice-multipage.pdf";
    const attempts: string[] = [];
    let status: "pending" | "failed" | "ready" = "pending";
    let releaseResult!: () => void;
    const loadingResult = new Promise<void>(resolve => { releaseResult = resolve; });
    const result = { apiVersion: "2025-11-01", contents: [{
        kind: "document", unit: "inch", fields: { InvoiceNumber: text("INV-MP-2026-012") },
    }] };
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-invoice"],
        files: [{ id: "1", name, directory: "", status,
            ...(status === "failed" ? { message: "Synthetic analysis failure.",
                analysisAttempt: { analyzerId: "prebuilt-invoice", token: "RETRYTOKEN" } } : {}) }],
    } }));
    await page.route("**/frontend/app/documents/1/analyze", route => {
        expect(route.request().method()).toBe("POST");
        const analyzer: unknown = route.request().postDataJSON();
        if (typeof analyzer !== "string") throw new Error("Expected an analyzer ID in the request.");
        attempts.push(analyzer);
        status = attempts.length === 1 ? "failed" : "ready";
        return route.fulfill({ status: 202 });
    });
    await page.route("**/frontend/app/documents/1/session.json", async route => {
        await loadingResult;
        await route.fulfill({ json: { source: `./source/${name}`, name, result } });
    });
    await page.route(`**/frontend/app/documents/1/source/${name}`, route => route.fulfill({
        contentType: "application/pdf", body: fixture(name),
    }));

    await page.goto(cli);
    const analyzer = page.getByRole("button", { name: "Analyzer", exact: true });
    await expect(analyzer).toBeEnabled();
    await tabTo(page, analyzer);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("combobox", { name: "Search analyzers" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(analyzer).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Analyze file", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");

    const retry = page.getByRole("button", { name: "Retry analysis", exact: true });
    await expect(retry).toBeEnabled();
    const actions = page.getByRole("group", { name: "Analysis actions", exact: true });
    await expect(actions).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(retry).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(analyzer).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("region", { name: "Source document", exact: true })).toBeFocused();
    await tabTo(page, retry);
    await page.keyboard.press("Enter");

    try {
        await expect(page.getByText("Loading source and saved data...", { exact: true })).toBeFocused();
    } finally {
        releaseResult();
    }
    const results = page.getByRole("region", { name: "Extraction results", exact: true });
    await expect(results).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(results.getByRole("tab", { selected: true })).toBeFocused();
    await expect(page.getByRole("link", { name: "Download JSON", exact: true })).toBeVisible();
    expect(attempts).toEqual(["prebuilt-invoice", "prebuilt-invoice"]);
});

test("CLI checking status does not reclaim focus after leaving and the ready file can navigate through the source", async ({ page }) => {
    let completed = false;
    let releaseCheck!: () => void;
    const check = new Promise<void>(resolve => { releaseCheck = resolve; });
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-invoice"], files: [
            { id: "1", name: "audit.pdf", directory: "", ...(completed ? { status: "ready" } : {
                status: "unconfirmed", message: "Synthetic status check available.",
                analysisAttempt: { analyzerId: "prebuilt-invoice", token: "RESUME" },
            }) },
        ],
    } }));
    await page.route("**/frontend/app/documents/1/check-analysis", async route => {
        await check;
        completed = true;
        await route.fulfill({ status: 202 });
    });
    await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
        source: null, name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [
            { kind: "document", fields: { Name: text("Synthetic") } },
        ] },
    } }));
    await page.goto(cli);

    await tabTo(page, page.getByRole("button", { name: "Check analysis status", exact: true }));
    await page.keyboard.press("Enter");
    const search = page.getByRole("searchbox", { name: "Search files", exact: true });
    try {
        await expect(page.getByRole("group", { name: "Analysis actions", exact: true })).toBeFocused();
        await tabTo(page, search);
    } finally {
        releaseCheck();
    }
    const results = page.getByRole("region", { name: "Extraction results", exact: true });
    await expect(results.getByRole("tab", { name: "Fields", exact: true })).toBeVisible();
    await expect(search).toBeFocused();

    const row = page.getByRole("button", { name: "audit.pdf", exact: true });
    const source = page.getByRole("region", { name: "Source document", exact: true });
    await tabTo(page, row);
    await page.keyboard.press("ArrowRight");
    await expect(source).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(results.getByRole("tab", { selected: true })).toBeFocused();
});

test("CLI arrows travel from file rows through PDF and result tabs and down into visible content", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-invoice"], themeUrl: "./theme",
        files: [
            { id: "1", name: "audit.pdf", directory: "", status: "ready" },
            { id: "2", name: "notes.pdf", directory: "", status: "ready" },
        ],
    } }));
    await page.route("**/frontend/app/theme", route => route.fulfill({ json: "light" }));
    await page.route("**/frontend/app/documents/*/session.json", route => route.fulfill({ json: {
        source: "./source/audit.pdf", name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [{
            kind: "document", markdown: "# Synthetic Markdown", fields: { Alpha: text("first"), Bravo: text("second") },
        }] },
    } }));
    await page.route("**/frontend/app/documents/*/source/audit.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);
    await ready(page);
    const first = page.getByRole("button", { name: "audit.pdf", exact: true });
    const second = page.getByRole("button", { name: "notes.pdf", exact: true });
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
    const fields = page.getByRole("tab", { name: "Fields", exact: true });
    const markdown = page.getByRole("tab", { name: "Markdown", exact: true });
    const collapse = page.getByRole("button", { name: "Collapse file list", exact: true });
    const add = page.getByRole("button", { name: "Add files", exact: true });
    const filter = page.getByRole("searchbox", { name: "Search files", exact: true });
    const versions = page.getByRole("checkbox", { name: "Show API version", exact: true });
    await tabTo(page, collapse);
    await page.keyboard.press("ArrowDown");
    await expect(add).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(collapse).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(filter).toBeFocused();
    await page.keyboard.type("audit");
    await page.keyboard.press("ArrowDown");
    await expect(filter).toBeFocused();
    await filter.clear();
    await page.keyboard.press("ArrowDown");
    await expect(versions).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(source).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(versions).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(versions).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await expect(second).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Theme", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(second).toBeFocused();
    await page.keyboard.press("Home");
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(second).toBeFocused();
    await expect(first).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("ArrowRight");
    await expect(source).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(fields).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(markdown).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("region", { name: "Markdown content", exact: true })).toBeFocused();

    await page.keyboard.press("ArrowUp");
    await expect(markdown).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(fields).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Alpha", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Select value of Bravo", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("button", { name: "Select value of Alpha", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(fields).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Alpha", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const bravo = page.getByRole("button", { name: "Select value of Bravo", exact: true });
    await expect(bravo).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("searchbox", { name: "Search fields or values", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("button", { name: "Bravo", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Bravo", exact: true })).toBeFocused();

    await tabTo(page, page.getByRole("button", { name: "Previous field", exact: true }));
    await page.keyboard.press("ArrowUp");
    await expect(fields).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(source).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(second).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await expect(viewport).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(viewport).toBeFocused();
    await expect(bravo).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(bravo).toHaveAttribute("aria-pressed", "false");
    await expect(viewport).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(source).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(first).toBeFocused();

    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
    const zoomOut = page.getByRole("button", { name: "Zoom out", exact: true });
    await tabTo(page, zoomIn);
    const zoomValue = await zoom.inputValue();
    await page.keyboard.press("ArrowLeft");
    await expect(zoom).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(zoomOut).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(zoom).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(zoomIn).toBeFocused();
    await expect(zoom).toHaveValue(zoomValue);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("button", { name: "Rotate 90°", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(source).toBeFocused();
    const settings = page.getByRole("button", { name: "Source settings", exact: true });
    await tabTo(page, settings);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("separator", { name: "Source and results width", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(settings).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(fields).toBeFocused();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowRight");
    await expect(markdown).toBeFocused();
    await tabTo(page, settings);
    await page.keyboard.press("ArrowRight");
    await expect(markdown).toBeFocused();
    await expect(markdown).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(fields).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(source).toBeFocused();
    await tabTo(page, settings);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("spinbutton", { name: "Confidence threshold", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("dialog", { name: "Source settings", exact: true })).toHaveCount(0);
});

for (const leave of [false, true]) {
    test(`CLI keyboard ${leave ? "does not reclaim focus" : "enters the viewport from the same source entry"} after PDF loading`, async ({ page }) => {
        let release!: () => void;
        const loading = new Promise<void>(resolve => { release = resolve; });
        await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
            source: "./source/audit.pdf", name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [{
                kind: "document", fields: { Alpha: text("first") },
            }] },
        } }));
        await page.route("**/frontend/app/source/audit.pdf", async route => {
            await loading;
            await route.fulfill({ contentType: "application/pdf", body: reviewPdf() });
        });
        const fields = page.getByRole("tab", { name: "Fields", exact: true });
        const source = page.getByRole("region", { name: "Source document", exact: true });
        const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
        try {
            await page.goto(cli);
            await expect(source).toHaveAttribute("aria-busy", "true");
            await tabTo(page, fields);
            await page.keyboard.press("ArrowLeft");
            await expect(source).toBeFocused();
            await page.keyboard.press("ArrowDown");
            await expect(source).toBeFocused();
            if (leave) {
                await page.keyboard.press("ArrowRight");
                await expect(fields).toBeFocused();
            }
        } finally { release(); }
        await ready(page);
        await expect(leave ? fields : viewport).toBeFocused();
    });
}

test("CLI paints all four sides of the focused PDF and result frames above their content", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: "./source/audit.pdf", name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [{
            kind: "document", markdown: "# Synthetic result", fields: { Alpha: text("first"), Bravo: text("second") },
        }] },
    } }));
    await page.route("**/frontend/app/source/audit.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);
    await ready(page);
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const fields = page.getByRole("tab", { name: "Fields", exact: true });
    const panel = page.getByRole("tabpanel", { name: "Fields", exact: true });
    for (const [theme, sourceColor, resultColor] of [
        ["light", [55, 111, 172], [0, 120, 212]], ["dark", [137, 186, 255], [137, 186, 255]],
    ] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator(".cu-viewer")).toHaveAttribute("data-cu-theme", theme);
        await tabTo(page, fields);
        await page.keyboard.press("ArrowLeft");
        await expect(source).toBeFocused();
        for (const [target, color] of [[source, sourceColor], [panel, resultColor]] as const) {
            if (target === panel) await tabTo(page, panel);
            const box = await target.boundingBox();
            if (!box) throw new Error("Missing focused region bounds.");
            const left = Math.floor(box.x) + 1, right = Math.floor(box.x + box.width) - 1;
            const top = Math.floor(box.y) + 1, bottom = Math.floor(box.y + box.height) - 1;
            const frame = await target.evaluate(element => {
                const style = getComputedStyle(element, "::after");
                return { keyboard: element.matches(":focus-visible"), border: style.borderTop, zIndex: style.zIndex };
            });
            expect(frame).toEqual({ keyboard: true, border: `2px solid rgb(${color.join(", ")})`, zIndex: "20" });
            const edges = [
                ["top", { x: left + 3, y: top, width: right - left - 5, height: 1 }],
                ["right", { x: right, y: top + 3, width: 1, height: bottom - top - 5 }],
                ["bottom", { x: left + 3, y: bottom, width: right - left - 5, height: 1 }],
                ["left", { x: left, y: top + 3, width: 1, height: bottom - top - 5 }],
            ] as const;
            for (const [edge, clip] of edges) {
                const { data } = await screenshotPixels(page, clip);
                const mismatches = data.filter((value, index) => index % 4 !== 3 && value !== color[index % 4]).length;
                expect(mismatches, `${theme} ${target === source ? "source" : "result"} ${edge} border`).toBe(0);
            }
        }
    }
});

async function expectCompleteFocusOutline(page: Page, target: Locator, color: readonly number[], inset = 0): Promise<void> {
    await expect(target).toBeFocused();
    const box = await target.boundingBox(), viewport = page.viewportSize();
    if (!box || !viewport) throw new Error("Cannot measure the focused control.");
    const left = Math.floor(box.x) + inset, right = Math.floor(box.x + box.width) - inset;
    const top = Math.floor(box.y) + inset, bottom = Math.floor(box.y + box.height) - inset;
    const edges = [
        ["top", true, { x: left + 8, y: top - 1, width: right - left - 16, height: 4 }],
        ["right", false, { x: right - 3, y: top + 8, width: 4, height: bottom - top - 16 }],
        ["bottom", true, { x: left + 8, y: bottom - 3, width: right - left - 16, height: 4 }],
        ["left", false, { x: left - 1, y: top + 8, width: 4, height: bottom - top - 16 }],
    ] as const;
    for (const [edge, horizontal, clip] of edges) {
        const x = Math.max(0, clip.x), y = Math.max(0, clip.y);
        const { data, width, height } = await screenshotPixels(page, { x, y,
            width: Math.min(viewport.width, clip.x + clip.width) - x, height: Math.min(viewport.height, clip.y + clip.height) - y });
        const solid = Array.from({ length: horizontal ? height : width }, (_, index) => index).filter(lane =>
            Array.from({ length: horizontal ? width : height }, (_, offset) =>
                (horizontal ? lane * width + offset : offset * width + lane) * 4)
                .every(pixel => color.every((channel, index) => data[pixel + index] === channel)));
        expect(solid, `${edge} has exactly two uninterrupted focus pixels`).toHaveLength(2);
        expect(solid[1]).toBe(solid[0]! + 1);
    }
}

test.describe("CLI focus outline painting", () => {
    test.use({ deviceScaleFactor: 1 });

    test("CLI paints even focus outlines on file rows, active tabs and text readers", async ({ page }) => {
        await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
            files: Array.from({ length: 42 }, (_, index) => ({
                id: String(index + 1), name: index === 0 ? "audit.pdf" : `file-${index + 1}.pdf`, directory: "", status: "ready",
            })),
        } }));
        await page.route("**/frontend/app/documents/*/session.json", route => route.fulfill({ json: {
            source: "./source/audit.pdf", name: "audit.pdf", result: { status: "Succeeded", result: {
                apiVersion: "2025-11-01", contents: [{
                    kind: "document", markdown: "# Synthetic document", fields: { Alpha: text("first") },
                }],
            }, auditNote: "Keyboard test line. ".repeat(220) },
        } }));
        await page.route("**/frontend/app/documents/*/source/audit.pdf", route => route.fulfill({
            contentType: "application/pdf", body: reviewPdf(),
        }));
        await page.goto(cli);
        await ready(page);
        for (const [theme, fileColor, tabColor, readerColor] of [
            ["light", [92, 56, 159], [0, 120, 212], [55, 111, 172]],
            ["dark", [209, 186, 255], [137, 186, 255], [137, 186, 255]],
        ] as const) {
            await page.emulateMedia({ colorScheme: theme });
            await expect(page.locator(".cu-viewer")).toHaveAttribute("data-cu-theme", theme);
            const first = page.getByRole("button", { name: "audit.pdf", exact: true });
            await tabTo(page, first);
            await expectCompleteFocusOutline(page, first, fileColor);
            await page.keyboard.press("End");
            await expectCompleteFocusOutline(page, page.getByRole("button", { name: "file-42.pdf", exact: true }), fileColor);
            await expect(first).toHaveAttribute("aria-current", "true");
            await page.keyboard.press("Home");
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowRight");
            const fields = page.getByRole("tab", { name: "Fields", exact: true });
            await expectCompleteFocusOutline(page, fields, tabColor, 2);
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ArrowDown");
            await expectCompleteFocusOutline(page, page.getByRole("region", { name: "Markdown content", exact: true }), readerColor);
            await page.keyboard.press("ArrowUp");
            await page.keyboard.press("End");
            const full = page.getByRole("button", { name: "View full text for /auditNote", exact: true });
            await tabTo(page, full);
            await page.keyboard.press("Enter");
            const reader = page.getByRole("region", { name: "Full JSON string", exact: true });
            await expectCompleteFocusOutline(page, reader, readerColor);
            await page.keyboard.press("Escape");
            await expect(full).toBeFocused();
        }
    });
});

test("CLI keyboard can jump to a matched source region across pages and back to the field value", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: "./source/audit.pdf", name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "inch", pages: [1, 2].map(pageNumber => ({ pageNumber, width: 8.5, height: 11 })),
            fields: { CrossPage: { ...text("Second page value"), source: "D(2,0.7,1.8,2,0.25)" } },
        }] },
    } }));
    await page.route("**/frontend/app/source/audit.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);
    await ready(page);
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 1");

    await tabTo(page, page.getByRole("button", { name: "CrossPage", exact: true }));
    await page.keyboard.press("Shift+ArrowLeft");
    const region = page.getByRole("button", { name: "Select source of CrossPage, region 1", exact: true });
    await expect(region).toBeFocused();
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 2");
    await page.keyboard.press("Shift+ArrowRight");
    const value = page.getByRole("button", { name: "Select value of CrossPage", exact: true });
    await expect(value).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(value).toBeFocused();
});

test("CLI keyboard reaches search directly from long paragraph and figure lists", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: null, name: "audit.pdf", result: { apiVersion: "2025-11-01", contents: [{
            kind: "document",
            paragraphs: Array.from({ length: 32 }, (_, index) => ({ content: `Synthetic paragraph ${index + 1}` })),
            figures: Array.from({ length: 32 }, (_, index) => ({ id: `figure-${index + 1}`, description: `Synthetic figure ${index + 1}` })),
        }] },
    } }));
    await page.goto(cli);

    const paragraphs = page.getByRole("tab", { name: "Paragraphs", exact: true });
    const paragraph = page.getByRole("button", { name: "Select Paragraph 1", exact: true });
    const paragraphPage = page.getByRole("tabpanel", { name: "Paragraphs", exact: true })
        .getByRole("button", { name: "Collapse No source region", exact: true });
    await tabTo(page, paragraphs);
    await page.keyboard.press("ArrowDown");
    await expect(paragraphPage).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(paragraph).toHaveCount(0);
    await page.keyboard.press("ArrowUp");
    await expect(paragraphs).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Expand No source region", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(paragraphPage).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(paragraph).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Select Paragraph 2", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(paragraph).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(paragraphPage).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(paragraphs).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Control+f");
    const paragraphSearch = page.getByRole("searchbox", { name: "Search paragraphs", exact: true });
    await expect(paragraphSearch).toBeFocused();
    await page.keyboard.type("paragraph 32");
    await expect(page.getByRole("button", { name: "Select Paragraph 32", exact: true })).toBeVisible();
    await expect(paragraph).toHaveCount(0);

    await tabTo(page, paragraphs);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Figures", exact: true })).toBeFocused();
    const figure = page.getByRole("button", { name: "Select Figure 1", exact: true });
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("tabpanel", { name: "Figures", exact: true })
        .getByRole("button", { name: "Collapse No source region", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(figure).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Select Figure 2", exact: true })).toBeFocused();
    await page.keyboard.press("Control+f");
    const figureSearch = page.getByRole("searchbox", { name: "Search figures", exact: true });
    await expect(figureSearch).toBeFocused();
    await page.keyboard.type("figure 32");
    await expect(page.getByRole("button", { name: "Select Figure 32", exact: true })).toBeVisible();
    await expect(figure).toHaveCount(0);
});

test("CLI shows a disconnected session notice above the workspace without moving the Files list", async ({ page }) => {
    let disconnected = false;
    const message = "The selected analyzer does not support this file.";
    await page.setViewportSize({ width: 700, height: 720 });
    await page.route("**/frontend/app/session.json", route => disconnected ? route.abort("connectionrefused") : route.fulfill({
        json: { onDemand: true, analyzers: ["prebuilt-invoice", "prebuilt-layout"], files: [
            { id: "1", name: "statement.pdf", directory: "", status: "failed", message,
                analysisAttempt: { analyzerId: "prebuilt-invoice", token: "RETRYTOKEN" } },
        ] },
    }));
    await page.goto(cli);

    const files = page.getByRole("complementary", { name: "Batch files" });
    const row = files.getByRole("button", { name: "statement.pdf, Failed", exact: true });
    const retry = page.getByRole("button", { name: "Retry analysis" });
    const source = page.getByRole("region", { name: "Source document" });
    const notice = page.getByRole("alert").filter({ hasText: "Viewer disconnected. Reopen it from the CLI." });
    await expect(retry).toBeEnabled();
    await expect(notice).toHaveCount(0);
    const connectedRow = await row.boundingBox();

    await tabTo(page, row);
    disconnected = true;
    await expect(notice).toBeVisible();
    await expect(row).toBeFocused();
    await expect(files.getByRole("alert")).toHaveCount(0);
    await expect(source.getByRole("alert")).toHaveText(message);
    await expect(retry).toBeDisabled();
    await expect(files.getByRole("button", { name: "Add files" })).toBeDisabled();
    const [filesBox, noticeBox, sourceBox, rowBox] = await Promise.all([
        files.boundingBox(), notice.boundingBox(), source.boundingBox(), row.boundingBox(),
    ]);
    if (!filesBox || !noticeBox || !sourceBox || !rowBox || !connectedRow) throw new Error("Batch layout is not visible.");
    expect(noticeBox.x).toBeCloseTo(filesBox.x + filesBox.width, 0);
    expect(noticeBox.y).toBe(filesBox.y);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(sourceBox.y);
    expect(rowBox.y).toBe(connectedRow.y);

    await files.getByRole("button", { name: "Collapse file list" }).click();
    await expect(notice).toBeVisible();
    await expect(row).toBeVisible();
});

test("CLI keyboard reaches API version and Analyzer when connected and keeps a focus target when disconnected", async ({ page }) => {
    const ga = "2025-11-01", preview = "2026-06-01-preview";
    let disconnected = false;
    await page.route("**/frontend/app/session.json", route => disconnected ? route.abort("connectionrefused") : route.fulfill({
        json: { onDemand: true, apiVersions: [ga, preview], defaultApiVersion: ga, files: [
            { id: "1", name: "audit.pdf", directory: "", status: "pending", previewUrl: "./source/audit.pdf" },
        ] },
    }));
    await page.route("**/frontend/app/documents/1/source/audit.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.route(url => url.pathname.endsWith("/frontend/app/analyzers"), route => {
        const apiVersion = new URL(route.request().url()).searchParams.get("api-version");
        return route.fulfill({ json: { apiVersion, analyzers: [apiVersion === ga ? "ga-only" : "preview-only"] } });
    });
    await page.goto(cli);
    await ready(page);
    const version = page.getByRole("combobox", { name: "API version", exact: true });
    const analyzer = page.getByRole("button", { name: "Analyzer", exact: true });
    const search = page.getByRole("combobox", { name: "Search analyzers", exact: true });
    const notice = page.getByRole("alert").filter({ hasText: "Viewer disconnected. Reopen it from the CLI." });
    const file = page.getByRole("button", { name: "audit.pdf, Pending", exact: true });
    await tabTo(page, file);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("region", { name: "Source document", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(file).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("region", { name: "File analysis", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(version).toBeFocused();
    await expect(version).toHaveText(ga);
    await expect(analyzer).toBeEnabled();
    await page.keyboard.press("ArrowDown");
    await expect(analyzer).toBeFocused();
    await expect(version).toHaveText(ga);
    await page.keyboard.press("ArrowUp");
    await expect(version).toBeFocused();
    await page.keyboard.press("Enter");
    const versions = page.getByRole("listbox", { name: "API versions", exact: true });
    await expect(versions).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(versions.getByRole("option", { name: preview, exact: true })).toHaveAttribute("data-active", "true");
    await expect(version).toHaveText(ga);
    await page.keyboard.press("Enter");
    await expect(versions).toHaveCount(0);
    await expect(version).toHaveText(preview);
    await expect(version).toBeFocused();
    await expect(analyzer).toBeEnabled();
    await page.keyboard.press("ArrowDown");
    await expect(analyzer).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(search).toBeFocused();
    await expect(page.getByRole("listbox", { name: "Analyzers", exact: true }).getByRole("option"))
        .toHaveText("preview-only");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(analyzer).toHaveText("preview-only");
    await expect(analyzer).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(search).toBeFocused();

    disconnected = true;
    await expect(notice).toBeFocused();
    await expect(notice).toHaveCSS("outline-width", "2px");
    await expect(version).toBeDisabled();
    await expect(analyzer).toBeDisabled();
    await expect(search).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("region", { name: "Source document", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(file).toBeFocused();
});

test("CLI Files use regular-weight filenames in light and dark themes", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-layout"],
        files: [
            { id: "1", name: "invoice.pdf", directory: "", status: "pending" },
            { id: "2", name: "receipt.png", directory: "", status: "pending" },
        ],
    } }));
    await page.goto(cli);

    const files = page.getByRole("list", { name: "Files in this analysis batch" });
    const invoice = files.getByRole("button", { name: "invoice.pdf, Pending", exact: true });
    const receipt = files.getByRole("button", { name: "receipt.png, Pending", exact: true });
    await expect(invoice).toHaveAttribute("aria-current", "true");
    await expect(receipt).not.toHaveAttribute("aria-current", "true");

    for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(invoice.getByText("invoice.pdf", { exact: true })).toHaveCSS("font-weight", "400");
        await expect(receipt.getByText("receipt.png", { exact: true })).toHaveCSS("font-weight", "400");
    }
});

test("CLI uses 14px typography and compact text buttons on empty and pending screens", async ({ page }) => {
    let pending = false;
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, apiVersions: ["2027-01-01"], defaultApiVersion: "2027-01-01", fixedAnalyzer: "prebuilt-layout",
        files: pending ? [{ id: "1", name: "invoice.pdf", directory: "", status: "pending",
            previewUrl: "./source/invoice.pdf" }] : [],
    } }));
    await page.route("**/frontend/app/documents/1/source/invoice.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);

    const files = page.getByRole("complementary", { name: "Batch files" });
    const empty = page.getByRole("region", { name: "Add files to get started" });
    const add = files.getByRole("button", { name: "Add files", exact: true });
    const choose = empty.getByRole("button", { name: "Choose files", exact: true });
    for (const control of [
        files.getByRole("heading", { name: "Files", exact: true }),
        add,
        empty.getByRole("heading"),
        empty.getByText(/^Choose files or drop them here/),
        choose,
    ]) {
        await expect(control).toHaveCSS("font-size", "14px");
        await expect(control).toHaveCSS("font-family", /Segoe UI/);
    }
    await expect(add).toHaveCSS("padding", "5px 12px");
    await expect(choose).toHaveCSS("padding", "5px 12px");
    await files.getByRole("button", { name: "Collapse file list" }).click();
    await expect(add).toHaveCSS("padding", "0px");

    const themes = [["light", "rgb(229, 218, 255)"], ["dark", "rgb(61, 50, 86)"]] as const;
    for (const [colorScheme, background] of themes) {
        await page.emulateMedia({ colorScheme });
        await expect(choose).toHaveCSS("background-color", background);
        const color = await choose.evaluate(element => getComputedStyle(element).color);
        expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
    }

    pending = true;
    await page.reload();
    const analysis = page.getByRole("region", { name: "File analysis" });
    const analyze = analysis.getByRole("button", { name: "Analyze file", exact: true });
    await expect(analyze).toBeEnabled();
    await expect(analysis.getByText("Not analyzed yet")).toHaveCount(0);
    await expect(files.getByRole("button", { name: "invoice.pdf, Pending", exact: true })).toBeVisible();
    for (const label of ["API version", "Analyzer"]) {
        await expect(analysis.locator("label").filter({ hasText: label })).toHaveCSS("font-weight", "400");
    }
    await expect(analyze).toHaveCSS("font-size", "14px");
    await expect(analyze).toHaveCSS("font-family", /Segoe UI/);
    await expect(analyze).toHaveCSS("padding", "5px 12px");
    await expect(analyze).toHaveCSS("height", "32px");
    for (const [colorScheme, background] of themes) {
        await page.emulateMedia({ colorScheme });
        await expect(analyze).toHaveCSS("background-color", background);
        const color = await analyze.evaluate(element => getComputedStyle(element).color);
        expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
    }
});

test("CLI Files and source bottom bars align and use the same surface when expanded or collapsed", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, themeUrl: "./theme",
        files: [{ id: "1", name: "invoice.pdf", directory: "", status: "ready" }],
    } }));
    await page.route("**/frontend/app/theme", route => route.fulfill({ json: "system" }));
    await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
        name: "invoice.pdf", source: "./source/invoice.pdf",
        result: { contents: [{ kind: "document", markdown: "# Saved invoice" }] },
    } }));
    await page.route("**/frontend/app/documents/1/source/invoice.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);
    await expect(page.getByRole("img", { name: "Rendered source page 1" })).toBeVisible();

    const files = page.getByRole("complementary", { name: "Batch files" });
    const footer = files.locator("footer");
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const toolbar = source.getByRole("group", { name: "Source document toolbar" });
    for (const name of ["Collapse file list", "Expand file list"]) {
        for (const [colorScheme, fill] of [["light", "rgb(255, 255, 255)"], ["dark", "rgb(30, 34, 43)"]] as const) {
            await page.emulateMedia({ colorScheme });
            await expect(footer).toHaveCSS("background-color", fill);
            await expect(source).toHaveCSS("background-color", fill);
            const border = await toolbar.evaluate(element => getComputedStyle(element).borderTopColor);
            await expect(footer).toHaveCSS("border-top-color", border);
            const [fileBar, sourceBar] = await Promise.all([footer.boundingBox(), toolbar.boundingBox()]);
            if (!fileBar || !sourceBar) throw new Error("Both bottom bars must be visible.");
            expect(fileBar.height).toBe(44);
            expect(fileBar.height).toBe(sourceBar.height);
            expect(Math.abs(fileBar.y - sourceBar.y)).toBeLessThanOrEqual(1);
        }
        await files.getByRole("button", { name }).click();
    }
});

test("CLI keeps the Theme popup accessible in expanded and collapsed Files", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 600 });
    await page.route("**/frontend/app/session.json", route => route.fulfill({
        json: { onDemand: true, files: [], themeUrl: "./theme" },
    }));
    await page.route("**/frontend/app/theme", route => route.fulfill({ json: "dark" }));
    await page.goto(cli);

    const files = page.getByRole("complementary", { name: "Batch files" });
    const theme = files.getByRole("button", { name: "Theme", exact: true });
    const panel = files.getByRole("dialog", { name: "Theme", exact: true });
    const dark = panel.getByRole("button", { name: "Dark", exact: true });
    await expect(theme).toHaveAttribute("title", "Theme: Dark");
    await theme.click();
    await expect(dark).toBeFocused();
    const [expandedFiles, expandedPanel, trigger] = await Promise.all([files.boundingBox(), panel.boundingBox(), theme.boundingBox()]);
    if (!expandedFiles || !expandedPanel || !trigger) throw new Error("The expanded Theme popup is not visible.");
    expect(expandedPanel.x + expandedPanel.width).toBeLessThanOrEqual(expandedFiles.x + expandedFiles.width);
    expect(expandedPanel.y + expandedPanel.height).toBeLessThan(trigger.y);
    await page.keyboard.press("ArrowUp");
    await expect(panel.getByRole("button", { name: "Light", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dark).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(theme).toBeFocused();

    await files.getByRole("button", { name: "Collapse file list" }).click();
    await theme.click();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    const [rail, collapsedPanel] = await Promise.all([files.boundingBox(), panel.boundingBox()]);
    if (!rail || !collapsedPanel) throw new Error("The collapsed Theme popup is not visible.");
    expect(collapsedPanel.x).toBeGreaterThanOrEqual(rail.x + rail.width);
    await expect(page.getByRole("button", { name: "Theme", exact: true })).toHaveCount(1);
});

test("CLI previews only the selected PDF or image before offering an analyzer", async ({ page }) => {
    const requests = new Set<string>();
    page.on("request", request => {
        const document = new URL(request.url()).pathname.split("/documents/")[1];
        if (document) requests.add(`${request.method()} ${document}`);
    });
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-layout", "prebuilt-invoice"],
        files: [
            { id: "1", name: "invoice.pdf", directory: "", status: "pending", previewUrl: "./source/invoice.pdf" },
            { id: "2", name: "receipt.png", directory: "", status: "pending", previewUrl: "./source/receipt.png" },
        ],
    } }));
    let releasePdf!: () => void;
    const waitForPdf = new Promise<void>(resolve => { releasePdf = resolve; });
    await page.route("**/frontend/app/documents/1/source/invoice.pdf", async route => {
        await waitForPdf;
        await route.fulfill({ contentType: "application/pdf", body: reviewPdf() });
    });
    await page.route("**/frontend/app/documents/2/source/receipt.png", route => route.fulfill({
        contentType: "image/png", body: readFileSync(resolve("tests", "fixtures", "receipt.png")),
    }));

    const source = page.getByRole("region", { name: "Source document", exact: true });
    const analyzer = page.getByRole("button", { name: "Analyzer", exact: true });
    try {
        await page.goto(cli);
        await expect(source.getByRole("heading", { name: "Loading source..." })).toBeVisible();
        await expect(analyzer).toHaveCount(0);
        const analysis = page.getByRole("region", { name: "File analysis", exact: true });
        await tabTo(page, page.getByRole("button", { name: "invoice.pdf, Pending", exact: true }));
        await page.keyboard.press("ArrowRight");
        await expect(source).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(analysis).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(analysis).toBeFocused();
    } finally {
        releasePdf();
    }

    await expect(source.getByRole("img", { name: "Rendered source page 1" })).toBeVisible();
    await expect(analyzer).toHaveText("Choose an analyzer");
    await expect(analyzer).toBeFocused();
    await analyzer.click();
    await page.getByRole("option", { name: "prebuilt-layout", exact: true }).click();
    expect([...requests]).toEqual(["GET 1/source/invoice.pdf"]);

    await page.getByRole("button", { name: "receipt.png, Pending", exact: true }).click();
    await expect(source.getByRole("img", { name: "Rendered source page 1" })).toBeVisible();
    await expect(analyzer).toHaveText("Choose an analyzer");
    await expect(page.getByRole("button", { name: "Analyze file", exact: true })).toBeDisabled();
    expect([...requests]).toEqual(["GET 1/source/invoice.pdf", "GET 2/source/receipt.png"]);
});

test("CLI keeps manual analysis available when a pending file cannot be previewed", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-layout"],
        files: [
            { id: "1", name: "missing.pdf", directory: "", status: "pending", previewUrl: "./source/missing.pdf" },
            { id: "2", name: "notes.docx", directory: "", status: "pending" },
        ],
    } }));
    await page.route("**/frontend/app/documents/1/source/missing.pdf", route => route.fulfill({ status: 410 }));
    await page.goto(cli);

    const source = page.getByRole("region", { name: "Source document", exact: true });
    const analyzer = page.getByRole("button", { name: "Analyzer", exact: true });
    await expect(source.getByRole("alert")).toContainText("Source could not be displayed");
    await expect(analyzer).toBeEnabled();

    await page.getByRole("button", { name: "notes.docx, Pending", exact: true }).click();
    await expect(source.getByText("Source preview unavailable.", { exact: true })).toBeVisible();
    await expect(analyzer).toHaveText("Choose an analyzer");
    await expect(analyzer).toBeEnabled();
});

for (const changeAnalyzer of [false, true]) {
    test(`CLI analyzer catalog retry moves keyboard focus to ${changeAnalyzer ? "New analyzer" : "Analyzer"} after loading`, async ({ page }) => {
        const apiVersion = "2025-11-01";
        let retryStarted = false;
        let retryRequests = 0;
        let finishCatalog!: () => void;
        const pending = new Promise<void>(resolve => { finishCatalog = resolve; });
        await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
            onDemand: true, apiVersions: [apiVersion], defaultApiVersion: apiVersion, files: [
                { id: "1", name: "audit.pdf", directory: "", ...(changeAnalyzer ? {
                    status: "ready", resultState: { analyzerId: "prebuilt-layout", version: 1, changeToken: "REVIEW" },
                } : { status: "pending" }) },
            ],
        } }));
        await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
            source: null, name: "audit.pdf", result: { apiVersion, contents: [{ kind: "document", markdown: "# Synthetic result" }] },
        } }));
        await page.route(url => url.pathname.endsWith("/frontend/app/analyzers"), async route => {
            if (!retryStarted) {
                await route.fulfill({ status: 503, contentType: "text/plain", body: "Synthetic catalog unavailable." });
                return;
            }
            retryRequests++;
            await pending;
            await route.fulfill({ json: { apiVersion, analyzers: ["prebuilt-invoice"] } });
        });
        try {
            await page.goto(cli);
            if (changeAnalyzer) {
                await tabTo(page, page.getByRole("button", { name: "More actions for audit.pdf", exact: true }));
                await page.keyboard.press("Enter");
                await expect(page.getByRole("menuitem", { name: "Change analyzer\u2026", exact: true })).toBeFocused();
                await page.keyboard.press("Enter");
            }
            const retry = page.getByRole("button", { name: "Retry analyzer list", exact: true });
            await expect(retry).toBeVisible();
            await tabTo(page, retry);
            if (changeAnalyzer) {
                await page.keyboard.press("ArrowDown");
                await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
                await page.keyboard.press("ArrowUp");
                await expect(retry).toBeFocused();
            }
            retryStarted = true;
            await page.keyboard.press("Enter");
            await expect(page.getByText("Loading analyzers...", { exact: true })).toBeVisible();
            await expect(retry).toBeDisabled();
            await expect(retry).toBeFocused();
        } finally {
            finishCatalog();
        }
        await expect(page.getByRole("button", { name: changeAnalyzer ? "New analyzer" : "Analyzer", exact: true })).toBeFocused();
        expect(retryRequests).toBe(1);
    });
}

test("CLI Analyzer searches and filters custom options without submitting", async ({ page }) => {
    await page.setViewportSize({ width: 690, height: 440 });
    await page.emulateMedia({ colorScheme: "dark" });
    const posts: string[] = [];
    await page.route("**/frontend/app/documents/1/analyze", route => {
        posts.push(route.request().url());
        return route.fulfill({ status: 202 });
    });
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-invoice", ...Array.from({ length: 22 }, (_, i) => `example-${i}`), "CustomInvoice"],
        files: [{ id: "1", name: "statement.pdf", directory: "", status: "pending", previewUrl: "./source/statement.pdf" }],
    } }));
    await page.route("**/frontend/app/documents/1/source/statement.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);

    const picker = page.getByRole("button", { name: "Analyzer", exact: true });
    const analyze = page.getByRole("button", { name: "Analyze file", exact: true });
    const popup = page.getByRole("dialog", { name: "Analyzer options" });
    const search = popup.getByRole("combobox", { name: "Search analyzers" });
    const includeCustom = popup.getByRole("checkbox", { name: "Include custom analyzers" });
    const options = popup.getByRole("option");
    const restingBorder = await picker.evaluate(element => getComputedStyle(element).borderTopColor);

    await picker.click();
    await expect(search).toBeFocused();
    await expect(picker).toHaveCSS("outline-style", "none");
    await expect(picker).toHaveCSS("border-top-width", "1px");
    const bounds = await popup.boundingBox();
    if (!bounds) throw new Error("Analyzer options did not open.");
    expect(bounds.height).toBeLessThanOrEqual(300);
    expect(bounds.y).toBeGreaterThanOrEqual(8);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(432);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(682);
    await expect(popup.getByRole("listbox")).toHaveCSS("overflow-y", "auto");

    await search.fill("no analyzer here");
    await expect(options).toHaveCount(0);
    await expect(popup.getByRole("status")).toHaveText("No matching analyzers.");
    await search.press("Enter");
    await expect(popup).toBeVisible();
    await expect(analyze).toBeDisabled();
    await search.fill("  InVOiCe  ");
    await expect(includeCustom).toBeChecked();
    await expect(options).toHaveText(["prebuilt-invoice", "CustomInvoice"]);
    await search.press("Tab");
    await expect(includeCustom).toBeFocused();
    await includeCustom.press("Space");
    await expect(options).toHaveText(["prebuilt-invoice"]);
    await expect(search).toHaveValue("  InVOiCe  ");
    await expect(analyze).toBeDisabled();
    await includeCustom.check();
    await search.press("ArrowDown");
    const activeOption = await options.last().getAttribute("id");
    if (!activeOption) throw new Error("The focused analyzer option has no id.");
    await expect(search).toHaveAttribute("aria-activedescendant", activeOption);
    await search.press("Enter");
    await expect(picker).toHaveText("CustomInvoice");
    await expect(picker).toBeFocused();
    await expect(popup).toHaveCount(0);
    await expect(analyze).toBeEnabled();

    await picker.press("ArrowDown");
    await expect(popup.getByRole("option", { name: "CustomInvoice", selected: true })).toBeVisible();
    await includeCustom.uncheck();
    await includeCustom.press("Enter");
    await expect(options).toHaveText(["prebuilt-invoice"]);
    await expect(picker).toHaveText("CustomInvoice");
    await search.fill("example");
    await expect(options).toHaveCount(0);
    await search.press("Escape");
    await expect(picker).toBeFocused();
    await expect(picker).toHaveText("CustomInvoice");
    await expect(popup).toHaveCount(0);
    await picker.click();
    await expect(includeCustom).not.toBeChecked();
    await search.press("Escape");
    expect(posts).toEqual([]);

    await page.mouse.move(0, 0);
    await analyze.press("Shift+Tab");
    await expect(picker).toBeFocused();
    await expect(picker).toHaveCSS("outline-style", "none");
    await expect(picker).toHaveCSS("border-top-width", "1px");
    const { borderTopColor, backgroundColor } = await picker.evaluate(element => {
        const style = getComputedStyle(element);
        return { borderTopColor: style.borderTopColor, backgroundColor: style.backgroundColor };
    });
    expect(borderTopColor).not.toBe(restingBorder);
    expect(contrast(borderTopColor, backgroundColor)).toBeGreaterThanOrEqual(3);
});

test("CLI uses the chosen API version for analyzers and shows per-result versions on request", async ({ page }) => {
    const ga = "2025-11-01", preview = "2026-06-01-preview", newer = "2027-01-01";
    const submissions: { version: string | null; analyzer: unknown }[] = [];
    let completed = false;
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, apiVersions: [ga, preview, newer], defaultApiVersion: ga,
        files: [
            { id: "1", name: "saved.pdf", directory: "", status: "reused", apiVersion: ga },
            { id: "2", name: "new.pdf", directory: "", ...(completed ? { status: "ready", apiVersion: newer } : { status: "pending" }) },
            { id: "3", name: "unknown.pdf", directory: "", status: "ready" },
        ],
    } }));
    await page.route("**/frontend/app/documents/*/session.json", route => route.fulfill({ json: {
        source: null, name: "Document", result: { contents: [{ kind: "document", markdown: "# Saved result" }] },
    } }));
    let releasePreview!: () => void;
    const waitForPreview = new Promise<void>(resolve => { releasePreview = resolve; });
    await page.route(url => url.pathname.endsWith("/frontend/app/analyzers"), async route => {
        const apiVersion = new URL(route.request().url()).searchParams.get("api-version");
        if (apiVersion === preview) await waitForPreview;
        const analyzer = apiVersion === ga ? "ga-only" : apiVersion === preview ? "preview-only" : "newer-only";
        await route.fulfill({ json: { apiVersion, analyzers: [analyzer] } });
    });
    await page.route(url => url.pathname.endsWith("/frontend/app/documents/2/analyze"), route => {
        submissions.push({
            version: new URL(route.request().url()).searchParams.get("api-version"), analyzer: route.request().postDataJSON(),
        });
        completed = true;
        return route.fulfill({ status: 202 });
    });
    await page.goto(cli);

    const sidebar = page.getByRole("complementary", { name: "Batch files" });
    const files = sidebar.getByRole("list", { name: "Files in this analysis batch" });
    const showVersions = sidebar.getByRole("checkbox", { name: "Show API version" });
    const version = page.getByRole("combobox", { name: "API version", exact: true });
    const versions = page.getByRole("listbox", { name: "API versions", exact: true });
    const analyzer = page.getByRole("button", { name: "Analyzer", exact: true });
    const analyze = page.getByRole("button", { name: "Analyze file", exact: true });
    await expect(showVersions).not.toBeChecked();
    await files.getByRole("button", { name: "new.pdf, Pending", exact: true }).click();
    await analyzer.click();
    await page.getByRole("option", { name: "ga-only", exact: true }).click();
    await expect(analyze).toBeEnabled();

    try {
        const delayed = page.waitForRequest(request => request.url().includes(`analyzers?api-version=${preview}`));
        await version.click();
        await versions.getByRole("option", { name: preview, exact: true }).click();
        await delayed;
        await expect(analyzer).toBeDisabled();
        await expect(analyze).toBeDisabled();
        await version.click();
        await versions.getByRole("option", { name: newer, exact: true }).click();
        await expect(analyzer).toBeEnabled();
    } finally {
        releasePreview();
    }

    await expect(analyzer).toHaveText("Choose an analyzer");
    await analyzer.click();
    const popup = page.getByRole("dialog", { name: "Analyzer options" });
    await expect(popup.getByRole("option")).toHaveText(["newer-only"]);
    await popup.getByRole("option", { name: "newer-only" }).click();
    expect(submissions).toEqual([]);
    await tabTo(page, showVersions);
    for (const [colorScheme, color] of [["dark", "rgb(209, 186, 255)"], ["light", "rgb(92, 56, 159)"]] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(showVersions).toHaveCSS("outline-color", color);
        await expect(showVersions).toHaveCSS("outline-style", "solid");
        await expect(showVersions).toHaveCSS("outline-width", "2px");
        await expect(showVersions).toHaveCSS("outline-offset", "1px");
        const background = await sidebar.evaluate(element => getComputedStyle(element).backgroundColor);
        expect(contrast(color, background)).toBeGreaterThanOrEqual(3);
    }
    const source = page.getByRole("region", { name: "Source document", exact: true });
    const before = await Promise.all([sidebar.boundingBox(), source.boundingBox()]);
    await page.keyboard.press("Space");
    await expect(showVersions).toBeChecked();
    await expect(showVersions).toBeFocused();
    const saved = files.getByRole("button", { name: `saved.pdf, Reused result, API version: ${ga}` });
    await page.keyboard.press("Tab");
    await expect(saved).toBeFocused();
    await expect(showVersions).toHaveCSS("outline-style", "none");
    const [filename, metadata] = await Promise.all([
        saved.getByText("saved.pdf", { exact: true }).boundingBox(),
        saved.getByText(ga, { exact: true }).boundingBox(),
    ]);
    if (!filename || !metadata) throw new Error("The saved file and its API version must be visible.");
    expect(metadata.x).toBe(filename.x);
    expect(metadata.y).toBeGreaterThanOrEqual(filename.y + filename.height);
    const after = await Promise.all([sidebar.boundingBox(), source.boundingBox()]);
    for (const [index, bounds] of before.entries()) {
        if (!bounds || !after[index]) throw new Error("The sidebar and source pane must remain visible.");
        expect(after[index].width).toBe(bounds.width);
        expect(after[index].x).toBe(bounds.x);
    }
    await expect(files.getByRole("button", { name: "unknown.pdf, API version: not recorded" })
        .getByText("\u2014", { exact: true })).toBeVisible();
    await sidebar.getByRole("button", { name: "Collapse file list" }).click();
    await expect(files.getByText(ga, { exact: true })).toHaveCount(0);
    await sidebar.getByRole("button", { name: "Expand file list" }).click();
    await expect(showVersions).toBeChecked();
    await expect(saved.getByText(ga, { exact: true })).toBeVisible();
    await analyze.click();
    await expect(files.getByRole("button", { name: `new.pdf, API version: ${newer}` })
        .getByText(newer, { exact: true })).toBeVisible();
    expect(submissions).toEqual([{ version: newer, analyzer: "newer-only" }]);
});

test("CLI keeps a pinned API version read-only", async ({ page }) => {
    const pinned = "2027-01-01";
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, apiVersions: [pinned], defaultApiVersion: pinned, fixedAnalyzer: "prebuilt-layout",
        files: [{ id: "1", name: "blank.docx", directory: "", status: "pending" }],
    } }));
    await page.goto(cli);
    const version = page.getByRole("combobox", { name: "API version", exact: true });
    await expect(version).toHaveText(pinned);
    await expect(version).toBeDisabled();
    await expect(page.getByRole("button", { name: "Analyzer", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Analyze file", exact: true })).toBeEnabled();
});

test("CLI Change analyzer navigates a closed API version picker and only changes version after confirmation", async ({ page }) => {
    const ga = "2025-11-01", preview = "2026-06-01-preview";
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, apiVersions: [ga, preview], defaultApiVersion: ga,
        files: [{ id: "1", name: "invoice.pdf", directory: "", status: "ready", resultState: {
            analyzerId: "prebuilt-layout", version: 1, changeToken: "TOKEN",
        } }],
    } }));
    await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
        name: "invoice.pdf", source: null, result: { apiVersion: ga, contents: [
            { kind: "document", markdown: "# Saved invoice result" },
        ] },
    } }));
    const catalogRequests: (string | null)[] = [];
    await page.route(url => url.pathname.endsWith("/frontend/app/analyzers"), route => {
        const apiVersion = new URL(route.request().url()).searchParams.get("api-version");
        catalogRequests.push(apiVersion);
        return route.fulfill({ json: { apiVersion, analyzers: ["prebuilt-invoice"] } });
    });
    const attempts: string[] = [];
    await page.route("**/frontend/app/documents/1/reanalyze", route => {
        attempts.push(route.request().method());
        return route.fulfill({ status: 202 });
    });

    await page.goto(cli);
    await page.getByRole("button", { name: "More actions for invoice.pdf", exact: true }).press("ArrowDown");
    await page.getByRole("menuitem", { name: "Change analyzer\u2026", exact: true }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Change analyzer", exact: true });
    const version = dialog.getByRole("combobox", { name: "API version", exact: true });
    const analyzer = dialog.getByRole("button", { name: "New analyzer", exact: true });
    const list = dialog.getByRole("listbox", { name: "API versions", exact: true });
    const next = list.getByRole("option", { name: preview, exact: true });
    await expect(version).toHaveText(ga);
    await expect(version).toBeFocused();
    await expect(analyzer).toBeEnabled();
    await page.keyboard.press("ArrowDown");
    await expect(analyzer).toBeFocused();
    await expect(list).toHaveCount(0);
    await expect(version).toHaveText(ga);
    await page.keyboard.press("ArrowUp");
    await expect(version).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await expect(version).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const nextId = await next.getAttribute("id");
    if (!nextId) throw new Error("The highlighted API version has no listbox option ID.");
    await expect(version).toHaveAttribute("aria-activedescendant", nextId);
    await expect(list.getByRole("option", { selected: true })).toHaveText(ga);
    await expect(version).toHaveText(ga);
    expect(catalogRequests).toEqual([ga]);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(version).toBeFocused();
    await expect(version).toHaveText(ga);

    await page.keyboard.press("Space");
    await expect(list).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    await expect(list).toHaveCount(0);
    await expect(analyzer).toBeFocused();
    await expect(version).toHaveText(ga);
    expect(catalogRequests).toEqual([ga]);

    await page.keyboard.press("Shift+Tab");
    await expect(version).toBeFocused();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(list).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(version).toHaveText(preview);
    await expect(version).toBeFocused();
    await expect(analyzer).toBeEnabled();
    expect(catalogRequests).toEqual([ga, preview]);
    expect(attempts).toEqual([]);
});

test("CLI Change analyzer requires a manual choice and keeps focus and the existing result through failure and retry", async ({ page }) => {
    const requests: { analyzer: unknown; token: string | null }[] = [];
    let failFirst!: () => void;
    const pending = new Promise<void>(resolve => { failFirst = resolve; });
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        onDemand: true, analyzers: ["prebuilt-layout", "prebuilt-invoice", "custom-invoice"],
        files: [{ id: "1", name: "invoice.pdf", directory: "", status: "ready", resultState: {
            analyzerId: "prebuilt-layout", version: 1, changeToken: "TOKEN", recommendedAnalyzer: "prebuilt-invoice",
        } }],
    } }));
    await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
        name: "invoice.pdf", source: null, result: { apiVersion: "2027-01-01", contents: [
            { kind: "document", markdown: "# Saved invoice result" },
        ] },
    } }));
    await page.route("**/frontend/app/documents/1/reanalyze", async route => {
        expect(route.request().method()).toBe("POST");
        requests.push({ analyzer: route.request().postDataJSON(), token: await route.request().headerValue("if-match") });
        if (requests.length === 1) {
            await pending;
            await route.fulfill({ status: 503, contentType: "text/plain", body: "Synthetic analysis unavailable." });
            return;
        }
        await route.fulfill({ status: 202 });
    });
    await page.goto(cli);

    const saved = page.getByRole("heading", { name: "Saved invoice result" });
    await expect(saved).toBeVisible();
    const more = page.getByRole("button", { name: "More actions for invoice.pdf" });
    const change = page.getByRole("menuitem", { name: "Change analyzer…" });
    await tabTo(page, more);
    await page.keyboard.press("ArrowDown");
    await expect(change).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await more.click();
    await page.getByRole("menuitem", { name: "Change analyzer…" }).click();
    const dialog = page.getByRole("dialog", { name: "Change analyzer", exact: true });
    const select = dialog.getByRole("button", { name: "New analyzer", exact: true });
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    const submit = dialog.getByRole("button", { name: "Reanalyze file" });
    await expect(select).toHaveText("Choose an analyzer");
    await expect(select).toBeFocused();
    await expect(select).toHaveCSS("outline-style", "none");
    await expect(dialog.getByRole("button", { name: "Use recommendation" })).toHaveCount(0);
    await expect(submit).toBeDisabled();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(select).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(select).toBeFocused();
    await page.keyboard.press("Alt+ArrowDown");
    const search = dialog.getByRole("combobox", { name: "Search analyzers" });
    await expect(search).toBeFocused();
    await search.fill("layout");
    await expect(dialog.getByRole("option")).toHaveCount(0);
    await search.fill("Invoice");
    await expect(dialog.getByRole("option")).toHaveText(["prebuilt-invoice", "custom-invoice"]);
    await dialog.getByRole("checkbox", { name: "Include custom analyzers" }).uncheck();
    await expect(dialog.getByRole("option")).toHaveText(["prebuilt-invoice"]);
    await dialog.getByRole("option", { name: "prebuilt-invoice", exact: true }).click();
    await expect(select).toHaveText("prebuilt-invoice");
    await expect(select).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(submit).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowUp");
    await expect(select).toBeFocused();
    expect(requests).toEqual([]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect(submit).toBeFocused();
    try {
        await page.keyboard.press("Enter");
        const submitting = dialog.getByRole("button", { name: "Submitting...", exact: true });
        await expect(submitting).toBeFocused();
        await expect(submitting).toBeDisabled();
        await expect.poll(() => requests.length).toBe(1);
        for (const key of ["Tab", "Shift+Tab", "Enter", "Space", "Escape"]) {
            await page.keyboard.press(key);
            await expect(submitting).toBeFocused();
        }
        expect(requests).toHaveLength(1);
    } finally {
        failFirst();
    }
    await expect(dialog.getByRole("alert")).toHaveText("Synthetic analysis unavailable.");
    await expect(submit).toBeFocused();
    await expect(submit).toBeEnabled();
    await page.keyboard.press("Space");
    await expect(dialog).toHaveCount(0);
    expect(requests).toEqual(Array.from({ length: 2 }, () => ({ analyzer: "prebuilt-invoice", token: '"TOKEN"' })));
    await expect(more).toBeFocused();
    await expect(saved).toBeVisible();
});

for (const phase of ["before submitting", "while submitting", "in analyzer search", "with Cancel focused"] as const) {
    test(`CLI Change analyzer preserves keyboard focus on disconnect ${phase}`, async ({ page }) => {
        let disconnected = false, requests = 0;
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        const message = "Viewer disconnected. Reopen it from the CLI.";
        await page.route("**/frontend/app/session.json", route => disconnected ? route.abort("connectionrefused") :
            route.fulfill({ json: {
                onDemand: true, analyzers: ["prebuilt-layout", "prebuilt-invoice"],
                files: [{ id: "1", name: "invoice.pdf", directory: "", status: "ready", resultState: {
                    analyzerId: "prebuilt-layout", version: 1, changeToken: "TOKEN",
                } }],
            } }));
        await page.route("**/frontend/app/documents/1/session.json", route => route.fulfill({ json: {
            name: "invoice.pdf", source: null, result: { apiVersion: "2027-01-01",
                contents: [{ kind: "document", markdown: "# Saved invoice result" }] },
        } }));
        await page.route("**/frontend/app/documents/1/reanalyze", async route => {
            requests++;
            await pending;
            await route.abort("connectionrefused");
        });
        await page.goto(cli);
        const saved = page.getByRole("heading", { name: "Saved invoice result", exact: true });
        await expect(saved).toBeVisible();
        const file = page.getByRole("button", { name: "invoice.pdf", exact: true });
        await tabTo(page, file);
        await page.keyboard.press("Shift+F10");
        await expect(page.getByRole("menuitem", { name: "Change analyzer\u2026", exact: true })).toBeFocused();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: "Change analyzer", exact: true });
        const analyzer = dialog.getByRole("button", { name: "New analyzer", exact: true });
        const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
        const submit = dialog.getByRole("button", { name: "Reanalyze file", exact: true });
        const busy = dialog.getByRole("button", { name: "Submitting...", exact: true });
        const search = dialog.getByRole("combobox", { name: "Search analyzers", exact: true });
        try {
            await expect(analyzer).toBeFocused();
            if (phase === "with Cancel focused") {
                await page.keyboard.press("Shift+Tab");
                await expect(cancel).toBeFocused();
            } else {
                await page.keyboard.press("Enter");
                await expect(search).toBeFocused();
                if (phase !== "in analyzer search") {
                    await page.keyboard.press("ArrowDown");
                    await page.keyboard.press("Enter");
                    await expect(analyzer).toBeFocused();
                    await page.keyboard.press("ArrowDown");
                    await page.keyboard.press("ArrowRight");
                    await expect(submit).toBeFocused();
                    if (phase === "while submitting") {
                        await page.keyboard.press("Enter");
                        await expect(busy).toBeFocused();
                        await expect.poll(() => requests).toBe(1);
                    }
                }
            }

            disconnected = true;
            const notice = dialog.getByRole("alert").filter({ hasText: message });
            await expect(notice).toBeVisible();
            await expect(analyzer).toBeDisabled();
            await expect(search).toHaveCount(0);
            if (phase === "with Cancel focused") {
                await expect(cancel).toBeFocused();
                await page.keyboard.press("Shift+Tab");
            }
            await expect(notice).toBeFocused();
            await expect(notice).toHaveCSS("outline-style", "solid");
            if (phase === "while submitting") {
                await expect(cancel).toBeDisabled();
                for (const key of ["Tab", "Shift+Tab", "Enter"]) {
                    await page.keyboard.press(key);
                    await expect(notice).toBeFocused();
                }
                finish();
                await expect(dialog.getByRole("alert").filter({ hasText: "Failed to fetch" })).toBeVisible();
                await expect(notice).toBeFocused();
            }
            await expect(submit).toBeDisabled();
            await page.keyboard.press("Tab");
            await expect(cancel).toBeFocused();
            await page.keyboard.press("Escape");
            await expect(dialog).toHaveCount(0);
            await expect(file).toBeFocused();
            await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
            await expect(saved).toBeVisible();
            expect(requests).toBe(phase === "while submitting" ? 1 : 0);
        } finally {
            finish();
        }
    });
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
    const theme = source.getByRole("button", { name: "Theme", exact: true });
    await expect(notice).toBeVisible();
    await expect(markdown).toBeVisible();
    await expect(theme).toBeVisible();
    const colors = await notice.evaluate(element => {
        const { color, backgroundColor } = getComputedStyle(element);
        return { color, backgroundColor };
    });
    expect(contrast(colors.color, colors.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    const [sourceBox, noticeBox, markdownBox, themeBox] = await Promise.all([
        source.boundingBox(), notice.boundingBox(), markdown.boundingBox(), theme.boundingBox(),
    ]);
    if (!sourceBox || !noticeBox || !markdownBox || !themeBox) throw new Error("The result-only source layout is not visible.");
    expect(noticeBox.y).toBe(sourceBox.y);
    expect(noticeBox.height).toBeLessThanOrEqual(40);
    expect(markdownBox.y).toBeGreaterThanOrEqual(noticeBox.y + noticeBox.height);
    expect(themeBox.y).toBeGreaterThanOrEqual(markdownBox.y + markdownBox.height);
    expect(themeBox.y + themeBox.height).toBeLessThanOrEqual(sourceBox.y + sourceBox.height);
    await expect(source.getByRole("group", { name: "Source document toolbar", exact: true })).toHaveCount(0);
    await theme.click();
    await expect(source.getByRole("dialog", { name: "Theme", exact: true })).toBeVisible();
    await theme.press("Escape");
    await expect(pane.getByRole("tab", { name: "Markdown", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");
    await pane.getByRole("tab", { name: "Result", exact: true }).click();
    await expect(pane.getByRole("tree", { name: "Original Analyze result JSON", exact: true })).toBeVisible();
    await expect(markdown).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(sourceRequests).toEqual([]);
});

test("CLI Legend follows each content's Fields tab, not the active result view", async ({ page }) => {
    const document = { kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
        markdown: "# Review document" };
    const result = { status: "Succeeded", result: { analyzerId: "fixture-review", apiVersion: "2027-01-01", contents: [
        { ...document, analyzerId: "prebuilt-layout", path: "layout.pdf" },
        { ...document, path: "invoice.pdf", fields: { InvoiceId: text("INV-100") } },
    ] } };
    await page.route("**/frontend/app/session.json", route => route.fulfill({
        json: { source: "./source/review.pdf", name: "review.pdf", result, schemaUrl: "./schema/" },
    }));
    await page.route("**/frontend/app/source/review.pdf", route => route.fulfill({ contentType: "application/pdf", body: reviewPdf() }));
    await page.goto(cli);
    await ready(page);

    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const toolbar = page.getByRole("group", { name: "Source document toolbar", exact: true });
    const fieldsTab = pane.getByRole("tab", { name: "Fields", exact: true, includeHidden: true });
    const legend = toolbar.getByRole("button", { name: "Highlighting legend", exact: true, includeHidden: true });
    await expect(fieldsTab).toHaveCount(0);
    await expect(legend).toHaveCount(0);
    await expect(toolbar.getByRole("button", { name: "Source settings", exact: true })).toBeVisible();

    await selectContent(pane, 1);
    await expect(fieldsTab).toHaveCount(1);
    for (const view of ["Markdown", "Result", "Config"]) {
        await selectResultView(pane, view);
        await expect(legend).toBeVisible();
    }
    await legend.click();
    const dialog = toolbar.getByRole("dialog", { name: "Legend", exact: true });
    await expect(dialog).toBeVisible();

    await selectContent(pane, 0);
    await expect(pane.getByRole("tab", { name: "Config", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(pane.getByRole("button", { name: "Get Analyzer Configuration", exact: true })).toBeVisible();
    await expect(fieldsTab).toHaveCount(0);
    await expect(legend).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await selectContent(pane, 1);
    await expect(legend).toHaveAttribute("aria-expanded", "false");
});

test("CLI dark field fills stay readable and keep the original document highlights", async ({ page }) => {
    const result = { apiVersion: "2025-11-01", contents: [{
        kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
        markdown: "Accepted\nRevised",
        fields: {
            Matched: { ...text("Accepted"), confidence: 0.4, source: "D(1,1,1,2,0.2)" },
            Changed: text("Revised"),
        },
    }] };
    const labels = { fieldLabels: { Matched: text("Accepted"), Changed: text("Original") } };
    await page.emulateMedia({ colorScheme: "light" });
    await openCli(page, result, labels, {});
    await ready(page);
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const matched = pane.getByRole("button", { name: "Select extracted value of Matched", exact: true });
    const changed = pane.getByRole("button", { name: "Select extracted value of Changed", exact: true });
    const originalHighlight = page.getByTestId("result-overlay").locator('polygon[data-outline-id="/contents/0/fields/Matched"]');
    await expect(matched.locator("..")).toHaveCSS("background-color", "rgb(220, 251, 215)");
    await expect(changed.locator("..")).toHaveCSS("background-color", "rgb(255, 218, 221)");
    await expect(originalHighlight).toHaveCSS("fill", "rgb(220, 251, 215)");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator(".cu-viewer")).toHaveAttribute("data-cu-theme", "dark");
    const panelBackground = await pane.evaluate(element => getComputedStyle(element).backgroundColor);
    const fills: string[] = [];
    for (const value of [matched, changed]) {
        const colors = await value.evaluate(element => ({
            ink: getComputedStyle(element).color,
            fill: getComputedStyle(element.parentElement!).backgroundColor,
        }));
        expect(contrast(colors.ink, colors.fill)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colors.fill, panelBackground)).toBeGreaterThan(1.1);
        expect(contrast(colors.fill, panelBackground)).toBeLessThan(1.8);
        fills.push(colors.fill);
    }
    expect(fills[0]).not.toBe(fills[1]);
    await expect(originalHighlight).toHaveCSS("fill", "rgb(220, 251, 215)");

    await matched.hover();
    const preview = page.getByRole("tooltip", { name: "Field preview", exact: true })
        .locator('[data-comparison-side="extracted"] .cu-flyover-comparison-value');
    await expect(preview).toHaveCSS("background-color", fills[0]!);
    expect(contrast(await preview.evaluate(element => getComputedStyle(element).color), fills[0]!)).toBeGreaterThanOrEqual(4.5);

    await page.getByRole("button", { name: "Highlighting legend", exact: true }).click();
    const legend = page.getByRole("dialog", { name: "Legend", exact: true });
    await expect(legend.locator('[data-legend-category="matched"] .cu-legend-swatch')).toHaveCSS("background-color", fills[0]!);
    await expect(legend.locator('[data-legend-category="error"] .cu-legend-swatch')).toHaveCSS("background-color", fills[1]!);
    const lowExample = legend.locator(".cu-legend-outline-swatch");
    const outline = await lowExample.evaluate(element => getComputedStyle(element).borderTopColor);
    expect(contrast(outline, fills[0]!)).toBeGreaterThanOrEqual(3);
    await expect(lowExample).toHaveCSS("background-color", fills[0]!);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(matched.locator("..")).toHaveCSS("background-color", "rgb(220, 251, 215)");
    await expect(changed.locator("..")).toHaveCSS("background-color", "rgb(255, 218, 221)");
});

for (const mode of ["unlabeled", "comparison"] as const) {
    test(`CLI dark ${mode} Fields visibly mark the selected row`, async ({ page }) => {
        const result = { apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "inch", pages: [{ pageNumber: 1, width: 8.5, height: 11 }],
            fields: { CustomerTaxId: { type: "string" }, CustomerName: text("Example Company") },
        }] };
        const labels = mode === "comparison" ? { fieldLabels: {
            CustomerTaxId: text("Expected tax ID"), CustomerName: text("Example Company"),
        } } : undefined;
        await page.emulateMedia({ colorScheme: "dark" });
        await openCli(page, result, labels, {});
        await ready(page);
        const pane = page.getByRole("region", { name: "Extraction results", exact: true });
        const taxId = page.getByRole("button", { name: "CustomerTaxId", exact: true });
        const customer = page.getByRole("button", { name: "CustomerName", exact: true });
        const taxIdRow = pane.getByRole("row").filter({ has: taxId });
        const taxIdCell = taxIdRow.locator("td").first();
        const customerCell = pane.getByRole("row").filter({ has: customer }).locator("td").first();
        await expect(taxIdRow.getByText("Not returned", { exact: true })).toBeVisible();
        await taxId.hover();
        await expect(taxIdCell).toHaveCSS("box-shadow", "none");
        const hover = await taxIdRow.evaluate(row => getComputedStyle(row).backgroundColor);

        await taxId.click();
        await customer.hover();
        await expect(taxId).toHaveAttribute("aria-pressed", "true");
        await expect(taxIdCell).toHaveCSS("box-shadow", /inset/);
        await expect(customerCell).toHaveCSS("box-shadow", "none");
        const bounds = await taxIdCell.boundingBox();
        if (!bounds) throw new Error("The selected field name cell is not visible.");
        const pixels = await screenshotPixels(page, {
            x: Math.ceil(bounds.x), y: Math.floor(bounds.y + bounds.height / 2), width: 8, height: 1,
        });
        const colorAt = (x: number) => {
            const offset = Math.floor(x * pixels.ratio) * 4;
            return `rgb(${pixels.data.slice(offset, offset + 3).join(", ")})`;
        };
        const marker = colorAt(1);
        const fill = colorAt(5);
        expect(contrast(marker, fill), `Selection marker ${marker} against ${fill}`).toBeGreaterThanOrEqual(3);
        expect(contrast(marker, hover)).toBeGreaterThanOrEqual(3);

        await customer.click();
        await expect(taxIdCell).toHaveCSS("box-shadow", "none");
        await expect(customerCell).toHaveCSS("box-shadow", /inset/);
        await page.emulateMedia({ colorScheme: "light" });
        await expect(customer).toHaveAttribute("aria-pressed", "true");
        await expect(customerCell).toHaveCSS("box-shadow", "none");
    });
}

test("CLI keyboard navigates JSON branches and leaves while keeping actions reachable by Tab", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: null, name: "audit.pdf", result: {
            status: "Succeeded",
            result: { apiVersion: "2025-11-01", contents: [{ kind: "document", markdown: "# Synthetic result" }] },
            auditNote: "Keyboard test line. ".repeat(220), ending: "Last item",
        },
    } }));
    let releaseTree!: () => void;
    const waitForTree = new Promise<void>(resolve => { releaseTree = resolve; });
    await page.route(url => url.pathname.endsWith("/frontend/src/components/JsonPane.tsx"), async route => {
        await waitForTree;
        await route.continue();
    });
    const resultTab = page.getByRole("tab", { name: "Result", exact: true });
    try {
        await page.goto(cli);
        await tabTo(page, page.getByRole("tab", { selected: true }));
        await page.keyboard.press("End");
        await expect(resultTab).toBeFocused();
        await expect(page.getByText("Loading Result view\u2026", { exact: true })).toBeVisible();
        await page.keyboard.press("ArrowDown");
        await expect(page.getByRole("tabpanel", { name: "Result", exact: true })).toBeFocused();
    } finally {
        releaseTree();
    }

    const tree = page.getByRole("tree", { name: "Original Analyze result JSON", exact: true });
    const row = (path: string) => tree.locator(`[data-json-path="${path}"]`);
    const root = row("").getByRole("button", { name: "Collapse JSON node", exact: true });
    await expect(root).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(resultTab).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(root).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(row("/status")).toBeFocused();
    await expect(row("/status")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    const result = row("/result").getByRole("button", { name: "Expand JSON node", exact: true });
    await expect(result).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(row("/result")).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowRight");
    await expect(row("/result/apiVersion")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row("/result").getByRole("button", { name: "Collapse JSON node", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row("/result")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowDown");
    const full = row("/auditNote").getByRole("button", { name: "View full text for /auditNote", exact: true });
    await expect(full).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    const reader = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    const copy = dialog.getByRole("button", { name: "Copy full text", exact: true });
    const close = dialog.getByRole("button", { name: "Close full text", exact: true });
    await expect(reader).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(copy).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(reader).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dialog.getByRole("searchbox", { name: "Search full text", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(copy).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(full).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(row("/ending")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(full).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("searchbox", { name: "Search result JSON", exact: true })).toBeFocused();
});

test("CLI keyboard keeps focus at both ends of a paged Markdown document", async ({ page }) => {
    const markdown = `# First page\n\n${"Synthetic text. ".repeat(3_500)}\n\n<!-- PageBreak -->\n\n# Second page`;
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: "./source/audit.pdf", name: "audit.pdf",
        result: { apiVersion: "2025-11-01", contents: [{ kind: "document", markdown }] },
    } }));
    await page.route("**/frontend/app/source/audit.pdf", route => route.fulfill({
        contentType: "application/pdf", body: reviewPdf(),
    }));
    await page.goto(cli);

    const previous = page.getByRole("button", { name: "Previous Markdown page", exact: true });
    const next = page.getByRole("button", { name: "Next Markdown page", exact: true });
    const number = page.getByRole("textbox", { name: "Markdown page number", exact: true });
    await expect(next).toBeEnabled();
    await tabTo(page, next);
    await page.keyboard.press("Enter");
    await expect(number).toHaveValue("2");
    await expect(next).toBeDisabled();
    await expect(number).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(previous).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(number).toHaveValue("1");
    await expect(previous).toBeDisabled();
    await expect(number).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
});

test("CLI keyboard keeps focus within JSON pagination when reaching the first or last page", async ({ page }) => {
    await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
        source: null, name: "audit.pdf", result: {
            result: { contents: [{ kind: "document", markdown: "# Synthetic result" }] },
            auditEntries: Array.from({ length: 205 }, (_, i) => `Entry ${i + 1}`),
        },
    } }));
    await page.goto(cli);

    await tabTo(page, page.getByRole("tab", { selected: true }));
    await page.keyboard.press("End");
    const tree = page.getByRole("tree", { name: "Original Analyze result JSON", exact: true });
    const entries = tree.locator('[data-json-path="/auditEntries"]').getByRole("button", { name: "Expand JSON node", exact: true });
    await tabTo(page, entries);
    await page.keyboard.press("ArrowRight");
    const pagination = tree.getByRole("group", { name: "JSON entries at /auditEntries pagination", exact: true });
    const button = (direction: string) => pagination.getByRole("button", {
        name: `${direction} JSON entries at /auditEntries page`, exact: true,
    });
    const count = (range: string) => pagination.getByText(`Entries ${range} of 205`, { exact: true });
    await tabTo(page, button("Last"));
    await page.keyboard.press("Enter");
    await expect(button("Last")).toBeDisabled();
    await expect(count("201-205")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(button("Previous")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(count("101-200")).toBeVisible();
    await expect(button("Previous")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(button("First")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button("First")).toBeDisabled();
    await expect(count("1-100")).toBeFocused();
    await expect(count("1-100")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    await expect(button("Next")).toBeFocused();
});

for (const moveFocus of [false, true]) {
    test(`CLI Config keyboard ${moveFocus ? "does not reclaim focus after leaving" : "continues in the panel"} when loading finishes`, async ({ page }) => {
        let requests = 0;
        let resolveDefinition!: () => void;
        const definition = new Promise<void>(resolve => { resolveDefinition = resolve; });
        await page.route("**/frontend/app/session.json", route => route.fulfill({ json: {
            source: null, name: "audit.pdf", schemaUrl: "./schema/",
            result: { apiVersion: "2025-11-01", contents: [{ kind: "document", fields: { Name: text("Synthetic") } }] },
        } }));
        await page.route("**/frontend/app/schema/0", async route => {
            requests++;
            await definition;
            await route.fulfill({ json: { analyzerId: "synthetic", fieldSchema: { fields: { Name: { type: "string" } } } } });
        });
        await page.goto(cli);

        await tabTo(page, page.getByRole("tab", { selected: true }));
        await page.keyboard.press("End");
        const config = page.getByRole("tabpanel", { name: "Config", exact: true });
        const extract = config.getByRole("button", { name: "Extract schema", exact: true });
        const theme = page.getByRole("button", { name: "Theme", exact: true });
        try {
            await tabTo(page, extract);
            await page.keyboard.press("Enter");
            await expect(extract).toBeDisabled();
            await expect(extract).toBeFocused();
            await page.keyboard.press("Enter");
            if (moveFocus) await tabTo(page, theme);
        } finally {
            resolveDefinition();
        }
        const tree = config.getByRole("tree", { name: "Analyzer configuration JSON", exact: true });
        await expect(tree).toBeVisible();
        expect(requests).toBe(1);
        if (moveFocus) await expect(theme).toBeFocused();
        else {
            await expect(config).toBeFocused();
            await page.keyboard.press("Tab");
            await expect(tree.getByRole("button", { name: "Collapse JSON node", exact: true })).toBeFocused();
        }
    });
}

test("CLI Config loads on demand and links exact nested field instances across the result and source", async ({ page }) => {
    const name = "Item/~";
    const id = (index: number) => `/contents/0/fields/Entries/valueArray/${index}/valueObject/Item~1~0`;
    const valuePath = (index: number) => `/result${id(index)}/valueString`;
    const itemPath = "/fieldSchema/fields/Entries/items/properties/Item~1~0";
    const type = { type: "string" };
    const row = (value: string, source?: string) => ({
        type: "object", valueObject: { [name]: { ...text(value), ...(source ? { source } : {}) },
            Related: { ...text("Same item"), ...(source ? { source } : {}) } },
    });
    const definition = {
        analyzerId: "fixture-review", description: "Complete definition metadata",
        fieldSchema: { fields: {
            Entries: { type: "array", items: { type: "object", properties: { [name]: type, Related: type } } },
            [name]: type, Omitted: type, PresentWithoutValue: type,
        } },
    };
    const result = { status: "Succeeded", result: { apiVersion: "2027-01-01", analyzerId: definition.analyzerId, contents: [{
        kind: "document", unit: "inch",
        pages: [1, 2].map(pageNumber => ({ pageNumber, width: 8.5, height: 11 })),
        fields: {
            Entries: { type: "array", valueArray: [
                row("First item without source"), row("Next item on page one", "D(1,1,2,2,0.2)"),
                row("Last item on page two", "D(2,1,3,2,0.2)"),
            ] },
            [name]: text("Unrelated same name"), PresentWithoutValue: type,
        },
    }] } };
    const requests: string[] = [];
    await page.route("**/frontend/app/session.json", route => route.fulfill({
        json: { source: "./source/review.pdf", name: "review.pdf", result, schemaUrl: "./schema/" },
    }));
    await page.route("**/frontend/app/source/review.pdf", route => route.fulfill({ contentType: "application/pdf", body: reviewPdf() }));
    await page.route("**/frontend/app/schema/*", route => {
        requests.push(`${route.request().method()} ${new URL(route.request().url()).pathname.split("/").at(-1)}`);
        return route.fulfill({ json: definition });
    });
    await page.goto(cli);
    await ready(page);
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const overlay = page.getByTestId("source-overlay").locator("polygon");
    const lastField = pane.locator(`button[data-field-value-focus="${id(2)}"]`);
    const selectSchemaField = (path: string) => pane.getByRole("button", { name: `Select schema field at ${path}`, exact: true });
    const schemaNode = (path: string) => pane.locator(`[data-json-path="${path}"]`);
    await expandField(page, "Entries");
    await lastField.click();
    await expect(overlay).toHaveAttribute("data-source-id", id(2));
    await expect(pane.locator('[role="tab"]')).toHaveText(["Fields", "Info", "Result", "Config"]);

    await selectResultView(pane, "Config");
    await expect(pane.getByRole("tabpanel").getByRole("button")).toHaveText(["Extract schema"]);
    expect(requests).toEqual([]);
    await pane.getByRole("button", { name: "Extract schema", exact: true }).click();
    await expect(schemaNode("/description")).toContainText("Complete definition metadata");
    await expect(schemaNode(itemPath)).toHaveAttribute("aria-current", "location");
    await expect(schemaNode(itemPath)).toBeInViewport();
    await expect(schemaNode("/fieldSchema/fields/Item~1~0")).not.toHaveAttribute("aria-current", "location");
    await selectSchemaField(itemPath).press("Enter");
    await expect(pane.getByRole("tab", { name: "Config", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveAttribute("data-source-id", id(2));
    await selectSchemaField("/fieldSchema/fields/Entries/items/properties/Related").click();
    await expect(overlay).toHaveAttribute("data-source-id", "/contents/0/fields/Entries/valueArray/2/valueObject/Related");
    await selectSchemaField(itemPath).click();

    await selectResultView(pane, "Result");
    await expect(schemaNode(valuePath(2))).toHaveAttribute("aria-current", "location");
    await expect(schemaNode(valuePath(2))).toBeInViewport();
    await selectResultView(pane, "Fields");
    await expect(lastField).toHaveAttribute("aria-pressed", "true");
    await expect(lastField).toBeInViewport();
    await selectResultView(pane, "Result");
    const resultSearch = pane.getByRole("searchbox", { name: "Search result JSON" });
    await resultSearch.fill("First item without source");
    await pane.getByRole("button", { name: `Select extracted field for Config at ${valuePath(0)}`, exact: true }).click();
    await selectResultView(pane, "Config");
    await expect(schemaNode(itemPath)).toHaveAttribute("aria-current", "location");
    await selectSchemaField(itemPath).click();
    await expect(pane.getByText("This field has no available source region in the current preview.")).toBeVisible();
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveCount(0);

    const toolbar = pane.getByRole("group", { name: "Config JSON toolbar", exact: true });
    await toolbar.getByRole("button", { name: "Collapse all", exact: true }).click();
    await expect(schemaNode("")).toHaveAttribute("aria-expanded", "false");
    const search = toolbar.getByRole("searchbox", { name: "Search analyzer configuration JSON", exact: true });
    await search.fill("Complete definition metadata");
    await expect(pane.locator("mark[data-json-tree-match]")).toHaveText("Complete definition metadata");
    await search.clear();
    await toolbar.getByRole("button", { name: "Expand all", exact: true }).click();
    await selectSchemaField("/fieldSchema/fields/PresentWithoutValue").click();
    await expect(pane.getByText("No value was extracted for this field.")).toBeVisible();
    const omitted = selectSchemaField("/fieldSchema/fields/Omitted");
    const missingNotice = pane.getByText("This schema field has no extracted instance in the current content.");
    await omitted.click();
    await expect(omitted).toHaveAttribute("aria-current", "location");
    await expect(missingNotice).toBeVisible();
    await expect(overlay).toHaveCount(0);
    await omitted.press("Escape");
    await expect(omitted).not.toHaveAttribute("aria-current", "location");
    await expect(missingNotice).toHaveCount(0);
    await expect(omitted).toBeFocused();
    await expect(pane.getByRole("tab", { name: "Config", exact: true })).toHaveAttribute("aria-selected", "true");
    await selectSchemaField(itemPath).click();
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 1");
    await expect(overlay).toHaveAttribute("data-source-id", id(1));
    await selectResultView(pane, "Result");
    await expect(schemaNode(valuePath(1))).toHaveAttribute("aria-current", "location");
    await expect(resultSearch).toHaveValue("First item without source");
    expect(requests).toEqual(["GET 0"]);
});

test("CLI Config reads fieldless definitions separately and retries a failed lookup explicitly", async ({ page }) => {
    const result = { apiVersion: "2027-01-01", analyzerId: "bundle", contents: [
        { kind: "document", path: "first.pdf", markdown: "# First document" },
        { kind: "document", path: "second.pdf", markdown: "# Second document" },
    ] };
    const requests: number[] = [];
    let releaseFirst: (() => void) | undefined;
    let markFirstStarted: (() => void) | undefined;
    const first = new Promise<void>(resolve => { releaseFirst = resolve; });
    const firstStarted = new Promise<void>(resolve => { markFirstStarted = resolve; });
    await page.route("**/frontend/app/session.json", route => route.fulfill({
        json: { source: null, name: "files.zip", result, schemaUrl: "./schema/" },
    }));
    await page.route("**/frontend/app/schema/*", async route => {
        const index = Number(new URL(route.request().url()).pathname.split("/").at(-1));
        expect(route.request().method()).toBe("GET");
        requests.push(index);
        if (index === 0) {
            markFirstStarted?.();
            await first;
        } else if (requests.filter(value => value === 1).length === 1) {
            await route.fulfill({ status: 404, contentType: "text/plain", body: "The configured resource did not find the analyzer." });
            return;
        }
        await route.fulfill({ json: { description: index === 0 ? "First definition" : "Second definition" } });
    });
    await page.goto(cli);
    const pane = page.getByRole("region", { name: "Extraction results", exact: true });
    const extract = pane.getByRole("button", { name: "Get Analyzer Configuration", exact: true });
    const tree = pane.getByRole("tree", { name: "Analyzer configuration JSON", exact: true });
    try {
        const config = pane.getByRole("tab", { name: "Config", exact: true });
        await config.click();
        await page.keyboard.press("ArrowDown");
        await expect(extract).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(config).toBeFocused();
        expect(requests).toEqual([]);
        await extract.click();
        await firstStarted;
        await expect(extract).toBeDisabled();
        await selectContent(pane, 1);
        await expect(extract).toBeEnabled();
        await expect(tree).toHaveCount(0);
        expect(requests).toEqual([0]);
        await extract.click();
        await expect(pane.getByRole("alert")).toHaveText("The configured resource did not find the analyzer.");
        await expect(extract).toBeEnabled();
        await extract.click();
        await expect(tree).toContainText("Second definition");
        const completed = page.waitForResponse(response => response.url().endsWith("/schema/0"));
        releaseFirst?.();
        await completed;
        await expect(tree).not.toContainText("First definition");
        await expect(tree).toContainText("Second definition");
        await selectContent(pane, 0);
        await expect(tree).toContainText("First definition");
        expect(requests).toEqual([0, 1, 1]);
    } finally {
        releaseFirst?.();
    }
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
