// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResultViewer } from "../src/ContentUnderstandingResultViewer";
import { App } from "./App";
import { readPdfRecommendationBatches } from "../src/source/pdfSource";

vi.mock("../src/source/pdfSource", () => ({ readPdfRecommendationBatches: vi.fn() }));

vi.mock("../src/ContentUnderstandingResultViewer", () => ({
    ResultViewer: (props: Parameters<typeof ResultViewer>[0]) => <section aria-label="Viewer">
        <output data-testid="source">{typeof props.source === "string" ? props.source : "none"}</output>
        <output data-testid="order">{JSON.stringify(props.fieldOrder) ?? "browser"}</output>
        <output data-testid="labels">{JSON.stringify(props.labels) ?? "none"}</output>
        <output data-testid="result">{JSON.stringify(props.result) ?? "none"}</output>
        <output data-testid="theme">{props.theme?.mode ?? "browser"}</output>
        <button disabled={!props.onFieldOrderChange}
            onClick={() => props.onFieldOrderChange?.({ $root: ["/B", "/A"] })}>B first</button>
        <button disabled={!props.onFieldOrderChange}
            onClick={() => props.onFieldOrderChange?.({ $root: ["/A", "/B"] })}>A first</button>
        <button disabled={!props.onFieldOrderChange} onClick={() => props.onFieldOrderChange?.({})}>Reset</button>
        <button disabled={!props.markdownLineBreaks?.onChange} aria-pressed={props.markdownLineBreaks?.enabled}
            onClick={() => props.markdownLineBreaks?.onChange?.(!props.markdownLineBreaks.enabled)}>Line breaks</button>
        {props.showThemeSetting !== false &&
            <button disabled={!props.theme?.onChange} onClick={() => props.theme?.onChange?.("light")}>Light theme</button>}
        {props.theme?.error && <p role="alert">{props.theme.error}</p>}
    </section>,
}));

const result = { apiVersion: "2026-06-01-preview", analyzerId: "prebuilt-invoice", contents: [{
    kind: "document", fields: {
        A: { type: "string", valueString: "A" }, B: { type: "string", valueString: "B" },
        New: { type: "string", valueString: "New" },
        Group: { type: "array", valueArray: [{ type: "string", valueString: "row" }] },
    },
}] };
const session = { source: "./source/invoice.pdf", name: "invoice.pdf", result, fieldOrderUrl: "./field-order" };
const comparisonSession = { ...session, labels: { fieldLabels: {
    LabelOnly: { type: "string", valueString: "Expected value" },
} } };
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
    window.history.replaceState({}, "", "/viewer-session/");
    fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    vi.mocked(readPdfRecommendationBatches).mockReset();
});

describe("CLI Markdown preference bridge", () => {
    it("restores the host value and changes the preview only after an explicit successful write", async () => {
        fetcher.mockResolvedValueOnce(json({ ...session, showLineBreaksUrl: "./show-line-breaks" }))
            .mockResolvedValueOnce(json({})).mockResolvedValueOnce(json(true))
            .mockResolvedValueOnce(new Response(null, { status: 500 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        render(<App />);
        const toggle = await screen.findByRole("button", { name: "Line breaks" });
        expect(toggle.getAttribute("aria-pressed")).toBe("true");
        expect(fetcher).toHaveBeenCalledTimes(3);
        fireEvent.click(toggle);
        expect((await screen.findByRole("alert")).textContent).toContain("was not saved");
        expect(toggle.getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(toggle);
        await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("false"));
        expect(fetcher.mock.calls[4]?.[1]).toMatchObject({ method: "PUT", body: "false" });
        expect(screen.queryByRole("alert")).toBeNull();
    });
});

describe("CLI Viewer theme preference bridge", () => {
    it("restores the saved mode and keeps it if a change cannot be saved", async () => {
        fetcher.mockResolvedValueOnce(json({ ...session, themeUrl: "./theme" }))
            .mockResolvedValueOnce(json("dark")).mockResolvedValueOnce(json({}))
            .mockResolvedValueOnce(new Response(null, { status: 500 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        render(<App />);
        const control = await screen.findByRole<HTMLButtonElement>("button", { name: "Light theme" });
        const theme = screen.getByTestId("theme");
        expect(theme.textContent).toBe("dark");
        expect(fetcher).toHaveBeenCalledTimes(3);
        fireEvent.click(control);
        expect((await screen.findByRole("alert")).textContent).toContain("Viewer theme was not saved");
        expect(theme.textContent).toBe("dark");
        await waitFor(() => expect(control.disabled).toBe(false));
        fireEvent.click(control);
        await waitFor(() => expect(theme.textContent).toBe("light"));
        expect(fetcher.mock.calls[4]?.[1]).toMatchObject({ method: "PUT", body: '"light"' });
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("keeps one batch theme in Files when switching documents and restores a saved choice", async () => {
        const files = [
            { id: "1", name: "invoice.pdf", directory: ".", status: "ready" },
            { id: "2", name: "report.docx", directory: ".", status: "reused" },
        ];
        let saved = "dark";
        fetcher.mockImplementation((input, request) => {
            const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
            switch (url.pathname) {
                case "/viewer-session/session.json":
                    return Promise.resolve(json({ files, themeUrl: "./theme" }));
                case "/viewer-session/theme":
                    if (request?.method === "PUT") {
                        if (request.body === '"light"') saved = "light";
                        else if (request.body === '"system"') saved = "system";
                        else return Promise.reject(new Error("Unexpected theme preference"));
                        return Promise.resolve(new Response(null, { status: 204 }));
                    }
                    return Promise.resolve(json(saved));
                case "/viewer-session/documents/1/session.json":
                    return Promise.resolve(json({ source: "./source/invoice.pdf", name: "invoice.pdf", result, themeUrl: "./theme" }));
                case "/viewer-session/documents/2/session.json":
                    return Promise.resolve(json({ source: null, name: "report.docx", result, themeUrl: "./theme" }));
                default:
                    return Promise.reject(new Error(`Unexpected request: ${url.pathname}`));
            }
        });
        const view = render(<App />);
        const sidebar = await screen.findByRole("complementary", { name: "Batch files" });
        const control = within(sidebar).getByRole("button", { name: "Theme" });
        expect(control.title).toBe("Theme: Dark");
        expect((await screen.findByTestId("theme")).textContent).toBe("dark");
        expect(screen.queryByRole("button", { name: "Light theme" })).toBeNull();

        fireEvent.click(control);
        const expandedPanel = within(sidebar).getByRole("dialog", { name: "Theme" });
        expect(within(expandedPanel).getByRole("button", { name: "Dark", pressed: true })).toBe(document.activeElement);
        fireEvent.click(within(expandedPanel).getByRole("button", { name: "Light" }));
        await waitFor(() => expect(screen.getByTestId("theme").textContent).toBe("light"));
        fireEvent.keyDown(expandedPanel, { key: "Escape" });
        fireEvent.click(within(sidebar).getByRole("button", { name: "report.docx, Reused result" }));
        expect((await screen.findByTestId("source")).textContent).toBe("none");
        expect(screen.getByTestId("theme").textContent).toBe("light");
        expect(screen.getByRole("button", { name: "Theme" })).toBe(control);
        expect(control.title).toBe("Theme: Light");
        expect(fetcher).toHaveBeenCalledTimes(5);
        fireEvent.click(within(sidebar).getByRole("button", { name: "Collapse file list" }));
        expect(within(sidebar).getByRole("button", { name: "Theme" })).toBe(control);
        expect(screen.getByTestId("theme").textContent).toBe("light");

        const trigger = within(sidebar).getByRole("button", { name: "Theme" });
        fireEvent.click(trigger);
        const panel = within(sidebar).getByRole("dialog", { name: "Theme" });
        expect(within(panel).getByRole("button", { name: "Light", pressed: true })).toBe(document.activeElement);
        fireEvent.click(within(panel).getByRole("button", { name: "Follow system" }));
        await waitFor(() => expect(screen.getByTestId("theme").textContent).toBe("system"));
        expect(fetcher.mock.calls[5]?.[1]).toMatchObject({ method: "PUT", body: '"system"' });
        fireEvent.keyDown(within(panel).getByRole("button", { name: "Follow system", pressed: true }), { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "Theme" })).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(within(sidebar).getByRole("button", { name: "Expand file list" }).getAttribute("aria-expanded")).toBe("false");

        view.unmount();
        render(<App />);
        const restored = await screen.findByRole("button", { name: "Theme" });
        expect(restored.title).toBe("Theme: Follow system");
        expect((await screen.findByTestId("theme")).textContent).toBe("system");
    });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("analyzes only the explicitly selected file, then preselects a compatible analyzer without submitting", async () => {
    const files = [
        { id: "1", name: "first.pdf", directory: ".", status: "pending" },
        { id: "2", name: "next.pdf", directory: ".", status: "pending" },
        { id: "3", name: "picture.png", directory: ".", status: "pending" },
    ];
    let starts = 0;
    let completed = false;
    fetcher.mockImplementation((input, request) => {
        const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
        switch (url.pathname) {
            case "/viewer-session/session.json":
                return Promise.resolve(json({
                    analyzers: ["prebuilt-layout", "custom"],
                    files: files.map(file => {
                        if (file.id === "1" && starts > 0) return { ...file, status: completed ? "ready" : "analyzing" };
                        return completed && file.id === "2" ? { ...file, suggestedAnalyzer: "custom" } : file;
                    }),
                }));
            case "/viewer-session/documents/1/analyze":
                expect(request).toMatchObject({ method: "POST", body: '"custom"' });
                starts++;
                return Promise.resolve(new Response(null, { status: 202 }));
            case "/viewer-session/documents/1/session.json":
                return Promise.resolve(json({ source: "./source/first.pdf", name: "first.pdf", result }));
            default:
                return Promise.reject(new Error(`Unexpected request: ${url.pathname}`));
        }
    });
    render(<App />);
    const source = await screen.findByRole("region", { name: "Source document" });
    expect(within(source).getByRole("heading", { name: "first.pdf" })).toBeTruthy();
    expect(within(source).getByText("Not analyzed yet")).toBeTruthy();
    expect(source.querySelector('[data-icon="filePdf"] svg[aria-hidden="true"]')).not.toBeNull();
    expect(within(source).getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" }).value).toBe("");
    expect(within(source).getByRole<HTMLButtonElement>("button", { name: "Analyze file" }).disabled).toBe(true);
    fireEvent.change(within(source).getByRole("combobox", { name: "Analyzer" }), { target: { value: "custom" } });
    expect(starts).toBe(0);
    const analyze = within(source).getByRole("button", { name: "Analyze file" });
    fireEvent.click(analyze);
    fireEvent.click(analyze);
    await within(source).findByText("Analyzing…");
    fireEvent.click(screen.getByRole("button", { name: "next.pdf, Pending" }));
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" }).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "first.pdf, Analyzing" }));
    expect(within(source).getByRole("heading", { name: "first.pdf" })).toBeTruthy();
    const running = within(source).getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    expect(running.value).toBe("custom");
    expect(running.disabled).toBe(true);
    expect(within(source).queryByRole("button", { name: "Analyze file" })).toBeNull();
    completed = true;
    expect((await screen.findByTestId("source", {}, { timeout: 2000 })).textContent).toContain("/documents/1/source/first.pdf");
    fireEvent.click(screen.getByRole("button", { name: "next.pdf, Pending" }));
    const suggested = screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    expect(suggested.value).toBe("custom");
    expect(suggested.getAttribute("aria-describedby")).toBe("cli-file-analyzer-suggestion");
    expect(screen.getByText("Suggested based on your last analysis")).toBeTruthy();
    fireEvent.change(suggested, { target: { value: "prebuilt-layout" } });
    expect(screen.queryByText("Suggested based on your last analysis")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Collapse file list" }));
    fireEvent.click(screen.getByRole("button", { name: "picture.png, Pending" }));
    const picture = screen.getByRole("region", { name: "Source document" });
    expect(picture.querySelector('[data-icon="fileImage"] svg[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" }).value).toBe("");
    expect(starts).toBe(1);
});

it("adds files to an empty Viewer without analyzing, then offers a download after explicit analysis", async () => {
    const files: { id: string; name: string; directory: string; status: string }[] = [];
    const submitted: string[] = [];
    let catalogReady = false;
    fetcher.mockImplementation((input, request) => {
        const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
        switch (url.pathname) {
            case "/viewer-session/session.json":
                return Promise.resolve(json({ onDemand: true, files, ...(catalogReady ? { analyzers: ["prebuilt-layout"] } : {}) }));
            case "/viewer-session/files": {
                const file = request?.body instanceof FormData ? request.body.get("file") : undefined;
                if (!(file instanceof File)) return Promise.reject(new Error("Expected a staged file"));
                files.push({ id: String(files.length + 1), name: file.name, directory: "", status: "pending" });
                return Promise.resolve(new Response(null, { status: 201 }));
            }
            case "/viewer-session/analyzers":
                expect(files.length).toBeGreaterThan(0);
                catalogReady = true;
                return Promise.resolve(new Response(null, { status: 204 }));
            case "/viewer-session/documents/2/analyze":
                submitted.push(url.pathname);
                expect(request).toMatchObject({ method: "POST", body: '"prebuilt-layout"' });
                files[1]!.status = "ready";
                return Promise.resolve(new Response(null, { status: 202 }));
            case "/viewer-session/documents/2/session.json":
                return Promise.resolve(json({ source: null, name: "photo.png", result }));
            default:
                return Promise.reject(new Error(`Unexpected request: ${url.pathname}`));
        }
    });
    render(<App />);
    const empty = await screen.findByRole("region", { name: "Add files to get started" });
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Analyze file" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Choose local files"), {
        target: { files: [new File(["PDF"], "report.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(files.map(file => file.name)).toEqual(["report.pdf"]));
    const dropTarget = empty.isConnected ? empty : screen.getByRole("complementary", { name: "Batch files" });
    fireEvent.drop(dropTarget, {
        dataTransfer: { types: ["Files"], files: [new File(["image"], "photo.png", { type: "image/png" })] },
    });
    const photo = await screen.findByRole("button", { name: "photo.png, Pending" }, { timeout: 2000 });
    fireEvent.click(photo);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    await waitFor(() => expect(select.disabled).toBe(false), { timeout: 2000 });
    expect(submitted).toEqual([]);
    fireEvent.change(select, { target: { value: "prebuilt-layout" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze file" }));
    const download = await screen.findByRole<HTMLAnchorElement>("link", { name: "Download JSON" }, { timeout: 2000 });
    expect(new URL(download.href).pathname).toBe("/viewer-session/documents/2/result.json");
    expect(submitted).toEqual(["/viewer-session/documents/2/analyze"]);
});

it("offers Layout for a mixed PDF but leaves an inconclusive PDF manual, without OCR or automatic analysis", async () => {
    const text = "Invoice\nBill to: Contoso\nTotal $21.00";
    const mixed = [text, "Statement period\nOpening balance\nClosing balance"];
    const unknown = [text, ""];
    const files = [
        { id: "1", name: "invoice.pdf", directory: "", status: "pending", recommendation: { format: "pdf", canOCR: true } },
        { id: "2", name: "mixed.pdf", directory: "", status: "pending", suggestedAnalyzer: "prebuilt-invoice",
            recommendation: { format: "pdf", canOCR: true } },
        { id: "3", name: "unknown.pdf", directory: "", status: "pending", suggestedAnalyzer: "prebuilt-invoice",
            recommendation: { format: "pdf", canOCR: true } },
    ];
    const posts: string[] = [];
    const cases = [
        { path: "/viewer-session/documents/1/recommend", pages: [text], types: ["invoice"] },
        { path: "/viewer-session/documents/2/recommend", pages: mixed, types: ["invoice", "bank statement"] },
        { path: "/viewer-session/documents/3/recommend", pages: unknown, types: ["invoice", ""] },
    ];
    for (const { pages } of cases) {
        vi.mocked(readPdfRecommendationBatches).mockImplementationOnce(async (_url, _signal, inspect) => {
            await inspect({ texts: pages, checked: pages.length, total: pages.length });
            return { pageCount: pages.length, scan: false };
        });
    }
    fetcher.mockImplementation((input, request) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (request?.method === "POST") posts.push(path);
        if (path.endsWith("/session.json")) {
            return Promise.resolve(json({ onDemand: true, files, analyzers: ["prebuilt-invoice", "prebuilt-layout", "prebuilt-read"] }));
        }
        const fixture = cases.find(sample => sample.path === path);
        if (!fixture) return Promise.reject(new Error(`Unexpected request: ${path}`));
        expect(request).toMatchObject({ method: "POST", body: JSON.stringify(fixture.pages) });
        return Promise.resolve(json(fixture.types));
    });
    render(<App />);
    const recommendation = await screen.findByRole("region", { name: "Analyzer recommendation" });
    expect(recommendation.textContent).toContain("prebuilt-invoice");
    expect(recommendation.textContent).toContain("read locally");
    expect(vi.mocked(readPdfRecommendationBatches).mock.calls[0]?.[0].pathname).toBe("/viewer-session/documents/1/source/invoice.pdf");
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    expect(select.value).toBe("");
    fireEvent.click(within(recommendation).getByRole("button", { name: "Use recommendation" }));
    expect(select.value).toBe("prebuilt-invoice");
    expect(posts).toEqual(["/viewer-session/documents/1/recommend"]);

    fireEvent.click(screen.getByRole("button", { name: "mixed.pdf, Pending" }));
    const layout = await screen.findByRole("region", { name: "Analyzer recommendation" });
    expect(layout.textContent).toContain("prebuilt-layout");
    expect(layout.textContent).toContain("Different document types were detected");
    expect(layout.textContent).toContain("across 2 pages, read locally");
    const mixedSelect = screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    expect(mixedSelect.value).toBe("");
    fireEvent.click(within(layout).getByRole("button", { name: "Use recommendation" }));
    expect(mixedSelect.value).toBe("prebuilt-layout");
    expect(screen.queryByRole("button", { name: "Get recommendation" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "unknown.pdf, Pending" }));
    await screen.findByText("No confident recommendation. Choose an analyzer.");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" }).value).toBe("");
    expect(screen.queryByRole("button", { name: "Get recommendation" })).toBeNull();
    expect(posts).toEqual(cases.map(sample => sample.path));
});

it("waits for the last batch of a 41-page PDF before recommending an analyzer", async () => {
    let finish!: () => void;
    const lastBatch = new Promise<void>(resolve => { finish = resolve; });
    const invoices = Array.from({ length: 20 }, () => "Invoice\nBill to: Contoso\nTotal $21.00");
    const statement = "Statement of account";
    vi.mocked(readPdfRecommendationBatches).mockImplementationOnce(async (_url, _signal, inspect) => {
        await inspect({ texts: invoices, checked: 20, total: 41 });
        await inspect({ texts: invoices, checked: 40, total: 41 });
        await lastBatch;
        await inspect({ texts: [statement], checked: 41, total: 41 });
        return { pageCount: 41, scan: false };
    });
    const posts: string[] = [];
    fetcher.mockImplementation((input, request) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (request?.method === "POST") posts.push(path);
        if (path.endsWith("/session.json")) return Promise.resolve(json({
            onDemand: true, analyzers: ["prebuilt-invoice", "prebuilt-layout", "prebuilt-read"],
            files: [{ id: "1", name: "long.pdf", directory: "", status: "pending",
                recommendation: { format: "pdf", canOCR: true } }],
        }));
        if (path === "/viewer-session/documents/1/recommend") return Promise.resolve(json(
            request?.body === JSON.stringify([statement]) ? ["bank statement"] : invoices.map(() => "invoice"),
        ));
        return Promise.reject(new Error(`Unexpected request: ${path}`));
    });
    render(<App />);
    await screen.findByText("Checking the PDF text locally (40 of 41 pages)...");
    expect(screen.queryByRole("button", { name: "Use recommendation" })).toBeNull();
    finish();
    const layout = await screen.findByRole("region", { name: "Analyzer recommendation" });
    expect(layout.textContent).toContain("prebuilt-layout");
    expect(layout.textContent).toContain("across 41 pages, read locally");
    expect(screen.queryByRole("button", { name: "Get recommendation" })).toBeNull();
    expect(posts).toEqual(Array.from({ length: 3 }, () => "/viewer-session/documents/1/recommend"));
});

it("only starts Azure OCR on request, and only starts field extraction on Analyze file", async () => {
    let ocrRequested = false;
    const posts: string[] = [];
    fetcher.mockImplementation((input, request) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (request?.method === "POST") posts.push(path);
        if (path.endsWith("/session.json")) return Promise.resolve(json({
            onDemand: true, analyzers: ["prebuilt-layout", "prebuilt-read", "prebuilt-receipt"],
            files: [{ id: "1", name: "receipt.png", directory: "", status: "pending", recommendation: {
                format: "image", canOCR: true,
                ...(ocrRequested ? { ocr: { status: "done", analyzerId: "prebuilt-receipt" } } : {}),
            } }],
        }));
        if (path.endsWith("/recommend-ocr")) {
            ocrRequested = true;
            return Promise.resolve(new Response(null, { status: 202 }));
        }
        expect(path).toBe("/viewer-session/documents/1/analyze");
        expect(request).toMatchObject({ method: "POST", body: '"prebuilt-receipt"' });
        return Promise.resolve(new Response(null, { status: 202 }));
    });
    render(<App />);
    const get = await screen.findByRole("button", { name: "Get recommendation" });
    expect(get.getAttribute("aria-describedby")).toBe("cli-recommendation-ocr-note");
    expect(screen.getByText(/send the file to Azure.*OCR charges apply/)).toBeTruthy();
    expect(posts).toEqual([]);
    fireEvent.click(get);
    const use = await screen.findByRole("button", { name: "Use recommendation" }, { timeout: 2000 });
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    expect(select.value).toBe("");
    fireEvent.click(use);
    expect(select.value).toBe("prebuilt-receipt");
    expect(posts).toEqual(["/viewer-session/documents/1/recommend-ocr"]);
    fireEvent.click(screen.getByRole("button", { name: "Analyze file" }));
    expect(posts).toEqual(["/viewer-session/documents/1/recommend-ocr", "/viewer-session/documents/1/analyze"]);
    await screen.findByText("Analysis in progress");
});

it("keeps the file and analyzer after a confirmed first failure, and only retries on explicit confirmation", async () => {
    const attempts: (RequestInit | undefined)[] = [];
    const file = { id: "1", name: "receipt.png", directory: "" };
    fetcher.mockImplementation((input, request) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (path === "/viewer-session/session.json") {
            const current = attempts.length === 0 ? { status: "pending" }
                : attempts.length === 1 ? { status: "failed", message: "Unsupported document.",
                    analysisAttempt: { analyzerId: "prebuilt-layout", token: "RETRYTOKEN" } }
                    : { status: "ready", resultState: { analyzerId: "prebuilt-receipt", version: 1 } };
            return Promise.resolve(json({ onDemand: true, files: [{ ...file, ...current }],
                analyzers: ["prebuilt-layout", "prebuilt-receipt"] }));
        }
        if (path === "/viewer-session/documents/1/analyze") {
            attempts.push(request);
            return Promise.resolve(new Response(null, { status: 202 }));
        }
        if (path === "/viewer-session/documents/1/session.json") {
            return Promise.resolve(json({ source: null, name: file.name, result }));
        }
        return Promise.reject(new Error(`Unexpected request: ${path}`));
    });
    render(<App />);
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Analyzer" });
    fireEvent.change(select, { target: { value: "prebuilt-layout" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze file" }));
    const retry = await screen.findByRole("button", { name: "Retry analysis" });
    expect(screen.getByRole("button", { name: "receipt.png, Failed" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Unsupported document.");
    expect(select.value).toBe("prebuilt-layout");
    fireEvent.change(select, { target: { value: "prebuilt-receipt" } });
    expect(attempts).toHaveLength(1);
    fireEvent.click(retry);
    fireEvent.click(retry);
    await screen.findByRole("link", { name: "Download JSON" });
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toMatchObject({ method: "POST", body: '"prebuilt-receipt"', headers: { "If-Match": '"RETRYTOKEN"' } });
});

it("offers only a status check for an unconfirmed operation with a saved handle", async () => {
    const posts: string[] = [];
    let checked = false;
    let submitted = false;
    fetcher.mockImplementation((input, request) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        if (request?.method === "POST") posts.push(path);
        if (path === "/viewer-session/session.json") return Promise.resolve(json({
            onDemand: true, analyzers: ["prebuilt-layout"],
            files: [
                { id: "1", name: "known.pdf", directory: "", ...(checked ? {
                    status: "ready", resultState: { analyzerId: "prebuilt-layout", version: 1 },
                } : { status: "unconfirmed", message: "Polling timed out.",
                    analysisAttempt: { analyzerId: "prebuilt-layout", token: "CHECKTOKEN" } }) },
                { id: "2", name: "unknown.pdf", directory: "", ...(submitted ? {
                    status: "unconfirmed", message: "Submission timed out.", analysisAttempt: { analyzerId: "prebuilt-layout" },
                } : { status: "pending" }) },
            ],
        }));
        if (path === "/viewer-session/documents/2/analyze") {
            submitted = true;
            return Promise.resolve(new Response(null, { status: 202 }));
        }
        if (path === "/viewer-session/documents/1/check-analysis") {
            expect(request).toMatchObject({ method: "POST", body: '"prebuilt-layout"', headers: { "If-Match": '"CHECKTOKEN"' } });
            checked = true;
            return Promise.resolve(new Response(null, { status: 202 }));
        }
        if (path === "/viewer-session/documents/1/session.json") {
            return Promise.resolve(json({ source: null, name: "known.pdf", result }));
        }
        return Promise.reject(new Error(`Unexpected request: ${path}`));
    });
    render(<App />);
    await screen.findByRole("button", { name: "Check analysis status" });
    fireEvent.click(screen.getByRole("button", { name: "unknown.pdf, Pending" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Analyzer" }), { target: { value: "prebuilt-layout" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze file" }));
    await screen.findByRole("button", { name: "unknown.pdf, Status unknown" });
    expect(screen.getByText(/No original operation is available to check/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check analysis status" })).toBeNull();
    expect(screen.queryByRole("button", { name: /analyze file|retry analysis/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "known.pdf, Status unknown" }));
    expect(screen.queryByRole("combobox", { name: "Analyzer" })).toBeNull();
    expect(posts).toEqual(["/viewer-session/documents/2/analyze"]);
    fireEvent.click(screen.getByRole("button", { name: "Check analysis status" }));
    await screen.findByRole("link", { name: "Download JSON" });
    expect(posts).toEqual(["/viewer-session/documents/2/analyze", "/viewer-session/documents/1/check-analysis"]);
});

it("opens the same file actions from More actions and the collapsed rail without selecting or submitting", async () => {
    const files = [
        { id: "1", name: "first.pdf", directory: "", status: "ready" },
        { id: "2", name: "second.pdf", directory: "", status: "ready",
            resultState: { analyzerId: "layout", version: 1, changeToken: "TOKEN" } },
    ];
    fetcher.mockResolvedValueOnce(json({ onDemand: true, files, analyzers: ["layout", "invoice"] }))
        .mockResolvedValueOnce(json({ source: "./source/first.pdf", name: "first.pdf", result }));
    render(<App />);
    await screen.findByTestId("source");
    expect(screen.queryByRole("button", { name: "More actions for first.pdf" })).toBeNull();
    const more = screen.getByRole("button", { name: "More actions for second.pdf" });
    const action = () => within(screen.getByRole("menu", { name: "File actions" }))
        .getByRole("menuitem", { name: "Change analyzer…" });
    fireEvent.click(more);
    expect(action()).toBe(document.activeElement);
    expect(screen.getByRole("button", { name: "first.pdf" }).getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(action(), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "File actions" })).toBeNull();
    expect(document.activeElement).toBe(more);

    fireEvent.click(screen.getByRole("button", { name: "Collapse file list" }));
    expect(screen.queryByRole("button", { name: "More actions for second.pdf" })).toBeNull();
    const second = screen.getByRole("button", { name: "second.pdf" });
    fireEvent.contextMenu(second);
    expect(action()).toBe(document.activeElement);
    expect(screen.getByRole("button", { name: "first.pdf" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("source").textContent).toContain("/documents/1/source/first.pdf");
    expect(fetcher).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(action(), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "File actions" })).toBeNull();
    expect(document.activeElement).toBe(second);
});

it("pairs each same-named file with its own result, keeps failures visible, and ignores a late response", async () => {
    const files = [
        { id: "1", name: "invoice.pdf", directory: "first", status: "ready" },
        { id: "2", name: "invoice.pdf", directory: "second", status: "reused" },
        { id: "3", name: "missing.pdf", directory: ".", status: "unavailable", message: "Could not read the saved result." },
    ];
    const data = { source: "./source/invoice.pdf", name: "invoice.pdf", result: { id: "first" } };
    let finishSecond: (value: Response) => void = () => { throw new Error("Second document was not requested."); };
    const second = new Promise<Response>(resolve => { finishSecond = resolve; });
    fetcher.mockResolvedValueOnce(json({ files })).mockResolvedValueOnce(json(data))
        .mockReturnValueOnce(second).mockResolvedValueOnce(json(data))
        .mockResolvedValueOnce(json({ ...data, result: { id: "second" } }))
        .mockResolvedValueOnce(json(data));
    render(<App />);
    await screen.findByText("2 of 3 viewable");
    const file1 = screen.getByRole("button", { name: "invoice.pdf, first" });
    const file2 = screen.getByRole("button", { name: "invoice.pdf, second, Reused result" });
    expect(within(file2).getByText("Reused", { exact: true }).title).toContain("not analyzed again");
    await screen.findByTestId("source");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("source").textContent).toContain("/documents/1/source/invoice.pdf");
    fireEvent.click(file2);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId("source")).toBeNull();
    fireEvent.click(file1);
    await screen.findByTestId("source");
    await act(async () => { finishSecond(json({ ...data, result: { id: "late" } })); await second; });
    expect(fetcher.mock.calls[2]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.getByTestId("result").textContent).toBe('{"id":"first"}');
    fireEvent.click(file2);
    await waitFor(() => expect(screen.getByTestId("result").textContent).toBe('{"id":"second"}'));
    expect(screen.getByTestId("source").textContent).toContain("/documents/2/source/invoice.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Collapse file list" }));
    const rail = screen.getByRole("list", { name: "Files in this analysis batch" });
    expect(within(rail).queryByText("invoice.pdf")).toBeNull();
    expect(file2.getAttribute("aria-current")).toBe("true");
    expect(file2.title).toBe("second / invoice.pdf");
    expect(file2.querySelector('[data-icon="filePdf"] svg')).not.toBeNull();
    expect(screen.getByTestId("result").textContent).toBe('{"id":"second"}');
    fireEvent.click(file1);
    expect((await screen.findByTestId("source")).textContent).toContain("/documents/1/source/invoice.pdf");
    expect(file1.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Expand file list" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(rail).getByRole("button", { name: "missing.pdf, Unavailable" }));
    expect(screen.getByRole("alert").textContent).toContain("Could not read the saved result.");
    expect(fetcher).toHaveBeenCalledTimes(6);
});

it("searches the full list by name or folder without changing the open document", async () => {
    const files = [
        { id: "1", name: "invoice.pdf", directory: "incoming", status: "ready" },
        { id: "2", name: "receipt.png", directory: "archive/December", status: "reused" },
        { id: "3", name: "invoice.pdf", directory: "archive/November", status: "ready" },
    ];
    fetcher.mockResolvedValueOnce(json({ files }))
        .mockResolvedValueOnce(json({ source: "./source/invoice.pdf", name: "invoice.pdf", result }));
    render(<App />);
    await screen.findByTestId("source");
    const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search files" });
    const list = screen.getByRole("list", { name: "Files in this analysis batch" });
    const rowNames = () => within(list).queryAllByRole("button").map(row => row.getAttribute("aria-label"));
    const originalOrder = rowNames();
    fireEvent.change(search, { target: { value: "  INVOICE " } });
    expect(screen.getByText("2 of 3 matched")).toBeTruthy();
    expect(rowNames()).toEqual(["invoice.pdf, incoming", "invoice.pdf, archive/November"]);
    fireEvent.change(search, { target: { value: "archive\\DECEMBER" } });
    expect(screen.getByText("1 of 3 matched")).toBeTruthy();
    expect(rowNames()).toEqual(["receipt.png, Reused result"]);
    expect(screen.getByTestId("source").textContent).toContain("/documents/1/source/invoice.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Collapse file list" }));
    expect(screen.queryByRole("searchbox", { name: "Search files" })).toBeNull();
    expect(rowNames()).toEqual(originalOrder);
    fireEvent.click(screen.getByRole("button", { name: "Expand file list" }));
    expect(search.value).toBe("archive\\DECEMBER");
    expect(rowNames()).toEqual(["receipt.png, Reused result"]);
    fireEvent.change(search, { target: { value: "not-in-batch" } });
    expect(screen.getByText("0 of 3 matched")).toBeTruthy();
    expect(screen.getByText("No matching files.")).toBeTruthy();
    expect(rowNames()).toEqual([]);
    fireEvent.change(search, { target: { value: "" } });
    expect(rowNames()).toEqual(originalOrder);
    expect(screen.getByText("3 of 3 viewable")).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
});

it("pages overflowing files in both layouts without changing the selected file, then hides the button at the end", async () => {
    const files = Array.from({ length: 12 }, (_, index) => ({
        id: String(index + 1), name: `sample-${index + 1}.pdf`, directory: ".", status: "ready",
    }));
    fetcher.mockResolvedValueOnce(json({ files }))
        .mockResolvedValueOnce(json({ source: "./source/sample-1.pdf", name: "sample-1.pdf", result }));
    render(<App />);
    await screen.findByTestId("source");
    const list = screen.getByRole("list", { name: "Files in this analysis batch" });
    Object.defineProperties(list, {
        clientHeight: { value: 175 },
        scrollHeight: { value: 420 },
    });
    vi.spyOn(list.children[0]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 32, 32));
    vi.spyOn(list.children[1]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 35, 32, 32));
    expect(screen.queryByRole("button", { name: "Scroll files down" })).toBeNull();
    fireEvent.scroll(list);
    const arrow = screen.getByRole("button", { name: "Scroll files down" });
    fireEvent.click(arrow);
    expect(list.scrollTop).toBe(140);
    fireEvent.click(screen.getByRole("button", { name: "Collapse file list" }));
    expect(screen.getByRole("button", { name: "Scroll files down" })).toBe(arrow);
    arrow.focus();
    expect(within(list).getByRole("button", { name: "sample-1.pdf" }).getAttribute("aria-current")).toBe("true");
    list.scrollTop = 245;
    fireEvent.scroll(list);
    expect(screen.queryByRole("button", { name: "Scroll files down" })).toBeNull();
    expect(document.activeElement).toBe(within(list).getByRole("button", { name: "sample-12.pdf" }));
    list.scrollTop = 140;
    fireEvent.scroll(list);
    expect(screen.getByRole("button", { name: "Scroll files down" })).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
});

it("rejects a result session pointing outside the selected document", async () => {
    fetcher.mockResolvedValueOnce(json({ files: [
        { id: "1", name: "a.pdf", directory: ".", status: "ready" },
        { id: "2", name: "b.pdf", directory: ".", status: "ready" },
    ] })).mockResolvedValueOnce(json({ source: "../2/source/b.pdf", name: "a.pdf", result }));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain("does not belong to this local viewer session");
    expect(fetcher).toHaveBeenCalledTimes(2);
});

it("renders file-type icons beside the batch filenames, with a generic fallback", async () => {
    const icons = [
        ["invoice.PDF", "filePdf"],
        ["receipt.png", "fileImage"],
        ["photo.heic", "fileImage"],
        ["documents.ZIP", "archive"],
        ["guide.docx", "fileDocument"],
        ["unrecognized.bin", "file"],
    ] as const;
    fetcher.mockResolvedValueOnce(json({ files: icons.map(([name], index) => ({
        id: String(index + 1), name, directory: ".", status: "ready",
    })) })).mockResolvedValueOnce(json({ source: "./source/invoice.PDF", name: "invoice.PDF", result }));
    render(<App />);
    const list = await screen.findByRole("list", { name: "Files in this analysis batch" });
    for (const [name, icon] of icons) {
        const entry = within(list).getByRole("button", { name });
        expect(entry.querySelector(`.cu-contents-entry-icon[data-icon="${icon}"] svg[aria-hidden="true"]`)).not.toBeNull();
    }
});

it("keeps an analysis viewable without requesting or disclosing an invalid Schema URL", async () => {
    fetcher.mockResolvedValueOnce(json({ source: session.source, name: session.name, result,
        schemaUrl: "https://private-user:private-pass@other.example/schema/?sig=private-sig" }));
    render(<App />);
    await screen.findByRole("region", { name: "Viewer" });
    expect(screen.queryByRole("complementary", { name: "Batch files" })).toBeNull();
    const warning = screen.getByRole("alert");
    expect(warning.textContent).toContain("Schema is unavailable");
    expect(warning.textContent).not.toContain("private");
    expect(fetcher).toHaveBeenCalledTimes(1);
});

describe("CLI viewer field-order bridge", () => {
    it.each(["https://another.example/archive-source/1/invoice.pdf", "./field-order"])(
        "rejects a ZIP member URL outside the archive source routes (%s)", async url => {
            fetcher.mockResolvedValueOnce(json({
                ...session, source: null, contentSources: { "input1/invoice.pdf": url },
            }));
            render(<App />);
            expect((await screen.findByRole("alert")).textContent).toContain("does not belong to this local viewer session");
            expect(fetcher).toHaveBeenCalledTimes(1);
        },
    );

    it("rejects a session with no source preview and no analysis result", async () => {
        fetcher.mockResolvedValueOnce(json({
            source: null, name: "invoice.pdf", labels: { fieldLabels: {} }, fieldOrderUrl: "./field-order",
        }));
        render(<App />);
        expect((await screen.findByRole("alert")).textContent).toContain("without a source preview requires analysis results");
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("loads a local labels-only session without requiring an Analyze result or analyzer preferences", async () => {
        const labels = { fieldLabels: { Name: { type: "string", valueString: "Local label" } } };
        fetcher.mockResolvedValueOnce(json({ source: session.source, name: session.name, labels }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        expect(JSON.parse(screen.getByTestId("labels").textContent ?? "")).toEqual(labels);
        expect(screen.getByTestId("result").textContent).toBe("none");
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "B first" }).disabled).toBe(true);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("rejects analyzer preferences on a labels-only session before fetching another resource", async () => {
        fetcher.mockResolvedValueOnce(json({
            source: session.source, name: session.name, labels: { fieldLabels: {} }, fieldOrderUrl: "./field-order",
        }));
        render(<App />);
        expect((await screen.findByRole("alert")).textContent).toContain("label-only viewer session");
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("passes the full saved order to the viewer without writing defaults", async () => {
        const saved = {
            $root: ["/B", "/Removed", "/A"], "/Group": ["/Group/OldChild"], "/Missing": ["/Missing/Child"],
        };
        fetcher.mockResolvedValueOnce(json(session)).mockResolvedValueOnce(json(saved));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        expect(JSON.parse(screen.getByTestId("order").textContent ?? "")).toEqual(saved);
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(fetcher.mock.calls.every(([, options]) => !options?.method)).toBe(true);
        expect(screen.queryByRole("banner")).toBeNull();
    });

    it.each([false, true])("writes only explicit order changes and sends an empty mapping for reset (labels=%s)", async withLabels => {
        fetcher.mockResolvedValueOnce(json(withLabels ? comparisonSession : session)).mockResolvedValueOnce(json({}))
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(new Response(null, { status: 204 }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        fireEvent.click(screen.getByRole("button", { name: "B first" }));
        await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
        expect(fetcher.mock.calls[2]?.[1]).toMatchObject({
            method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"$root":["/B","/A"]}',
        });
        await screen.findByText("Field order saved to azd settings.");
        fireEvent.click(screen.getByRole("button", { name: "Reset" }));
        await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
        expect(fetcher.mock.calls[3]?.[1]?.body).toBe("{}");
    });

    it.each([false, true])("keeps the document available but disables reordering when azd preferences cannot be read (labels=%s)", async withLabels => {
        fetcher.mockResolvedValueOnce(json(withLabels ? comparisonSession : session)).mockResolvedValueOnce(new Response(null, { status: 500 }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        expect(screen.getByRole("alert").textContent).toContain("azd settings could not be read (500)");
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "B first" }).disabled).toBe(true);
        expect(screen.getByTestId("order").textContent).toBe("{}");
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it.each([false, true])("reports failed writes and rolls back only to the last confirmed order (labels=%s)", async withLabels => {
        fetcher.mockResolvedValueOnce(json(withLabels ? comparisonSession : session)).mockResolvedValueOnce(json({ $root: ["/A", "/B"] }))
            .mockResolvedValueOnce(new Response(null, { status: 500 }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        fireEvent.click(screen.getByRole("button", { name: "B first" }));
        await screen.findByRole("alert");
        expect(screen.getByRole("alert").textContent).toBe("Field order was not saved to azd settings (500).");
        expect(screen.getByTestId("order").textContent).toBe('{"$root":["/A","/B"]}');
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "Reset" }).disabled).toBe(false);
    });

    it("serializes rapid changes and continues saving after an earlier request fails", async () => {
        let complete: ((response: Response) => void) | undefined;
        const pending = new Promise<Response>(resolve => { complete = resolve; });
        fetcher.mockResolvedValueOnce(json(session)).mockResolvedValueOnce(json({}))
            .mockReturnValueOnce(pending).mockResolvedValueOnce(new Response(null, { status: 204 }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        fireEvent.click(screen.getByRole("button", { name: "B first" }));
        await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
        fireEvent.click(screen.getByRole("button", { name: "A first" }));
        expect(fetcher).toHaveBeenCalledTimes(3);
        expect(screen.getByTestId("order").textContent).toBe('{"$root":["/A","/B"]}');
        await act(async () => { complete?.(new Response(null, { status: 500 })); await pending; });
        await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
        await screen.findByText("Field order saved to azd settings.");
        expect(fetcher.mock.calls[3]?.[1]?.body).toBe('{"$root":["/A","/B"]}');
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("does not fetch or disclose a credential-bearing foreign preferences URL", async () => {
        fetcher.mockResolvedValueOnce(json({ ...session,
            fieldOrderUrl: "https://private-user:private-pass@other.example/order?sig=private-sig#private-fragment" }));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("alert").textContent).toContain("does not belong to this local viewer session");
        expect(screen.getByRole("alert").textContent).not.toContain("private");
        expect(screen.getByRole<HTMLButtonElement>("button", { name: "B first" }).disabled).toBe(true);
    });

    it("preserves browser-owned order for older read-only hosts without the optional capability", async () => {
        const legacy = { source: session.source, name: session.name, result };
        fetcher.mockResolvedValueOnce(json(legacy));
        render(<App />);
        await screen.findByRole("region", { name: "Viewer" });
        expect(screen.getByTestId("order").textContent).toBe("browser");
        expect(fetcher).toHaveBeenCalledTimes(1);
    });
});
