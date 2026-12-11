import type { PDFDocumentProxy } from "pdfjs-dist";
import type { LoadedSource, SourcePage } from "./source";
import { abortIfNeeded, validateSourceCrop } from "./source";
import { getRasterSize } from "./geometry";

export const PDF_CSS_UNITS_PER_INCH = 96;

const maxRecommendationBatchPages = 20;
const maxRecommendationTextBytes = 64 * 1024;

export interface PdfRecommendationBatch {
    texts: readonly string[];
    checked: number;
    total: number;
}

async function usePdfDocument<T>(
    source: ArrayBuffer | URL, signal: AbortSignal,
    read: (document: PDFDocumentProxy, access: { readonly disposed: boolean; dispose: () => Promise<void> }) => Promise<T>,
): Promise<T> {
    const pdfjs = await import("pdfjs-dist");
    abortIfNeeded(signal);
    // Host bundlers may rewrite directory assets without the trailing slash.
    const assetDirectory = "./pdfjs/";
    const resources = new URL(assetDirectory, import.meta.url);
    if (!resources.pathname.endsWith("/")) resources.pathname += "/";
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("build/pdf.worker.mjs", resources).href;
    const task = pdfjs.getDocument({
        ...(source instanceof URL
            ? { url: source.href, disableStream: true, disableAutoFetch: true }
            : { data: new Uint8Array(source) }),
        stopAtErrors: true,
        useSystemFonts: false,
        standardFontDataUrl: new URL("standard_fonts/", resources).href,
        cMapUrl: new URL("cmaps/", resources).href,
        cMapPacked: true,
        wasmUrl: new URL("wasm/", resources).href,
        iccUrl: new URL("iccs/", resources).href,
    });
    let disposed = false;
    let disposal: Promise<void> | undefined;
    let passwordRequired = false;
    const dispose = async (): Promise<void> => {
        disposed = true;
        disposal ??= task.destroy();
        await disposal;
    };
    const cancelLoading = (): void => {
        void dispose().catch((error: unknown) => console.error("PDF loading cancellation failed.", error));
    };
    signal.addEventListener("abort", cancelLoading, { once: true });
    task.onPassword = (): void => {
        passwordRequired = true;
        cancelLoading();
    };
    try {
        const document = await task.promise;
        abortIfNeeded(signal);
        return await read(document, { get disposed() { return disposed; }, dispose });
    } catch (error) {
        await dispose();
        if (signal.aborted) abortIfNeeded(signal);
        if (passwordRequired) throw new Error("Password-protected PDF input is not supported in this prototype.", { cause: error });
        throw error;
    } finally {
        signal.removeEventListener("abort", cancelLoading);
    }
}

export function readPdfRecommendationBatches(
    url: URL, signal: AbortSignal, inspect: (batch: PdfRecommendationBatch) => Promise<void>,
): Promise<{ pageCount: number; scan: boolean } | null> {
    return usePdfDocument(url, signal, async (document, { dispose }) => {
        try {
            const pageCount = document.numPages;
            const encoder = new TextEncoder();
            let texts: string[] = [];
            let batchBytes = 0;
            const flush = async (checked: number) => {
                if (!texts.length) return;
                await inspect({ texts, checked, total: pageCount });
                abortIfNeeded(signal);
                texts = [];
                batchBytes = 0;
            };
            for (let number = 1; number <= pageCount; number++) {
                abortIfNeeded(signal);
                const page = await document.getPage(number);
                abortIfNeeded(signal);
                let text: string;
                try {
                    const content = await page.getTextContent();
                    abortIfNeeded(signal);
                    text = content.items.flatMap(item => "str" in item ? [item.str, item.hasEOL ? "\n" : " "] : [])
                        .join("").trim();
                } finally {
                    page.cleanup();
                }
                if (pageCount === 1 && !text) return { pageCount, scan: true };
                let size = encoder.encode(text).byteLength;
                if (size > maxRecommendationTextBytes) {
                    if (pageCount === 1) return null;
                    text = "";
                    size = 0;
                }
                if (batchBytes + size > maxRecommendationTextBytes) await flush(number - 1);
                texts.push(text);
                batchBytes += size;
                if (texts.length === maxRecommendationBatchPages) await flush(number);
            }
            await flush(pageCount);
            return { pageCount, scan: false };
        } finally {
            await dispose();
        }
    });
}

export function createPdfSource(bytes: ArrayBuffer, name: string, signal: AbortSignal): Promise<LoadedSource> {
    return usePdfDocument(bytes, signal, async (document, access) => {
        const pages: SourcePage[] = [];
        for (let number = 1; number <= document.numPages; number++) {
            abortIfNeeded(signal);
            const page = await document.getPage(number);
            const size = page.getViewport({ scale: PDF_CSS_UNITS_PER_INCH / 72 });
            pages.push({ pageNumber: number, width: size.width, height: size.height });
        }
        return {
            kind: "pdf", name, pages,
            async render(pageNumber, canvas, zoom, rotation, renderSignal, crop) {
                abortIfNeeded(renderSignal);
                if (access.disposed) throw new Error("The PDF source has been disposed.");
                const sourcePage = pages.find(page => page.pageNumber === pageNumber);
                if (!sourcePage) throw new Error("The requested PDF page does not exist.");
                if (crop) validateSourceCrop(crop, sourcePage, rotation);
                const page = await document.getPage(pageNumber);
                abortIfNeeded(renderSignal);
                const viewport = page.getViewport({ scale: PDF_CSS_UNITS_PER_INCH / 72 * zoom, rotation: (page.rotate + rotation) % 360 });
                const size = crop ? { width: crop.width * zoom, height: crop.height * zoom } :
                    { width: viewport.width, height: viewport.height };
                const raster = getRasterSize(size, window.devicePixelRatio);
                canvas.width = raster.width;
                canvas.height = raster.height;
                const dpr = window.devicePixelRatio;
                const render = page.render({
                    canvas, viewport,
                    ...(crop ? { transform: [dpr, 0, 0, dpr, -crop.x * zoom * dpr, -crop.y * zoom * dpr] } :
                        dpr === 1 ? {} : { transform: [dpr, 0, 0, dpr, 0, 0] }),
                });
                const cancel = (): void => render.cancel();
                renderSignal.addEventListener("abort", cancel, { once: true });
                try {
                    await render.promise;
                    abortIfNeeded(renderSignal);
                    return size;
                } finally {
                    renderSignal.removeEventListener("abort", cancel);
                }
            },
            dispose: access.dispose,
        };
    });
}
