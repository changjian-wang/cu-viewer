import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { contrast, ready, selectContent } from "./viewerAssertions";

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

test("Result locates a collapsed source group across JSON and PDF pages without mixing contents", async ({ page }) => {
    const paragraphs = Array.from({ length: 101 }, (_, index) => ({
        content: `Paragraph ${index}`,
        ...(index === 0 ? { source: "D(1,1,1,2,0.2)" } : index === 100 ? {
            source: "D(1,4,3,2,0.2);D(2,1,2,2,0.2)",
        } : {}),
    }));
    await upload(page, { status: "Succeeded", result: { apiVersion: "2027-01-01", contents: [
        { ...document(), pages: [1, 2].map(pageNumber => ({ pageNumber, width: 8.5, height: 11 })), paragraphs },
        { ...document(), paragraphs: [{ content: "Other document", source: "D(1,6,6,1,0.2)" }] },
    ] } });
    const root = "/result/contents", group = `${root}/0/paragraphs`;
    await expand(page, ["/result", root, `${root}/0`, `${root}/1`]);
    const locator = (path: string) => page.getByRole("button", { name: `Locate descendant sources at ${path}`, exact: true });
    await expect(locator(`${root}/1/paragraphs`)).toHaveCount(0);
    await expect(page.locator(`[data-json-path="${group}"]`)).toHaveAttribute("aria-expanded", "false");
    const canvas = page.getByTestId("source-canvas");
    const overlay = page.getByTestId("json-source-overlay");
    const regions = overlay.locator("polygon");
    await locator(group).press("Enter");
    await expect(overlay).toHaveAttribute("data-json-source-path", group);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(regions).toHaveCount(2);
    await expect(page.locator(`[data-json-path="${group}/100"]`)).toHaveCount(0);
    const next = page.getByRole("button", { name: "Next page", exact: true });
    await next.click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(regions).toHaveCount(1);
    await expect(locator(group)).toHaveAttribute("aria-current", "location");
    await next.click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 3");
    await expect(overlay).toHaveCount(0);
    await expect(page.getByText("No highlights on page 3.", { exact: false })).toBeVisible();
    await selectContent(page, 1);
    await expect(locator(group)).toHaveCount(0);
    await expect(overlay).toHaveCount(0);
    await locator(`${root}/1/paragraphs`).click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/1/paragraphs`);
    await expect(regions).toHaveCount(1);
});

test("Result locators keep a matching page or jump to the earliest previewable match", async ({ page }) => {
    const markdown = "First\nChapter\nStyled\nUnavailable";
    const span = (text: string) => ({ offset: markdown.indexOf(text), length: text.length });
    const word = (content: string, pageNumber: number) => ({
        content, span: span(content), source: `D(${pageNumber},2,9,1,0.2)`,
    });
    await upload(page, { apiVersion: "2027-01-01", contents: [{
        ...document(markdown),
        pages: [[1, "First"], [2, "Chapter"], [3, "Styled"], [5, "Unavailable"]].map(([number, text]) => ({
            pageNumber: number, width: 8.5, height: 11,
            words: [word(String(text), Number(number))],
        })),
        sections: [{ span: span("Chapter") }, { spans: [span("First"), span("Chapter")] }, { span: span("Unavailable") }],
        styles: [{ spans: [span("Styled")] }],
        figures: [{ id: "1.1", source: "D(5,2,9,1,0.2);D(3,2,9,1,0.2);D(2,2,9,1,0.2)" }],
    }] });
    const root = "/contents/0";
    await expand(page, ["/contents", root, `${root}/sections`, `${root}/styles`, `${root}/figures`]);
    const canvas = page.getByTestId("source-canvas");
    const overlay = page.getByTestId("json-source-overlay");
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const locator = (action: string, entry: string) =>
        page.getByRole("button", { name: `${action} at ${root}/${entry}`, exact: true });
    const locate = async (action: string, entry: string, pageNumber: number) => {
        await locator(action, entry).click();
        await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/${entry}`);
        await expect(canvas).toHaveAccessibleName(`Rendered source page ${pageNumber}`);
    };

    await zoom.selectOption("200");
    await ready(page);
    await locate("Locate span", "sections/0", 2);
    await expect(overlay.locator("polygon").first()).toBeInViewport({ ratio: 1 });
    await expect(zoom).toHaveValue("200");
    await locate("Locate span", "sections/1", 2);
    await locate("Locate span", "styles/0", 3);

    await locator("Locate span", "sections/2").click();
    await expect(page.getByText("The highlighted pages are not present in the loaded source.", { exact: true })).toBeVisible();
    await expect(overlay).toHaveCount(0);
    await expect(canvas).toHaveAccessibleName("Rendered source page 3");

    await locate("Locate all spans", "sections", 1);
    await locate("Locate descendant sources", "figures/0", 2);
});

test("Result reveals offscreen locators on the same page without moving an already visible match", async ({ page }) => {
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    await zoom.selectOption("200");
    await ready(page);
    const markdown = "Lower right", span = { offset: 0, length: markdown.length };
    const rawSource = "D(1,6.6,9,0.8,0.2)";
    await upload(page, { apiVersion: "2027-01-01", contents: [{
        ...document(markdown),
        pages: [{ pageNumber: 1, width: 8.5, height: 11, words: [{ content: markdown, span, source: rawSource }] }],
        sections: [{ span }], styles: [{ spans: [span] }], figures: [{ id: "1.1", source: rawSource }],
    }] });
    const root = "/contents/0";
    await expand(page, ["/contents", root, `${root}/sections`, `${root}/styles`, `${root}/figures`]);
    const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
    const resultsScroll = page.getByRole("tabpanel", { name: "Result", exact: true }).locator(".cu-rich-result-scroll");
    const overlay = page.getByTestId("json-source-overlay");
    const highlight = overlay.locator("[data-region-index]");
    const scrollPosition = (area: Locator) => area.evaluate(element => [element.scrollLeft, element.scrollTop]);
    const locate = (action: string, entry: string) =>
        page.getByRole("button", { name: `${action} at ${root}/${entry}`, exact: true });

    for (const [action, entry] of [
        ["Locate span", "sections/0"], ["Locate span", "styles/0"],
        ["Locate all spans", "sections"], ["Locate descendant sources", "figures/0"],
    ] as const) {
        const button = locate(action, entry);
        await button.scrollIntoViewIfNeeded();
        const resultsBefore = await scrollPosition(resultsScroll);
        await viewport.evaluate(element => element.scrollTo(0, 0));
        await expect.poll(() => scrollPosition(viewport)).toEqual([0, 0]);
        await button.click();
        await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/${entry}`);
        await expect(highlight).toBeInViewport({ ratio: 1 });
        await expect.poll(async () => (await scrollPosition(viewport)).every(value => value > 0)).toBe(true);
        await expect.poll(() => scrollPosition(resultsScroll)).toEqual(resultsBefore);
        await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 1");
        await expect(zoom).toHaveValue("200");
    }

    const sourceBefore = await scrollPosition(viewport);
    const paperBefore = await page.getByTestId("rendered-page").boundingBox();
    await locate("Locate span", "sections/0").click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/sections/0`);
    await expect.poll(() => scrollPosition(viewport)).toEqual(sourceBefore);
    expect(await page.getByTestId("rendered-page").boundingBox()).toEqual(paperBefore);
});

test("Result locates section and style spans with word envelopes and a cross-page continuation", async ({ page }) => {
    const markdown = "CONTOSO LTD.     INVOICE\nNext page\nDistant text";
    const word = (content: string, pageNumber: number, x: number, width: number, y = 1) => ({
        content, span: { offset: markdown.indexOf(content), length: content.length },
        source: `D(${pageNumber},${x},${y},${width},0.2)`,
    });
    const raw = { ...document(markdown), pages: [
        { pageNumber: 1, width: 8.5, height: 11, words: [
            word("CONTOSO", 1, 1, 0.8), word("LTD.", 1, 1.86, 0.6), word("INVOICE", 1, 2.52, 1.1),
        ] },
        { pageNumber: 2, width: 8.5, height: 11 },
        { pageNumber: 3, width: 8.5, height: 11, words: [
            word("Next", 3, 1, 0.5, 9), word("page", 3, 1.55, 0.5, 9), word("Distant", 3, 4.5, 0.9, 9),
        ] },
    ], sections: [{ span: { offset: 0, length: 17 } }], styles: [{ spans: [
        { offset: 2, length: 2 }, { offset: markdown.indexOf("Next"), length: "Next page".length },
        { offset: markdown.indexOf("Distant"), length: "Distant".length },
    ] }] };
    await upload(page, { apiVersion: "2027-01-01", contents: [raw] });
    const root = "/contents/0";
    await expand(page, ["/contents", root, `${root}/sections`, `${root}/styles`]);
    const locate = (path: string) => page.getByRole("button", { name: `Locate span at ${root}/${path}`, exact: true });
    const overlay = page.getByTestId("json-source-overlay");
    const continuation = page.getByRole("button", { name: /^Continues on page \d+$/ });
    const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const canvas = page.getByTestId("source-canvas");
    const paper = page.getByTestId("rendered-page");
    const regions = overlay.locator("polygon");
    await locate("sections/0").click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/sections/0`);
    await expect(regions).toHaveCount(1);
    await expect(continuation).toHaveCount(0);
    const points = (await regions.first().getAttribute("points"))!.split(" ").map(point => Number(point.split(",")[0]));
    const displayedWidth = Number(await overlay.getAttribute("width"));
    expect(Math.max(...points) / displayedWidth).toBeCloseTo(2.46 / 8.5, 3);
    await locate("styles/0").click();
    await expect(locate("sections/0")).not.toHaveAttribute("aria-current", "location");
    await expect(regions).toHaveCount(1);
    await expect(overlay.locator("[stroke-dasharray]")).toHaveCount(0);
    await expect(page.getByText("Highlight continues on page 3.", { exact: true })).toBeVisible();
    await expect(continuation).toHaveAccessibleName("Continues on page 3");
    await expect(continuation).toBeInViewport({ ratio: 1 });
    await expect(continuation.locator("svg")).toBeVisible();
    const readButtonColors = () => continuation.evaluate(element => {
        const { backgroundColor, color } = getComputedStyle(element);
        return { background: backgroundColor, text: color };
    });
    const backgrounds = await Promise.all([paper, viewport].map(region =>
        region.evaluate(element => getComputedStyle(element).backgroundColor)));
    const normal = await readButtonColors();
    await continuation.hover();
    const hovered = await readButtonColors();
    expect(hovered.background).not.toBe(normal.background);
    for (const colors of [normal, hovered]) {
        expect(contrast(colors.text, colors.background)).toBeGreaterThanOrEqual(4.5);
        for (const background of backgrounds) {
            expect(contrast(colors.background, background)).toBeGreaterThanOrEqual(3);
        }
    }
    const [bounds, button] = await Promise.all([viewport.boundingBox(), continuation.boundingBox()]);
    if (!bounds || !button) throw new Error("The source viewport and continuation button must be visible.");
    const right = bounds.x + bounds.width - button.x - button.width, bottom = bounds.y + bounds.height - button.y - button.height;
    expect(right).toBeGreaterThan(0);
    expect(right).toBeLessThanOrEqual(32);
    expect(bottom).toBeGreaterThan(0);
    expect(bottom).toBeLessThanOrEqual(32);

    await zoom.selectOption("200");
    await ready(page);
    const zoomedPaper = await paper.boundingBox();
    if (!zoomedPaper) throw new Error("The zoomed PDF must be visible.");
    expect(zoomedPaper.height).toBeGreaterThan(bounds.height);
    await viewport.press("ArrowRight");
    await expect.poll(async () => (await paper.boundingBox())?.x).not.toBe(zoomedPaper.x);
    await expect(continuation).toBeInViewport({ ratio: 1 });
    expect(await continuation.boundingBox()).toEqual(button);

    await continuation.click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 3");
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/styles/0`);
    await expect(regions).toHaveCount(2);
    await expect(overlay.locator("[stroke-dasharray]")).toHaveCount(0);
    await expect.poll(async () => {
        const [highlight, visible] = await Promise.all([regions.first().boundingBox(), viewport.boundingBox()]);
        return Boolean(highlight && visible && highlight.y >= visible.y &&
            highlight.y + highlight.height <= visible.y + visible.height);
    }).toBe(true);
    await expect(zoom).toHaveValue("200");
    await expect(locate("styles/0")).toHaveAttribute("aria-current", "location");
    await expect(continuation).toHaveCount(0);
    await expect(page.getByText("Highlights are also on page 1.", { exact: true })).toBeVisible();
    const previous = page.getByRole("button", { name: "Previous page", exact: true });
    await previous.click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(continuation).toHaveCount(0);
    await expect(page.getByText("No highlights on page 2.", { exact: false })).toBeVisible();
    await previous.click();
    await expect(continuation).toBeVisible();
    await locate("styles/0").press("Space");
    await expect(overlay).toHaveCount(0);
    await expect(continuation).toHaveCount(0);
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await locate("styles/0").click();
    await continuation.press("Enter");
    await expect(canvas).toHaveAccessibleName("Rendered source page 3");
    await expect(viewport).toBeFocused();
    await viewport.press("Escape");
    await expect(overlay).toHaveCount(0);
    await expect(continuation).toHaveCount(0);
    await expect(locate("styles/0")).not.toHaveAttribute("aria-current", "location");
});

test("Result keeps separate section array frames but locates style arrays with only word highlights", async ({ page }) => {
    const markdown = "Alpha Beta\nOutside\nSecond\nLater";
    const span = (text: string) => ({ offset: markdown.indexOf(text), length: text.length });
    const first = span("Alpha Beta"), second = span("Second"), later = span("Later");
    const word = (content: string, pageNumber: number, x: number, y: number) => ({
        content, span: span(content), source: `D(${pageNumber},${x},${y},0.8,0.2)`,
    });
    const raw = { ...document(markdown), pages: [
        { pageNumber: 1, width: 8.5, height: 11, words: [
            word("Alpha", 1, 1, 1), word("Beta", 1, 1.85, 1), word("Outside", 1, 3, 4), word("Second", 1, 5, 7),
        ] },
        { pageNumber: 2, width: 8.5, height: 11, words: [word("Later", 2, 1, 2)] },
    ], sections: [
        { spans: [first, second, later], elements: ["/sections/1", "/sections/2"] },
        { span: first },
        { spans: [second, later] },
    ], styles: [{ spans: [first, later] }, { spans: [second] }, { spans: [{ offset: markdown.length, length: 9 }] }] };
    await upload(page, { apiVersion: "2027-01-01", contents: [raw] });
    const root = "/contents/0";
    await expand(page, ["/contents", root]);
    const locate = (collection: string) => page.getByRole("button", { name: `Locate all spans at ${root}/${collection}`, exact: true });
    const overlay = page.getByTestId("json-source-overlay");
    const detail = overlay.locator("polygon[data-region-index]");
    const frames = overlay.locator("polygon[data-json-span-group]");
    const canvas = page.getByTestId("source-canvas");
    const indices = () => frames.evaluateAll(elements => elements.map(element => element.getAttribute("data-json-span-group")));

    await expect(page.locator(`[data-json-path="${root}/sections"]`)).toHaveAttribute("aria-expanded", "false");
    await locate("sections").click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/sections`);
    await expect(detail).toHaveCount(2);
    await expect.poll(indices).toEqual(["0", "1", "2"]);
    const bounds = (items: Locator) => items.evaluateAll(elements => elements.map(element => {
        if (!(element instanceof SVGPolygonElement)) throw new Error("Expected source polygons.");
        const { x, y, width, height } = element.getBBox();
        return { x, y, width, height };
    }));
    const [words, groups] = await Promise.all([bounds(detail), bounds(frames)]);
    const [a, b] = words, [parent, child, other] = groups;
    if (!a || !b || !parent || !child || !other) throw new Error("Expected two detailed highlights and three section frames.");
    const projectedWidth = Number(await overlay.getAttribute("width"));
    expect(a.x / projectedWidth).toBeCloseTo(1 / 8.5, 3);
    expect(b.x / projectedWidth).toBeCloseTo(5 / 8.5, 3);
    for (const [actual, region] of [[child, a], [other, b]] as const) {
        expect(actual.x).toBeCloseTo(region.x - 4, 3);
        expect(actual.y).toBeCloseTo(region.y - 4, 3);
        expect(actual.width).toBeCloseTo(region.width + 8, 3);
        expect(actual.height).toBeCloseTo(region.height + 8, 3);
    }
    expect(parent.x).toBeCloseTo(child.x, 3);
    expect(parent.y + parent.height).toBeCloseTo(other.y + other.height, 3);
    await expect(frames.first()).toHaveAttribute("fill", "none");
    await expect(frames.first()).toHaveAttribute("stroke-dasharray", "2 3");

    await page.getByRole("button", { name: "Continues on page 2", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(locate("sections")).toHaveAttribute("aria-current", "location");
    await expect(detail).toHaveCount(1);
    await expect.poll(indices).toEqual(["0", "2"]);
    const secondPageWords = await bounds(detail);
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(page.locator(`[data-json-path="${root}/styles"]`)).toHaveAttribute("aria-expanded", "false");
    await locate("styles").click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/styles`);
    await expect(locate("styles")).toHaveAttribute("aria-current", "location");
    await expect(detail).toHaveCount(2);
    await expect(overlay.locator("[stroke-dasharray]")).toHaveCount(0);
    expect(await bounds(detail)).toEqual(words);
    await expect(page.getByText("Some spans could not be located.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Continues on page 2", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(locate("styles")).toHaveAttribute("aria-current", "location");
    await expect(detail).toHaveCount(1);
    await expect(overlay.locator("[stroke-dasharray]")).toHaveCount(0);
    expect(await bounds(detail)).toEqual(secondPageWords);
    await locate("styles").click();
    await expect(overlay).toHaveCount(0);
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expand(page, [`${root}/sections`]);
    await page.getByRole("button", { name: `Locate span at ${root}/sections/1`, exact: true }).click();
    await expect(overlay).toHaveAttribute("data-json-source-path", `${root}/sections/1`);
    await expect(detail).toHaveCount(1);
    await expect(frames).toHaveCount(0);
});

test("Result previews each raw source box and keyboard focus does not change pages", async ({ page }) => {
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
    await expect(regions.first()).toHaveCSS("fill", /^rgb\(/);
    const previewFill = await regions.first().evaluate(element => getComputedStyle(element).fill);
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
    await expect(regions.first()).toHaveCSS("fill", /^rgb\(/);
    await expect(regions.first()).not.toHaveCSS("fill", previewFill);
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

test("Result brings a same-page source into view temporarily and keeps the new location on click", async ({ page }) => {
    const root = "/contents/0/review";
    await upload(page, { apiVersion: "2025-11-01", contents: [{
        ...document(),
        review: {
            Pinned: { source: "D(1,2,3,1,0.2)" },
            Below: { source: "D(1,2,9.5,1,0.3)" },
        },
    }] });
    await expand(page, ["/contents", "/contents/0", root, `${root}/Pinned`, `${root}/Below`]);
    const sourcePath = (name: string) => `${root}/${name}/source`;
    const locate = (name: string) => page.locator(`[data-json-path="${sourcePath(name)}"]`)
        .getByRole("button", { name: "Locate source", exact: true });
    const result = page.getByRole("tab", { name: "Result", exact: true });
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
    const overlay = page.getByTestId("json-source-overlay");
    const polygon = overlay.locator("polygon");
    const scrollPosition = () => viewport.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
    const regionMargin = () => polygon.evaluate(element => {
        const view = element.closest(".cu-document-container");
        if (!view) throw new Error("The projected region has no source viewport.");
        const frame = view.getBoundingClientRect(), box = element.getBoundingClientRect();
        return Math.round(Math.min(box.top - frame.top - view.clientTop, frame.top + view.clientTop + view.clientHeight - box.bottom));
    });

    await locate("Pinned").click();
    await zoom.selectOption("150");
    await ready(page);
    await viewport.evaluate(element => element.scrollTo(60, 120));
    const savedScroll = await scrollPosition();
    await locate("Pinned").hover();
    await expect.poll(scrollPosition).toEqual(savedScroll);
    await result.focus();
    await locate("Below").focus();
    await expect.poll(regionMargin).toBeLessThan(0);
    await expect.poll(scrollPosition).toEqual(savedScroll);
    await result.focus();

    await locate("Below").hover();
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Below"));
    await expect(polygon).toHaveAttribute("stroke-dasharray", /\d/);
    await expect.poll(regionMargin).toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId("source-canvas")).toHaveAccessibleName("Rendered source page 1");
    await expect(zoom).toHaveValue("150");
    await result.hover();
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Pinned"));
    await expect.poll(scrollPosition).toEqual(savedScroll);

    await locate("Below").hover();
    await expect.poll(regionMargin).toBeGreaterThanOrEqual(0);
    await locate("Below").click();
    await result.hover();
    await expect(locate("Below")).toHaveAttribute("aria-current", "location");
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Below"));
    await expect(polygon).toHaveCSS("stroke-dasharray", "none");
    await expect.poll(regionMargin).toBeGreaterThanOrEqual(0);

    await viewport.evaluate(element => element.scrollTo(60, 120));
    const beforeClear = await scrollPosition();
    await locate("Below").hover();
    await expect.poll(regionMargin).toBeLessThan(0);
    await expect(locate("Below")).toHaveAttribute("title", "Clear location");
    await locate("Below").click();
    await expect(overlay).toHaveCount(0);
    await expect(locate("Below")).not.toHaveAttribute("aria-current", "location");
    await expect.poll(scrollPosition).toEqual(beforeClear);
});

test("Result source hover waits before previewing another page and restores the pinned view unless clicked", async ({ page }) => {
    const root = "/contents/0/review";
    await upload(page, { apiVersion: "2025-11-01", contents: [{
        ...document(),
        pages: [1, 2, 3].map(pageNumber => ({ pageNumber, width: 8.5, height: 11 })),
        review: {
            Pinned: { source: "D(1,3,4,0.5,0.2)" },
            Across: { source: "D(2,7,9,1,0.3)" },
            Later: { source: "D(3,3,3,1,0.3)" },
        },
    }] });
    await expand(page, ["/contents", "/contents/0", root, `${root}/Pinned`, `${root}/Across`, `${root}/Later`]);
    const sourcePath = (name: string) => `${root}/${name}/source`;
    const locate = (name: string) => page.locator(`[data-json-path="${sourcePath(name)}"]`)
        .getByRole("button", { name: "Locate source", exact: true });
    const result = page.getByRole("tab", { name: "Result", exact: true });
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const pageNumber = page.getByRole("textbox", { name: "Page number", exact: true });
    const canvas = page.getByTestId("source-canvas");
    const viewport = page.getByRole("group", { name: "Source viewport", exact: true });
    const overlay = page.getByTestId("json-source-overlay");
    const polygon = overlay.locator("polygon");
    const scrollPosition = () => viewport.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));

    await locate("Pinned").click();
    await zoom.selectOption("150");
    await ready(page);
    await viewport.evaluate(element => element.scrollTo(80, 160));
    const savedScroll = await scrollPosition();
    expect(savedScroll.left).toBeGreaterThan(0);
    expect(savedScroll.top).toBeGreaterThan(0);
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Pinned"));

    const time = new Date();
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await locate("Across").focus();
    await page.clock.runFor(350);
    await expect(pageNumber).toHaveValue("1");
    await result.focus();
    await locate("Across").hover();
    await page.clock.runFor(200);
    await expect(pageNumber).toHaveValue("1");
    await locate("Later").hover();
    await page.clock.runFor(200);
    await expect(pageNumber).toHaveValue("1");
    await result.hover();
    await page.clock.runFor(350);
    await expect(pageNumber).toHaveValue("1");
    await locate("Across").hover();
    await page.clock.runFor(300);
    await expect(pageNumber).toHaveValue("2");
    await page.clock.resume();

    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Across"));
    await expect(polygon).toHaveAttribute("stroke-dasharray", /\d/);
    await expect(zoom).toHaveValue("150");
    const regionMargin = () => polygon.evaluate(element => {
        const view = element.closest(".cu-document-container");
        if (!view) throw new Error("The projected region has no source viewport.");
        const frame = view.getBoundingClientRect(), box = element.getBoundingClientRect();
        return Math.round(Math.min(box.left - frame.left - view.clientLeft, box.top - frame.top - view.clientTop,
            frame.left + view.clientLeft + view.clientWidth - box.right, frame.top + view.clientTop + view.clientHeight - box.bottom));
    });
    await expect.poll(regionMargin).toBeGreaterThanOrEqual(0);

    await result.hover();
    await expect(canvas).toHaveAccessibleName("Rendered source page 1");
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Pinned"));
    await expect(polygon).toHaveCSS("stroke-dasharray", "none");
    await expect(zoom).toHaveValue("150");
    await expect.poll(scrollPosition).toEqual(savedScroll);

    await locate("Across").hover();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await locate("Across").click();
    await result.hover();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await expect(overlay).toHaveAttribute("data-json-source-path", sourcePath("Across"));
    await expect(polygon).toHaveCSS("stroke-dasharray", "none");
    await expect(locate("Across")).toHaveAttribute("aria-current", "location");
    await expect.poll(regionMargin).toBeGreaterThanOrEqual(0);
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
    await locate.focus();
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
    const time = new Date();
    await page.clock.install({ time });
    await page.clock.pauseAt(new Date(time.getTime() + 1000));
    await expect(page.getByRole("textbox", { name: "Page number", exact: true })).toHaveValue("1");
    await page.clock.resume();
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

test("Fields to Result reveals the extracted BillingAddress from the label side without moving the PDF", async ({ page }) => {
    await page.goto("/?sample=labels");
    await ready(page);
    const fields = page.getByRole("tab", { name: "Fields", exact: true });
    const result = page.getByRole("tab", { name: "Result", exact: true });
    const search = page.getByRole("searchbox", { name: "Search result JSON", exact: true });
    const source = page.getByRole("group", { name: "Source viewport", exact: true });
    const zoom = page.getByRole("combobox", { name: "Zoom", exact: true });
    const canvas = page.getByTestId("source-canvas");
    await result.click();
    await search.fill("apiVersion");
    await expect(page.getByRole("status", { name: "JSON search results" })).toHaveText("1 / 1");
    await expand(page, ["/result/infos"]);

    await fields.click();
    await zoom.selectOption("150");
    await ready(page);
    const label = page.getByRole("button", { name: "Select label value of BillingAddress", exact: true });
    await label.click();
    await expect(label).toHaveAttribute("aria-pressed", "true");
    await result.hover();
    const pageName = await canvas.getAttribute("aria-label");
    const sourceScroll = () => source.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }));
    await source.evaluate(element => element.scrollTo(40, 130));
    const saved = await sourceScroll();
    expect(saved.top).toBeGreaterThan(0);
    await result.click();

    const path = "/result/contents/0/fields/BillingAddress";
    const node = page.locator(`[data-json-path="${path}"]`);
    const heading = node.locator(":scope > .cu-json-toggle");
    await expect(node).toHaveAttribute("aria-current", "location");
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await expect(heading).toBeInViewport({ ratio: 1 });
    const value = page.locator(`[data-json-path="${path}/valueString"]`);
    await expect(value).toBeInViewport();
    await expect(page.locator(`[data-json-path="${path}/spans"]`)).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`[data-json-path="${path}/spans/0"]`)).toHaveCount(0);
    await expect(page.locator('[data-json-path="/result/infos"]')).toHaveAttribute("aria-expanded", "true");
    await expect(search).toHaveValue("apiVersion");
    await expect(result).toBeFocused();
    await expect(canvas).toHaveAttribute("aria-label", pageName!);
    await expect(zoom).toHaveValue("150");
    await expect.poll(sourceScroll).toEqual(saved);

    await heading.click();
    await fields.click();
    await result.click();
    await expect(node).toHaveAttribute("aria-expanded", "false");
    await expect(node).not.toHaveAttribute("aria-current", "location");
});

test("Fields to Result does not jump to a label-only field in a different content", async ({ page }) => {
    const field = (valueString: string) => ({ type: "string", valueString });
    await page.getByLabel("Choose local label JSON", { exact: true }).setInputFiles({
        name: "result-usability.labels.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ fieldLabels: { LabelOnly: field("Reference value") } })),
    });
    await upload(page, { apiVersion: "2025-11-01", contents: [document(), {
        ...document(), fields: { LabelOnly: field("Extracted from the second content") },
    }] });
    const fields = page.getByRole("tab", { name: "Fields", exact: true });
    const result = page.getByRole("tab", { name: "Result", exact: true });
    const contents = page.locator('[data-json-path="/contents"]');
    await fields.click();
    const label = page.getByRole("button", { name: "Select label value of LabelOnly", exact: true });
    await label.click();
    await expect(label).toHaveAttribute("aria-pressed", "true");
    await result.click();
    await expect(contents).toHaveAttribute("aria-expanded", "false");

    await selectContent(page, 1);
    await fields.click();
    await page.getByRole("button", { name: "LabelOnly", exact: true }).click();
    await result.click();
    const path = "/contents/1/fields/LabelOnly";
    await expect(page.locator(`[data-json-path="${path}"]`)).toHaveAttribute("aria-current", "location");
    await expect(page.locator(`[data-json-path="${path}/valueString"]`)).toContainText("Extracted from the second content");
    await expect(page.locator('[data-json-path="/contents/0"]')).toHaveAttribute("aria-expanded", "false");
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
    await selectContent(page, 1);
    await expect(page.locator('[data-json-path="/diagnostic/entries/100"] > .cu-json-toggle')).toHaveAttribute("aria-expanded", "true");
    expect(await page.getByRole("treeitem").count()).toBeLessThan(120);
    await upload(page, { ...value, diagnostic: { entries: ["replacement"] } }, "replacement.result.json");
    await expect(page.locator('[data-json-path="/diagnostic"] > .cu-json-toggle')).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator('[data-json-path="/diagnostic/entries/100"]')).toHaveCount(0);
    await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(0);
});

test("Result and View Full Text can jump directly to the 70th of 100 matches without turning the PDF page", async ({ page }) => {
    const raw = Array.from({ length: 100 }, (_, index) =>
        `jump-token-${String(index + 1).padStart(3, "0")} ${"padding ".repeat(20)}`).join("\n");
    const canvas = page.getByTestId("source-canvas");
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
    await upload(page, { apiVersion: "2025-11-01", contents: [document(raw)] });
    const toolbar = page.getByRole("group", { name: "Result JSON toolbar", exact: true });
    await toolbar.getByRole("searchbox", { name: "Search result JSON", exact: true }).fill("jump-token-");
    const matchNumber = toolbar.getByRole("textbox", { name: "Match number", exact: true });
    await expect(toolbar.getByRole("status", { name: "JSON search results", exact: true })).toHaveText("1 / 100");
    await matchNumber.fill("70");
    await matchNumber.press("Enter");
    await expect(matchNumber).toHaveValue("70");
    await expect(matchNumber).toBeFocused();
    const hit = page.locator("mark[data-json-tree-match]");
    await expect(hit).toBeInViewport();
    await expect(hit.locator("..")).toContainText("jump-token-070");
    await toolbar.getByRole("button", { name: "Next match", exact: true }).click();
    await expect(matchNumber).toHaveValue("71");
    await expect(hit.locator("..")).toContainText("jump-token-071");
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");

    await page.getByRole("button", { name: "View full text for /contents/0/markdown", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "markdown", exact: true });
    await dialog.getByRole("searchbox", { name: "Search full text", exact: true }).fill("jump-token-");
    const fullNumber = dialog.getByRole("textbox", { name: "Match number", exact: true });
    const status = dialog.getByRole("status", { name: "Full text search results", exact: true });
    const text = dialog.getByRole("region", { name: "Full JSON string", exact: true });
    await expect(status).toHaveText("1 / 100");
    await fullNumber.fill("70");
    await fullNumber.press("Enter");
    await expect(status).toHaveText("70 / 100");
    await expect(fullNumber).toBeFocused();
    await visibleMatch(text);
    await expect(text.locator("[data-json-search-active]").first().locator("..")).toContainText("jump-token-070");
    await fullNumber.fill("101");
    await fullNumber.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("Enter a whole match number from 1 to 100.");
    await expect(status).toHaveText("70 / 100");
    await fullNumber.press("Escape");
    await expect(fullNumber).toHaveValue("70");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Previous text match", exact: true }).click();
    await expect(status).toHaveText("69 / 100");
    await expect(text.locator("[data-json-search-active]").first().locator("..")).toContainText("jump-token-069");
    await dialog.getByRole("button", { name: "Close full text", exact: true }).click();
    await expect(canvas).toHaveAccessibleName("Rendered source page 2");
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
    const number = dialog.getByRole("textbox", { name: "Match number", exact: true });
    const [before, count, after] = await Promise.all([previous.boundingBox(), number.boundingBox(), next.boundingBox()]);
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
