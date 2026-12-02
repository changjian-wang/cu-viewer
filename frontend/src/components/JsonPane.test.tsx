// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { JsonPane, MAX_JSON_CHARACTERS, MAX_JSON_VALUES } from "./JsonPane";
import type { JsonPaneState } from "./JsonPane";

const dialogShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const dialogClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");

beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
});

afterEach(() => {
    cleanup();
    if (dialogShow) Object.defineProperty(HTMLDialogElement.prototype, "showModal", dialogShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    if (dialogClose) Object.defineProperty(HTMLDialogElement.prototype, "close", dialogClose);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("original JSON result presentation", () => {
    it("shows the original object and lets nested objects and arrays expand", () => {
        render(<JsonPane value={{
            status: "Succeeded",
            rawOnly: { values: ["first", "second"] },
        }} />);

        expect(screen.getByRole("tree", { name: "Original Analyze result JSON" })).toBeTruthy();
        expect(screen.getByText(/rawOnly/)).toBeTruthy();
        expect(screen.queryByText("\"first\"")).toBeNull();
        fireEvent.click(screen.getAllByRole("button", { name: "Expand JSON node" })[0]!);
        fireEvent.click(screen.getAllByRole("button", { name: "Expand JSON node" })[0]!);
        expect(screen.getByText("\"first\"")).toBeTruthy();
        expect(screen.getByText("\"second\"")).toBeTruthy();
    });

    it("reveals an escaped field on a later array page without replaying a pending JSON search", async () => {
        const rows = Array.from({ length: 101 }, (_, index) => ({ valueObject: {
            "Tax~/Address": { type: "string", valueString: `Address ${index}`, spans: [{ offset: 0, length: 7 }] },
        } }));
        const raw = { diagnostic: { message: "Earlier search" }, contents: [{
            fields: { Rows: { type: "array", valueArray: rows } },
        }] };
        const viewState: JsonPaneState = {
            tree: { nodes: new Map(), expansion: "root" }, scroll: { top: 0, left: 0 }, validation: null,
            search: { query: "Earlier search", position: 0 },
        };
        const array = "/contents/0/fields/Rows/valueArray";
        const path = `${array}/100/valueObject/Tax~0~1Address`;
        const { container } = render(<JsonPane value={raw} viewState={viewState} fieldPath={path} />);
        expect(container.querySelector(`[data-json-path="${path}"]`)?.getAttribute("aria-current")).toBe("location");
        expect(screen.getByText("Entries 101-101 of 101")).toBeTruthy();
        expect(screen.getByText('"Address 100"')).toBeTruthy();
        expect(screen.queryByText('"Address 0"')).toBeNull();
        expect(container.querySelector(`[data-json-path="${path}/spans"]`)?.getAttribute("aria-expanded")).toBe("false");
        await screen.findByText("1 / 1");
        expect(container.querySelector('[data-json-path="/diagnostic"]')?.getAttribute("aria-expanded")).toBe("false");
        expect(container.querySelectorAll('[aria-current="location"]')).toHaveLength(1);
    });

    it("finds literal text in original order across hidden branches, pages and the full contents of a long value", async () => {
        const values = Array.from({ length: 202 }, (_, index) => index === 201 ?
            { "Tag~/[hit]": `${"x".repeat(4_200)}\n[HIT] and [hit]` } : { unrelated: index });
        const original = { visible: "not filtered", nested: { values } };
        const { container } = render(<JsonPane value={original} />);
        const toolbar = screen.getByRole("group", { name: "Result JSON toolbar" });
        const search = within(toolbar).getByRole("searchbox", { name: "Search result JSON" });
        const active = () => container.querySelector("mark[data-json-tree-match]");
        expect(screen.queryByText(/Tag~/)).toBeNull();
        fireEvent.change(search, { target: { value: "[hit]" } });
        await within(toolbar).findByText("1 / 3");
        const position = within(toolbar).getByRole("status", { name: "JSON search results" });
        const previous = within(toolbar).getByRole<HTMLButtonElement>("button", { name: "Previous match" });
        const next = within(toolbar).getByRole<HTMLButtonElement>("button", { name: "Next match" });
        expect(active()?.textContent).toBe("[hit]");
        expect(active()?.closest("[data-json-path]")?.getAttribute("data-json-path")).toBe("/nested/values/201/Tag~0~1[hit]");
        expect(screen.getByText("Entries 201-202 of 202")).toBeTruthy();
        expect(screen.getByText('"not filtered"')).toBeTruthy();

        fireEvent.click(next);
        expect(position.textContent).toBe("2 / 3");
        expect(active()?.textContent).toBe("[HIT]");
        expect(active()?.parentElement?.textContent).toContain("\\n[HIT] and [hit]");
        expect(screen.getByRole("button", { name: "View full text for /nested/values/201/Tag~0~1[hit]" })).toBeTruthy();
        fireEvent.keyDown(search, { key: "Enter" });
        expect(position.textContent).toBe("3 / 3");
        fireEvent.click(next);
        expect(position.textContent).toBe("1 / 3");
        fireEvent.click(previous);
        expect(position.textContent).toBe("3 / 3");
        fireEvent.keyDown(search, { key: "Enter", shiftKey: true });
        expect(position.textContent).toBe("2 / 3");

        fireEvent.keyDown(search, { key: "Escape" });
        expect(active()).toBeNull();
        expect(within(toolbar).queryByRole("group", { name: "JSON match navigation" })).toBeNull();
        expect(screen.getByText("Entries 201-202 of 202")).toBeTruthy();
    });

    it("disables match buttons while indexing and when the query has no matches", async () => {
        render(<JsonPane value={{ text: "invoice" }} />);
        fireEvent.change(screen.getByRole("searchbox", { name: "Search result JSON" }), { target: { value: "missing" } });
        const previous = screen.getByRole<HTMLButtonElement>("button", { name: "Previous match" });
        const next = screen.getByRole<HTMLButtonElement>("button", { name: "Next match" });
        expect(previous.disabled).toBe(true);
        expect(next.disabled).toBe(true);
        await screen.findByText("No matches");
        expect(previous.disabled).toBe(true);
        expect(next.disabled).toBe(true);
    });

    it("validates the match number and keeps the selected match until a valid jump", async () => {
        const { container } = render(<JsonPane value={{ text: ["hit-first", "hit-second", "hit-third"] }} />);
        fireEvent.change(screen.getByRole("searchbox", { name: "Search result JSON" }), { target: { value: "hit" } });
        const number = await screen.findByRole<HTMLInputElement>("textbox", { name: "Match number" });
        const status = screen.getByRole("status", { name: "JSON search results" });
        const active = () => container.querySelector("mark[data-json-tree-match]")?.closest("[data-json-path]")?.getAttribute("data-json-path");
        for (const value of ["", "0", "4", "1.5", "2e0", "9007199254740992"]) {
            fireEvent.change(number, { target: { value } });
            fireEvent.keyDown(number, { key: "Enter" });
            expect(number.getAttribute("aria-invalid")).toBe("true");
            expect(screen.getByRole("alert").textContent).toBe("Enter a whole match number from 1 to 3.");
            expect(status.textContent).toBe("1 / 3");
            expect(active()).toBe("/text/0");
        }
        fireEvent.change(number, { target: { value: " 3 " } });
        fireEvent.keyDown(number, { key: "Enter" });
        expect(number.value).toBe("3");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(active()).toBe("/text/2");
        fireEvent.change(number, { target: { value: "2" } });
        fireEvent.blur(number);
        expect(number.value).toBe("3");
        expect(active()).toBe("/text/2");
        fireEvent.click(screen.getByRole("button", { name: "Next match" }));
        expect(number.value).toBe("1");
        expect(active()).toBe("/text/0");
    });

    it("collapses and expands from the toolbar without resetting the chosen collection page", async () => {
        const values = Array.from({ length: 110 }, (_, index) => ({ child: { index } }));
        const { container } = render(<JsonPane value={{ values }} />);
        const toolbar = screen.getByRole("group", { name: "Result JSON toolbar" });
        const collapse = within(toolbar).getByRole("button", { name: "Collapse all" });
        const expand = within(toolbar).getByRole("button", { name: "Expand all" });
        fireEvent.click(expand);
        await screen.findByText("Entries 1-100 of 110");
        fireEvent.click(screen.getByRole("button", { name: "Last JSON entries at /values page" }));
        expect(container.querySelector('[data-json-path="/values/109/child/index"]')).toBeTruthy();
        fireEvent.click(collapse);
        expect(screen.getAllByRole("treeitem")).toHaveLength(1);
        fireEvent.click(expand);
        await screen.findByText("Entries 101-110 of 110");
        expect(container.querySelector('[data-json-path="/values/109/child/index"]')).toBeTruthy();
    });

    it("rejects circular and non-JSON values explicitly", () => {
        const circular: { self?: unknown } = {};
        circular.self = circular;
        const { rerender } = render(<JsonPane value={circular} />);
        expect(screen.getByRole("alert").textContent).toContain("JSON could not be displayed");

        rerender(<JsonPane value={{ value: undefined }} />);
        expect(screen.getByRole("alert").textContent).toContain("non-JSON undefined");
        rerender(<JsonPane value={undefined} />);
        expect(screen.getByRole("alert").textContent).toContain("non-JSON undefined");
    });

    it("previews a single span on hover and keyboard focus without expanding it", () => {
        const { container } = render(<JsonPane value={{ contents: [{
            markdown: "An invoice", pages: [{ words: [{ span: { offset: 3, length: 7 } }] }],
        }] }} />);
        const owner = "/contents/0/pages/0/words/0";
        for (const path of ["/contents", "/contents/0", "/contents/0/pages", "/contents/0/pages/0",
            "/contents/0/pages/0/words", owner]) {
            const toggle = container.querySelector<HTMLButtonElement>(`[data-json-path="${path}"] > .cu-json-toggle`);
            if (!toggle) throw new Error(`Missing JSON toggle: ${path}`);
            fireEvent.click(toggle);
        }
        const span = container.querySelector<HTMLElement>(`[data-json-path="${owner}/span"]`)!;
        const toggle = within(span).getByRole("button", { name: "Expand JSON node" });
        const trigger = span.querySelector(".cu-json-span-trigger")!;
        fireEvent.mouseEnter(trigger);
        expect(screen.getByRole("tooltip", { name: "Span preview" }).textContent).toBe("invoice");
        fireEvent.mouseLeave(span);
        expect(screen.queryByRole("tooltip")).toBeNull();
        act(() => toggle.focus());
        expect(screen.getByRole("tooltip", { name: "Span preview" }).textContent).toBe("invoice");
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
    });

    it("exposes the correct raw Markdown span on array/entry hover and keyboard focus without rendering HTML", () => {
        const value = { result: { stringEncoding: "codePoint", contents: [{
            markdown: "😀<b>$610.00</b>", fields: { Amount: { spans: [{ offset: 4, length: 7 }, { offset: 1, length: 3 }] } },
        }] } };
        const before = JSON.stringify(value);
        const { container } = render(<JsonPane value={value} />);
        for (const path of ["/result", "/result/contents", "/result/contents/0", "/result/contents/0/fields",
            "/result/contents/0/fields/Amount"]) {
            const toggle = container.querySelector<HTMLButtonElement>(`[data-json-path="${path}"] > .cu-json-toggle`);
            if (!toggle) throw new Error(`Missing JSON toggle: ${path}`);
            fireEvent.click(toggle);
        }
        const spans = container.querySelector<HTMLElement>('[data-json-path="/result/contents/0/fields/Amount/spans"]')!;
        expect(spans.hasAttribute("title")).toBe(false);
        const arrayTrigger = spans.querySelector<HTMLElement>(".cu-json-span-trigger")!;
        fireEvent.mouseEnter(arrayTrigger);
        let popup = screen.getByRole("tooltip", { name: "Span preview" });
        expect(popup.textContent).toBe("$610.00\n<b>");
        expect(popup.querySelector("b")).toBeNull();
        fireEvent.mouseLeave(arrayTrigger, { relatedTarget: popup });
        expect(screen.getByRole("tooltip")).toBe(popup);
        fireEvent.mouseLeave(popup);
        expect(screen.queryByRole("tooltip")).toBeNull();
        fireEvent.click(spans.querySelector("button")!);
        const entry = spans.querySelector<HTMLElement>('[data-json-path$="/spans/0"]')!;
        expect(entry.hasAttribute("title")).toBe(false);
        const toggle = entry.querySelector("button")!;
        act(() => toggle.focus());
        popup = screen.getByRole("tooltip", { name: "Span preview" });
        expect(popup.textContent).toBe("$610.00");
        expect(toggle.getAttribute("aria-description")).toBe("$610.00");
        expect(toggle.getAttribute("aria-describedby")).toBe(`${popup.id}-content`);
        fireEvent.mouseLeave(entry.querySelector(".cu-json-span-trigger")!);
        expect(screen.getByRole("tooltip")).toBe(popup);
        fireEvent.mouseEnter(arrayTrigger);
        expect(screen.getAllByRole("tooltip")).toHaveLength(1);
        expect(screen.getByRole("tooltip").textContent).toBe("$610.00\n<b>");
        expect(toggle.hasAttribute("aria-describedby")).toBe(false);
        fireEvent.mouseLeave(arrayTrigger);
        fireEvent.focus(toggle);
        expect(screen.getByRole("tooltip").textContent).toBe("$610.00");
        fireEvent.keyDown(toggle, { key: "Escape" });
        expect(screen.queryByRole("tooltip")).toBeNull();
        expect(document.activeElement).toBe(toggle);
        expect(container.querySelector("b")).toBeNull();
        expect(JSON.stringify(value)).toBe(before);
    });

    it("keeps span previews inside the viewport, above a bottom-edge trigger, and closes them on scroll", () => {
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockReturnValue(new DOMRect(window.innerWidth - 30, window.innerHeight - 30, 20, 20));
        vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
        const { container } = render(<JsonPane value={{ contents: [{
            markdown: "Value", spans: [{ offset: 0, length: 5 }],
        }] }} />);
        for (const path of ["/contents", "/contents/0"]) {
            fireEvent.click(container.querySelector(`[data-json-path="${path}"] > .cu-json-toggle`)!);
        }
        fireEvent.mouseEnter(container.querySelector(".cu-json-span-trigger")!);
        const popup = screen.getByRole<HTMLElement>("tooltip", { name: "Span preview" });
        expect(popup.textContent).toBe("Value");
        expect(popup.getAttribute("data-side")).toBe("above");
        expect(parseFloat(popup.style.left)).toBeGreaterThanOrEqual(8);
        expect(parseFloat(popup.style.left) + 200).toBeLessThanOrEqual(window.innerWidth - 8);
        expect(parseFloat(popup.style.top)).toBeGreaterThanOrEqual(8);
        expect(parseFloat(popup.style.top) + 80).toBeLessThanOrEqual(window.innerHeight - 38);
        expect(container.contains(popup)).toBe(false);
        fireEvent.scroll(popup.querySelector(".cu-json-span-content")!);
        expect(screen.getByRole("tooltip")).toBe(popup);
        fireEvent.scroll(document);
        expect(screen.queryByRole("tooltip")).toBeNull();
    });

    it("opens a large array in bounded pages and reaches the original last entry", async () => {
        const values = Object.freeze(Array.from({ length: MAX_JSON_VALUES + 1 }, (_, index) =>
            index === MAX_JSON_VALUES ? "last original entry" : index));
        render(<JsonPane value={Object.freeze({ values })} />);
        const tree = await screen.findByRole("tree", { name: "Original Analyze result JSON" });
        const array = tree.querySelector<HTMLElement>('[data-json-path="/values"]');
        if (!array) throw new Error("The original array is missing.");
        fireEvent.click(within(array).getByRole("button", { name: "Expand JSON node" }));
        expect(within(tree).getAllByRole("treeitem").length).toBeLessThanOrEqual(102);
        expect(screen.queryByText('"last original entry"')).toBeNull();
        fireEvent.click(within(array).getByRole("button", { name: "Last JSON entries at /values page" }));
        expect(screen.getByText('"last original entry"')).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("summarizes long strings safely and preserves JSON escapes in the full viewer without losing tree position", () => {
        const value = `${"x".repeat(239)}\u{1f600}${"y".repeat(3_750)}\r\n\t"quoted"\\\n<img src="https://example.invalid/image">original-tail`;
        const original = Object.freeze({ markdown: value, after: "Following field" });
        const { container } = render(<JsonPane value={original} />);
        expect(container.querySelector(".cu-json-string")?.textContent).toBe(JSON.stringify("x".repeat(239)));
        expect(screen.queryByRole("button", { name: /JSON string.*page/ })).toBeNull();
        const trigger = screen.getByRole("button", { name: "View full text for /markdown" });
        const scroll = trigger.closest<HTMLElement>(".cu-rich-result-scroll");
        if (!scroll) throw new Error("The JSON viewport is missing.");
        scroll.scrollTop = 320; scroll.scrollLeft = 12;
        fireEvent.click(trigger);
        const dialog = screen.getByRole("dialog", { name: "markdown" });
        const text = within(dialog).getByRole("region", { name: "Full JSON string" });
        expect(text.textContent).toBe(JSON.stringify(value));
        expect(text.textContent).not.toContain("\n");
        expect(text.textContent).not.toContain("\t");
        expect(text.querySelector(".cu-json-syntax-tag")).not.toBeNull();
        expect(text.querySelector(".cu-json-syntax-escape")).not.toBeNull();
        expect(dialog.querySelector("img")).toBeNull();
        expect(document.activeElement).toBe(text);
        scroll.scrollTop = 0;
        fireEvent.click(within(dialog).getByRole("button", { name: "Close full text" }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(scroll.scrollTop).toBe(320);
        expect(scroll.scrollLeft).toBe(12);
        expect(original.markdown).toBe(value);
        expect(screen.getByText('"Following field"')).toBeTruthy();
    });

    it("keeps a large string's tree preview bounded and opens the same full-value viewer", async () => {
        const value = `${"x".repeat(MAX_JSON_CHARACTERS)}original-tail`;
        const { container } = render(<JsonPane value={{ markdown: value }} />);
        await screen.findByRole("tree", { name: "Original Analyze result JSON" });
        expect(container.querySelector(".cu-json-string")?.textContent?.length).toBeLessThan(250);
        fireEvent.click(screen.getByRole("button", { name: "View full text for /markdown" }));
        expect(screen.getByRole("dialog", { name: "markdown" })).toBeTruthy();
        expect(screen.getByText(`${value.length.toLocaleString("en-US")} characters`, { selector: ".cu-json-string-count" })).toBeTruthy();
    });

    it("closes on cancel without bubbling Escape and discards an open viewer when input changes", () => {
        const onKeyDown = vi.fn();
        const original = { value: "x".repeat(4_001) };
        const { rerender } = render(<div onKeyDown={onKeyDown}><JsonPane value={original} /></div>);
        const trigger = screen.getByRole("button", { name: "View full text for /value" });
        fireEvent.click(trigger);
        let dialog = screen.getByRole("dialog");
        fireEvent.keyDown(dialog, { key: "Escape" });
        expect(onKeyDown).not.toHaveBeenCalled();
        fireEvent(dialog, new Event("cancel", { cancelable: true }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(document.activeElement).toBe(trigger);
        fireEvent.click(trigger);
        dialog = screen.getByRole("dialog");
        rerender(<div onKeyDown={onKeyDown}><JsonPane value={{ value: "Replacement" }} /></div>);
        expect(dialog.hasAttribute("open")).toBe(false);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByText('"Replacement"')).toBeTruthy();
        rerender(<div onKeyDown={onKeyDown}><JsonPane value={original} /></div>);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("searches the complete displayed literal, navigates matches and clears highlighting without changing text", async () => {
        const value = "x".repeat(4_001) + " A+b A+B";
        render(<JsonPane value={{ markdown: value }} />);
        fireEvent.click(screen.getByRole("button", { name: "View full text for /markdown" }));
        const dialog = screen.getByRole("dialog");
        const input = within(dialog).getByRole("searchbox", { name: "Search full text" });
        fireEvent.change(input, { target: { value: "a+b" } });
        await within(dialog).findByText("1 / 2");
        expect(dialog.querySelectorAll(".cu-json-find-match")).toHaveLength(2);
        fireEvent.click(within(dialog).getByRole("button", { name: "Next text match" }));
        expect(within(dialog).getByText("2 / 2")).toBeTruthy();
        fireEvent.keyDown(input, { key: "Enter" });
        expect(within(dialog).getByText("1 / 2")).toBeTruthy();
        fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
        expect(within(dialog).getByText("2 / 2")).toBeTruthy();
        fireEvent.change(input, { target: { value: "missing" } });
        await within(dialog).findByText("No matches");
        expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Next text match" }).disabled).toBe(true);
        fireEvent.change(input, { target: { value: "" } });
        expect(dialog.querySelector(".cu-json-find-match")).toBeNull();
        expect(within(dialog).getByRole("region", { name: "Full JSON string" }).textContent).toBe(JSON.stringify(value));
    });

    it("validates the entire large input, including invalid values after the former limit", async () => {
        const values = Array.from({ length: MAX_JSON_VALUES + 1 }, () => 0);
        const { rerender } = render(<JsonPane value={{ values, invalid: undefined }} />);
        expect((await screen.findByRole("alert")).textContent).toContain("non-JSON undefined");
        const circular: { values: number[]; self?: unknown } = { values };
        circular.self = circular;
        rerender(<JsonPane value={circular} />);
        expect((await screen.findByRole("alert")).textContent).toContain("circular");
    });
});
