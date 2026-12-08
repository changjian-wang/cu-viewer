// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResultViewer } from "../src/ContentUnderstandingResultViewer";
import { App } from "./App";

vi.mock("../src/ContentUnderstandingResultViewer", () => ({
    ResultViewer: (props: Parameters<typeof ResultViewer>[0]) => <section aria-label="Viewer">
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
        <button disabled={!props.theme?.onChange} onClick={() => props.theme?.onChange?.("light")}>Light theme</button>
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
            .mockResolvedValueOnce(json({})).mockResolvedValueOnce(json("dark"))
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
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps an analysis viewable without requesting or disclosing an invalid Schema URL", async () => {
    fetcher.mockResolvedValueOnce(json({ source: session.source, name: session.name, result,
        schemaUrl: "https://private-user:private-pass@other.example/schema/?sig=private-sig" }));
    render(<App />);
    await screen.findByRole("region", { name: "Viewer" });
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
