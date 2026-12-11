import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPdfSource, readPdfRecommendationBatches } from "./pdfSource";
import type { PdfRecommendationBatch } from "./pdfSource";

const mocked = vi.hoisted(() => ({ getDocument: vi.fn(), workerOptions: { workerSrc: "" } }));
vi.mock("pdfjs-dist", () => ({ getDocument: mocked.getDocument, GlobalWorkerOptions: mocked.workerOptions }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((fulfilled, failed) => { resolve = fulfilled; reject = failed; });
    return { promise, resolve, reject };
}

beforeEach(() => mocked.getDocument.mockReset());

describe("prototype PDF source lifecycle", () => {
    it("keeps child assets inside the PDF directory when a host bundler drops its trailing slash", async () => {
        const NativeUrl = URL;
        vi.stubGlobal("URL", class extends NativeUrl {
            constructor(input: string | URL, base?: string | URL) {
                super(input, base);
                if (this.pathname.endsWith("/pdfjs/")) this.pathname = this.pathname.slice(0, -1);
            }
        });
        const destroy = vi.fn().mockResolvedValue(undefined);
        mocked.getDocument.mockReturnValue({
            promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({ getViewport: () => ({ width: 100, height: 200 }) }) }),
            destroy,
        });
        try {
            const source = await createPdfSource(new ArrayBuffer(8), "host-bundled.pdf", new AbortController().signal);
            expect(mocked.workerOptions.workerSrc).toContain("/pdfjs/build/pdf.worker.mjs");
            const options: unknown = mocked.getDocument.mock.calls[0]?.[0];
            if (!options || typeof options !== "object" || !("standardFontDataUrl" in options)) throw new Error("Missing font assets.");
            expect(options.standardFontDataUrl).toEqual(expect.stringContaining("/pdfjs/standard_fonts/"));
            await source.dispose();
            expect(destroy).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("loads page metadata with local resources and disposes the loading task only once", async () => {
        const destroy = vi.fn().mockResolvedValue(undefined);
        const document = {
            numPages: 2,
            getPage: vi.fn((pageNumber: number) => Promise.resolve({
                getViewport: () => ({ width: pageNumber === 1 ? 816 : 793.7, height: 1056 }),
            })),
        };
        const task = { promise: Promise.resolve(document), destroy, onPassword: undefined };
        mocked.getDocument.mockReturnValue(task);
        const source = await createPdfSource(new ArrayBuffer(8), "two-pages.pdf", new AbortController().signal);
        expect(source.pages).toEqual([
            { pageNumber: 1, width: 816, height: 1056 },
            { pageNumber: 2, width: 793.7, height: 1056 },
        ]);
        const options: unknown = mocked.getDocument.mock.calls[0]?.[0];
        if (typeof options !== "object" || options === null ||
            !("standardFontDataUrl" in options) || !("cMapUrl" in options) || !("stopAtErrors" in options)) {
            throw new Error("Expected local PDF loading options.");
        }
        expect(options.stopAtErrors).toBe(true);
        expect(options.standardFontDataUrl).toEqual(expect.stringContaining("pdfjs/standard_fonts/"));
        expect(options.cMapUrl).toEqual(expect.stringContaining("pdfjs/cmaps/"));
        expect(mocked.workerOptions.workerSrc).toContain("pdfjs/build/pdf.worker.mjs");
        await source.dispose();
        await source.dispose();
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("cancels a pending PDF load and rejects with an AbortError", async () => {
        const pending = deferred<never>();
        const destroy = vi.fn(() => { pending.reject(new Error("loading stopped")); return Promise.resolve(); });
        const controller = new AbortController();
        const task = { promise: pending.promise, destroy, onPassword: undefined };
        mocked.getDocument.mockReturnValue(task);
        const loading = createPdfSource(new ArrayBuffer(8), "pending.pdf", controller.signal);
        await vi.waitFor(() => expect(mocked.getDocument).toHaveBeenCalledTimes(1));
        controller.abort();
        await expect(loading).rejects.toMatchObject({ name: "AbortError" });
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("surfaces a failed load and releases owned resources", async () => {
        const destroy = vi.fn().mockResolvedValue(undefined);
        mocked.getDocument.mockReturnValue({ promise: Promise.reject(new Error("invalid PDF")), destroy });
        await expect(createPdfSource(new ArrayBuffer(8), "invalid.pdf", new AbortController().signal)).rejects.toThrow("invalid PDF");
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("reports a password-required source without waiting indefinitely", async () => {
        const pending = deferred<never>();
        const original = new Error("Password required");
        const destroy = vi.fn(() => { pending.reject(original); return Promise.resolve(); });
        const task: { promise: Promise<never>; destroy: typeof destroy; onPassword?: () => void } = {
            promise: pending.promise, destroy,
        };
        mocked.getDocument.mockReturnValue(task);
        const loading = createPdfSource(new ArrayBuffer(8), "encrypted.pdf", new AbortController().signal);
        await vi.waitFor(() => expect(task.onPassword).toBeTypeOf("function"));
        task.onPassword?.();
        await expect(loading).rejects.toMatchObject({
            message: "Password-protected PDF input is not supported in this prototype.",
            cause: original,
        });
        expect(destroy).toHaveBeenCalledTimes(1);
    });
});

describe("PDF text for analyzer recommendations", () => {
    it("keeps all 41 pages in order, including empty pages, in bounded batches", async () => {
        const getPage = vi.fn((number: number) => Promise.resolve({
            cleanup: vi.fn(),
            getTextContent: () => Promise.resolve({
                items: number === 2 ? [] : [
                    { str: `Page ${number}`, hasEOL: true }, { str: "Total", hasEOL: false }, { str: "$4.00", hasEOL: true },
                ],
            }),
        }));
        const destroy = vi.fn().mockResolvedValue(undefined);
        const inspect = vi.fn<(batch: PdfRecommendationBatch) => Promise<void>>().mockResolvedValue(undefined);
        mocked.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 41, getPage }), destroy });
        const summary = await readPdfRecommendationBatches(
            new URL("http://localhost/source.pdf"), new AbortController().signal, inspect,
        );
        expect(summary).toEqual({ pageCount: 41, scan: false });
        expect(inspect.mock.calls.map(([batch]) => [batch.texts.length, batch.checked])).toEqual([[20, 20], [20, 40], [1, 41]]);
        expect(inspect.mock.calls.flatMap(([batch]) => batch.texts)).toEqual(
            Array.from({ length: 41 }, (_, index) => index === 1 ? "" : `Page ${index + 1}\nTotal $4.00`),
        );
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("flushes at the UTF-8 byte limit and leaves an individually oversized page unclassified", async () => {
        const texts = ["\u00e9".repeat(32768), "Page 2", "\u00e9".repeat(32769), "Page 4"];
        const getPage = vi.fn((number: number) => Promise.resolve({
            cleanup: vi.fn(),
            getTextContent: () => Promise.resolve({ items: [{ str: texts[number - 1], hasEOL: true }] }),
        }));
        const destroy = vi.fn().mockResolvedValue(undefined);
        const inspect = vi.fn<(batch: PdfRecommendationBatch) => Promise<void>>().mockResolvedValue(undefined);
        mocked.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 4, getPage }), destroy });
        await readPdfRecommendationBatches(new URL("http://localhost/source.pdf"), new AbortController().signal, inspect);
        expect(inspect.mock.calls.map(([batch]) => [batch.checked, batch.texts])).toEqual([
            [1, [texts[0]]], [4, ["Page 2", "", "Page 4"]],
        ]);
        expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("stops reading subsequent pages after a batch is cancelled", async () => {
        const getPage = vi.fn().mockResolvedValue({ cleanup: vi.fn(),
            getTextContent: () => Promise.resolve({ items: [{ str: "Example", hasEOL: true }] }) });
        const destroy = vi.fn().mockResolvedValue(undefined);
        mocked.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 41, getPage }), destroy });
        const controller = new AbortController();
        await expect(readPdfRecommendationBatches(new URL("http://localhost/source.pdf"), controller.signal, () => {
            controller.abort();
            return Promise.resolve();
        })).rejects.toMatchObject({ name: "AbortError" });
        expect(getPage).toHaveBeenCalledTimes(20);
        expect(destroy).toHaveBeenCalledTimes(1);
    });
});
