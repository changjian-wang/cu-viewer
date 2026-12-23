// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { LoadedSource } from "./source";
import { useSourceRendering } from "./useSourceRendering";
import type { SourceRenderStatus } from "./useSourceRendering";

const available = { width: 800, height: 650 };
const canvasContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "getContext");
const drawImage = vi.fn();

function source(render: LoadedSource["render"]): LoadedSource {
    return {
        kind: "image", name: "test.png", pages: [{ pageNumber: 1, width: 100, height: 50 }],
        render, dispose: vi.fn().mockResolvedValue(undefined),
    };
}

function Harness({ source, onRenderReady, pageNumber = 1, zoom = 1, rotation = 0, loading = false, error = null }: {
    source: LoadedSource | null; onRenderReady: (status: SourceRenderStatus) => void; pageNumber?: number;
    zoom?: number; rotation?: number; loading?: boolean; error?: string | null;
}) {
    const rendering = useSourceRendering({
        source, page: source?.pages.find(page => page.pageNumber === pageNumber),
        pageNumber, zoom, rotation, available, loading, error, onRenderStatus: onRenderReady,
    });
    return <><div ref={rendering.renderedPage} data-testid="frame" data-ready={rendering.ready}
        data-preview={rendering.hasPreview} data-layers={rendering.layersReady}
        style={{ width: rendering.size?.width, height: rendering.size?.height, visibility: rendering.hasPreview ? "visible" : "hidden" }}>
        <canvas ref={rendering.canvas} data-testid="canvas"
            aria-label={`Rendered source page ${rendering.displayedPageNumber ?? pageNumber}`} />
    </div>
        {rendering.renderError && <span role="alert">{rendering.renderError}</span>}
    </>;
}

beforeEach(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => ({ drawImage }) });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ width: 100, height: 50 }));
});

afterEach(() => {
    cleanup();
    if (canvasContext) Object.defineProperty(HTMLCanvasElement.prototype, "getContext", canvasContext);
    vi.restoreAllMocks();
    drawImage.mockClear();
});

describe("source rendering ownership", () => {
    it("keeps the previous painted raster during zoom while aborting obsolete work and waiting for current layers", async () => {
        const jobs: { signal: AbortSignal; canvas: HTMLCanvasElement; finish: () => void }[] = [];
        const loaded = source((_page, canvas, zoom, _rotation, signal) => {
            canvas.width = 200 * zoom;
            canvas.height = 100 * zoom;
            return new Promise(resolve => {
                jobs.push({ signal, canvas, finish: () => resolve({ width: 100 * zoom, height: 50 * zoom }) });
            });
        });
        const onRenderReady = vi.fn();
        const { rerender } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(jobs).toHaveLength(1));
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("false");
        await act(async () => { jobs[0]!.finish(); await Promise.resolve(); });
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("true"));
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true");
        expect(screen.getByTestId("canvas").getAttribute("width")).toBe("200");
        rerender(<Harness source={loaded} zoom={2} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(jobs).toHaveLength(2));
        expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("false");
        expect(screen.getByTestId("frame").getAttribute("data-layers")).toBe("false");
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true");
        expect(screen.getByTestId("frame").style.visibility).toBe("visible");
        expect(screen.getByTestId("canvas").getAttribute("width")).toBe("200");
        expect(onRenderReady).toHaveBeenLastCalledWith({ pageNumber: 1, status: "loading" });
        rerender(<Harness source={loaded} zoom={3} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(jobs).toHaveLength(3));
        expect(jobs[1]!.signal.aborted).toBe(true);
        await act(async () => { jobs[1]!.finish(); await Promise.resolve(); });
        expect(drawImage).toHaveBeenCalledOnce();
        expect(screen.getByTestId("canvas").getAttribute("width")).toBe("200");
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true");
        expect(jobs[1]!.canvas.width).toBe(0);
        await act(async () => { jobs[2]!.finish(); await Promise.resolve(); });
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("true"));
        expect(screen.getByTestId("frame").getAttribute("data-layers")).toBe("true");
        expect(screen.getByTestId("canvas").getAttribute("width")).toBe("600");
        expect(drawImage).toHaveBeenCalledTimes(2);
        expect(onRenderReady).toHaveBeenLastCalledWith({ pageNumber: 1, status: "ready" });
        expect(jobs.every(job => job.canvas.width === 0 && job.canvas.height === 0)).toBe(true);
    });

    it("never retains a previous document's preview", async () => {
        let first = true;
        const loaded = source((_page, canvas) => {
            canvas.width = 200; canvas.height = 100;
            if (!first) return new Promise(() => {});
            first = false;
            return Promise.resolve({ width: 100, height: 50 });
        });
        const replacement = source(() => new Promise(() => {}));
        const onRenderReady = vi.fn();
        const { rerender } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true"));
        rerender(<Harness source={replacement} onRenderReady={onRenderReady} />);
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("false");
        expect(screen.getByTestId("frame").style.visibility).toBe("hidden");
        expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("false");
        expect(onRenderReady).toHaveBeenLastCalledWith({ pageNumber: 1, status: "loading" });
        expect(drawImage).toHaveBeenCalledOnce();
    });

    it.each(["page", "rotation"] as const)("retains the painted frame and its identity during a pending %s change", async change => {
        const jobs: { finish: () => void }[] = [];
        const loaded = source((page, canvas, _zoom, rotation) => {
            const size = rotation === 90 ? { width: 50, height: 100 } :
                page === 2 ? { width: 180, height: 90 } : { width: 100, height: 50 };
            canvas.width = size.width * 2;
            canvas.height = size.height * 2;
            return new Promise(resolve => { jobs.push({ finish: () => resolve(size) }); });
        });
        loaded.pages.push({ pageNumber: 2, width: 180, height: 90 });
        const onRenderReady = vi.fn();
        const { rerender } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(jobs).toHaveLength(1));
        await act(async () => { jobs[0]!.finish(); await Promise.resolve(); });
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("true"));
        rerender(<Harness source={loaded} pageNumber={change === "page" ? 2 : 1}
            rotation={change === "rotation" ? 90 : 0} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(jobs).toHaveLength(2));
        const frame = screen.getByTestId("frame"), canvas = screen.getByTestId("canvas");
        expect(frame.getAttribute("data-preview")).toBe("true");
        expect(frame.getAttribute("data-ready")).toBe("false");
        expect(frame.getAttribute("data-layers")).toBe("false");
        expect(frame.style.visibility).toBe("visible");
        expect(frame.style.width).toBe("100px");
        expect(frame.style.height).toBe("50px");
        expect(canvas.getAttribute("width")).toBe("200");
        expect(canvas.getAttribute("aria-label")).toBe("Rendered source page 1");
        expect(drawImage).toHaveBeenCalledOnce();
        await act(async () => { jobs[1]!.finish(); await Promise.resolve(); });
        await waitFor(() => expect(frame.getAttribute("data-ready")).toBe("true"));
        expect(frame.getAttribute("data-layers")).toBe("true");
        expect(frame.style.width).toBe(change === "page" ? "180px" : "50px");
        expect(frame.style.height).toBe(change === "page" ? "90px" : "100px");
        expect(canvas.getAttribute("aria-label")).toBe(`Rendered source page ${change === "page" ? 2 : 1}`);
        expect(drawImage).toHaveBeenCalledTimes(2);
    });

    it.each(["loading", "error"] as const)("hides an existing preview during explicit source %s", async state => {
        const loaded = source((_page, canvas) => {
            canvas.width = 200; canvas.height = 100;
            return Promise.resolve({ width: 100, height: 50 });
        });
        const onRenderReady = vi.fn();
        const { rerender } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true"));
        rerender(<Harness source={loaded} loading={state === "loading"} error={state === "error" ? "Source failed" : null}
            onRenderReady={onRenderReady} />);
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("false");
        expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("false");
        expect(screen.getByTestId("frame").style.visibility).toBe("hidden");
    });

    it("surfaces a failed zoom and does not resurrect its retained raster on retry", async () => {
        let calls = 0;
        const loaded = source((_page, canvas) => {
            calls++;
            if (calls === 2) return Promise.reject(new Error("Zoom render failed"));
            if (calls > 2) return new Promise(() => {});
            canvas.width = 200; canvas.height = 100;
            return Promise.resolve({ width: 100, height: 50 });
        });
        const onRenderReady = vi.fn<(status: SourceRenderStatus) => void>();
        const { rerender } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("true"));
        rerender(<Harness source={loaded} zoom={2} onRenderReady={onRenderReady} />);
        expect((await screen.findByRole("alert")).textContent).toBe("Zoom render failed");
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("false");
        expect(onRenderReady).toHaveBeenLastCalledWith({ pageNumber: 1, status: "error" });
        rerender(<Harness source={loaded} zoom={3} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(calls).toBe(3));
        expect(screen.getByTestId("frame").getAttribute("data-preview")).toBe("false");
        expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("false");
        expect(drawImage).toHaveBeenCalledOnce();
        expect(onRenderReady.mock.calls.filter(([renderStatus]) => renderStatus.status === "ready")).toHaveLength(1);
    });

    it("commits the rendered raster and releases its scratch canvas", async () => {
        const onRenderReady = vi.fn();
        let scratch: HTMLCanvasElement | undefined;
        const loaded = source((_page, canvas) => {
            scratch = canvas;
            canvas.width = 200;
            canvas.height = 100;
            return Promise.resolve({ width: 100, height: 50 });
        });
        render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("true"));
        expect(screen.getByTestId("canvas").getAttribute("width")).toBe("200");
        expect(drawImage).toHaveBeenCalledOnce();
        expect(onRenderReady.mock.calls).toEqual([[{ pageNumber: 1, status: "loading" }], [{ pageNumber: 1, status: "ready" }]]);
        expect(scratch?.width).toBe(0);
        expect(scratch?.height).toBe(0);
    });

    it("cancels obsolete work and never commits a stale source completion", async () => {
        const onRenderReady = vi.fn<(status: SourceRenderStatus) => void>();
        let signal: AbortSignal | undefined;
        let complete!: (value: { width: number; height: number }) => void;
        const first = source((_page, _canvas, _zoom, _rotation, renderSignal) => {
            signal = renderSignal;
            return new Promise(resolve => { complete = resolve; });
        });
        const second = source((_page, canvas) => {
            canvas.width = 200;
            canvas.height = 100;
            return Promise.resolve({ width: 100, height: 50 });
        });
        const { rerender } = render(<Harness source={first} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(signal).toBeDefined());
        rerender(<Harness source={second} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("true"));
        expect(signal?.aborted).toBe(true);
        await act(async () => { complete({ width: 300, height: 400 }); await Promise.resolve(); });
        expect(screen.getByTestId("frame").style.width).toBe("100px");
        expect(drawImage).toHaveBeenCalledOnce();
        expect(onRenderReady.mock.calls.filter(([renderStatus]) => renderStatus.status === "ready")).toHaveLength(1);
    });

    it("aborts pending work on unmount without reporting success", async () => {
        let signal: AbortSignal | undefined;
        const loaded = source((_page, _canvas, _zoom, _rotation, renderSignal) => {
            signal = renderSignal;
            return new Promise(() => {});
        });
        const onRenderReady = vi.fn();
        const { unmount } = render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        await waitFor(() => expect(signal).toBeDefined());
        unmount();
        expect(signal?.aborted).toBe(true);
        expect(onRenderReady).toHaveBeenCalledExactlyOnceWith({ pageNumber: 1, status: "loading" });
    });

    it("surfaces render failures and keeps the raster unavailable", async () => {
        const onRenderReady = vi.fn();
        const loaded = source(() => Promise.reject(new Error("Render failed")));
        render(<Harness source={loaded} onRenderReady={onRenderReady} />);
        expect((await screen.findByRole("alert")).textContent).toBe("Render failed");
        expect(screen.getByTestId("frame").getAttribute("data-ready")).toBe("false");
        expect(onRenderReady).toHaveBeenLastCalledWith({ pageNumber: 1, status: "error" });
    });

    it("reports a missing page rather than starting a render", async () => {
        const renderSource = vi.fn();
        render(<Harness source={source(renderSource)} pageNumber={2} onRenderReady={vi.fn()} />);
        expect((await screen.findByRole("alert")).textContent).toBe("The requested page is not present in this source.");
        expect(renderSource).not.toHaveBeenCalled();
    });
});
