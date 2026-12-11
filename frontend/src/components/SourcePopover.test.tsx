// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { SourcePopover } from "./SourcePopover";
import type { CuField } from "../model/types";
import { compareFields } from "../model/fieldComparison";
import type { FieldComparison } from "../model/fieldComparison";

beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
        observe() {}
        disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(330);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(field: CuField, summaryFieldIds?: ReadonlySet<string>, comparison?: FieldComparison,
    review: { fieldReview?: boolean; unlabeledPdfFields?: boolean } = {}) {
    const viewport = createRef<HTMLDivElement>(), paper = createRef<HTMLDivElement>();
    const element = document.createElement("div");
    Object.defineProperties(element, {
        clientWidth: { value: 600 }, clientHeight: { value: 400 },
        getBoundingClientRect: { value: () => new DOMRect(0, 0, 600, 400) },
    });
    viewport.current = element;
    paper.current = element;
    const view = render(<SourcePopover id="source-preview" field={field} labelMode={field.origin === "label"}
        summaryFieldIds={summaryFieldIds} comparison={comparison} {...review}
        points={[{ x: 50, y: 200 }, { x: 150, y: 200 }, { x: 150, y: 220 }, { x: 50, y: 220 }]}
        pan={{ x: 0, y: 0 }} viewport={viewport} paper={paper} />);
    return { ...view, viewport, paper };
}

const field: CuField = { id: "/contents/0/fields/Zero", path: "/contents/0/fields/Zero",
    name: "Zero", type: "integer", hasValue: true, value: 0, confidence: 0, children: [], regions: [] };
const amount: CuField = { ...field, id: "/contents/0/fields/AmountDue/valueObject/Amount",
    name: "Amount", value: 610 };
const currency: CuField = { ...field, id: "/contents/0/fields/AmountDue/valueObject/Currency",
    name: "Currency", type: "string", value: "USD" };
const object: CuField = { ...field, id: "/contents/0/fields/AmountDue", name: "AmountDue",
    type: "object", value: { Amount: 610, Currency: "USD" }, children: [amount, currency] };
const unlabeledPdfReview = { fieldReview: true, unlabeledPdfFields: true };

describe("Studio source preview content", () => {
    it("leaves an unlabeled PDF's scalar text plain and keeps its low-confidence badge", () => {
        setup(field, undefined, undefined, unlabeledPdfReview);
        const popup = screen.getByRole("tooltip", { name: "Field preview" });
        const value = popup.querySelector<HTMLElement>(".cu-flyover-value dd")!;
        const score = popup.querySelector<HTMLElement>(".cu-flyover-confidence")!;
        expect(popup.querySelector<HTMLElement>(".cu-popover-heading")!.style.background).toBe("");
        expect(popup.style.getPropertyValue("--cu-preview-banner-bg")).toBe("");
        expect(value.textContent).toBe("0");
        expect(value.style.background).toBe("");
        expect(value.style.boxShadow).toBe("");
        expect(value.style.border).toBe("");
        expect(popup.classList.contains("cu-source-comparison-popover")).toBe(false);
        expect(popup.querySelector(".cu-flyover-field-review")).toBeNull();
        expect(score.style.background).toBe("rgb(255, 218, 221)");
        expect(score.style.color).toBe("rgb(155, 28, 28)");
        expect(score.textContent).toContain("0.00");
        expect(popup.querySelector(".cu-flyover-comparison")).toBeNull();
        expect(popup.querySelector<HTMLElement>(".cu-flyover-body")!.style.background).toBe("");
    });

    it("keeps the standalone value background when a labeled PDF's content is not compared", () => {
        setup(field, undefined, undefined, { fieldReview: true });
        const value = screen.getByRole("tooltip").querySelector<HTMLElement>(".cu-flyover-value dd")!;
        expect(value.style.background).toBe("var(--cu-default-field-fill, var(--cu-field-default-fill, #ECF3FC))");
    });

    it("colors only the extracted comparison value and keeps the confidence badge beside it", () => {
        const label: CuField = { ...field, id: "/labels/fields/Zero", origin: "label", confidence: 1 };
        setup(field, undefined, compareFields([label], [field], true));
        const popup = screen.getByRole("tooltip", { name: "Field preview" });
        const body = popup.querySelector<HTMLElement>(".cu-flyover-comparison")!;
        expect(body.style.background).toBe("");
        expect(body.children).toHaveLength(2);
        const labelValue = body.querySelector<HTMLElement>('[data-comparison-side="label"] .cu-flyover-comparison-value')!;
        const extractedValue = body.querySelector<HTMLElement>('[data-comparison-side="extracted"] .cu-flyover-comparison-value')!;
        expect(labelValue.textContent).toBe("0");
        expect(labelValue.style.background).toBe("");
        expect(labelValue.style.boxShadow).toBe("");
        expect(labelValue.style.border).toBe("");
        expect(extractedValue.textContent).toBe("0");
        expect(extractedValue.style.background).toBe("var(--cu-field-matched-fill, #DCFBD7)");
        expect(extractedValue.style.boxShadow).toBe("");
        expect(extractedValue.style.border).toBe("");
        expect(popup.querySelector<HTMLElement>(".cu-popover-heading")!.style.background).toBe("");
        expect(popup.style.getPropertyValue("--cu-preview-banner-bg")).toBe("");
        expect(body.querySelector('[data-comparison-side="extracted"] .cu-flyover-confidence')?.textContent).toBe("0.00");
    });

    it("keeps a missing-extraction placeholder plain without borrowing label confidence", () => {
        const label: CuField = { ...field, id: "/labels/fields/Zero", origin: "label", confidence: 0 };
        setup(label, undefined, compareFields([label], [], true));
        const popup = screen.getByRole("tooltip");
        expect(popup.querySelector<HTMLElement>(".cu-popover-heading")!.style.background).toBe("");
        const value = popup.querySelector<HTMLElement>('[data-comparison-side="extracted"] .cu-flyover-comparison-value')!;
        expect(value.textContent).toBe("Not returned");
        expect(value.style.background).toBe("");
        expect(value.style.boxShadow).toBe("");
        expect(value.style.border).toBe("");
        expect(popup.querySelector(".cu-flyover-confidence")).toBeNull();
    });

    it("uses label wording for an absent comparison value without replacing an authored empty label", () => {
        const labelValue = () => screen.getByRole("tooltip")
            .querySelector('[data-comparison-side="label"] .cu-flyover-comparison-value')?.textContent;
        const missing = setup(field, undefined, compareFields([], [field], true));
        expect(labelValue()).toBe("Not labelled");
        missing.unmount();
        const empty: CuField = { ...field, id: "/labels/fields/Zero", origin: "label", type: "string", value: "" };
        setup(field, undefined, compareFields([empty], [field], true));
        expect(labelValue()).toBe('"" (empty string)');
    });

    it("keeps label-reference values and their container plain", () => {
        const label: CuField = { ...field, id: "/labels/fields/Zero", origin: "label" };
        setup(label, undefined, undefined, { fieldReview: true });
        const popup = screen.getByRole("tooltip", { name: "Label preview" });
        const body = popup.querySelector<HTMLElement>(".cu-flyover-body")!;
        const value = popup.querySelector<HTMLElement>(".cu-flyover-value dd")!;
        expect(body.style.background).toBe("");
        expect(body.style.boxShadow).toBe("");
        expect(value.textContent).toBe("0");
        expect(value.style.background).toBe("");
        expect(value.style.boxShadow).toBe("");
        expect(popup.querySelector(".cu-flyover-confidence")).toBeNull();
    });

    it.each([
        ["object summary", object, "610 USD"],
        ["source-review array cell", { ...field, id: "/contents/0/fields/Rows/valueArray/0", needsSourceReview: true }, "0"],
        ["array summary", { ...field, type: "array", value: [0], children: [field] }, "1 items"],
    ] satisfies [string, CuField, string][])("keeps an unlabeled PDF's %s plain in the single-value layout", (_, value, expected) => {
        setup(value, undefined, undefined, unlabeledPdfReview);
        const popup = screen.getByRole("tooltip");
        const text = popup.querySelector<HTMLElement>(".cu-flyover-value dd")!;
        expect(text.textContent).toBe(expected);
        expect(text.style.background).toBe("");
        expect(text.style.boxShadow).toBe("");
        expect(text.style.border).toBe("");
        expect(text.classList.contains("cu-flyover-comparison-value")).toBe(false);
        expect(popup.classList.contains("cu-source-comparison-popover")).toBe(false);
    });

    it("shows an object's returned value summary without inheriting or fabricating group confidence", () => {
        const before = JSON.stringify(object);
        setup(object);
        const popup = screen.getByRole("tooltip", { name: "Field preview" });
        expect(popup.querySelector(".cu-popover-heading")?.textContent).toBe("AmountDue");
        expect(popup.querySelector(".cu-flyover-value dd")?.textContent).toBe("610 USD");
        expect(screen.queryByText("Confidence")).toBeNull();
        expect(popup.querySelector(".cu-flyover-confidence")).toBeNull();
        expect(JSON.stringify(object)).toBe(before);
    });

    it("uses the same scoped object summary as Fields instead of showing unrelated values", () => {
        setup(object, new Set([currency.id]));
        expect(screen.getByRole("tooltip").querySelector(".cu-flyover-value dd")?.textContent).toBe("USD");
    });

    it("shows returned field name/value/confidence including real zero", () => {
        setup(field);
        const popup = screen.getByRole("tooltip", { name: "Field preview" });
        expect(popup.textContent).toContain("ZeroValue0Confidence0.00");
        expect(popup.style.left).toBe("50px");
        expect(popup.style.top).toBe("232px");
    });
    it("does not feed unchanged dimensions back into the parent when the source anchor changes", () => {
        const { rerender, viewport, paper } = setup(field);
        const onMeasure = vi.fn();
        const props = { id: "source-preview", field, viewport, paper, onMeasure,
            points: [{ x: 50, y: 200 }, { x: 150, y: 200 }, { x: 150, y: 220 }, { x: 50, y: 220 }] };
        rerender(<SourcePopover {...props} pan={{ x: 0, y: 0 }} />);
        expect(onMeasure).toHaveBeenLastCalledWith({ width: 330, height: 100 });
        rerender(<SourcePopover {...props} pan={{ x: 10, y: 0 }} />);
        expect(onMeasure).toHaveBeenCalledTimes(1);

        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(110);
        rerender(<SourcePopover {...props} pan={{ x: 20, y: 0 }} />);
        expect(onMeasure).toHaveBeenCalledTimes(2);
        expect(onMeasure).toHaveBeenLastCalledWith({ width: 330, height: 110 });

        const nextMeasurement = vi.fn();
        rerender(<SourcePopover {...props} pan={{ x: 20, y: 0 }} onMeasure={nextMeasurement} />);
        expect(nextMeasurement).toHaveBeenCalledExactlyOnceWith({ width: 330, height: 110 });
    });
    it("marks unavailable confidence without inventing a zero or showing a Gauge", () => {
        const withoutConfidence = { ...field };
        delete withoutConfidence.confidence;
        setup(withoutConfidence);
        expect(screen.getByText("N/A")).toBeTruthy();
        expect(screen.getByRole("tooltip").querySelector("svg")).toBeNull();
    });

    it("leaves non-PDF values and missing standalone placeholders uncolored", () => {
        const nonPdf = setup({ ...field, needsSourceReview: true });
        expect(screen.getByRole("tooltip").querySelector<HTMLElement>(".cu-flyover-value dd")?.style.background).toBe("");
        nonPdf.unmount();
        setup({ ...field, hasValue: false, value: undefined }, undefined, undefined, unlabeledPdfReview);
        const value = screen.getByRole("tooltip").querySelector<HTMLElement>(".cu-flyover-value dd");
        expect(value?.textContent).toBe("Not returned");
        expect(value?.style.background).toBe("");
    });
    for (const table of [false, true]) {
        it.each([0, 0.95, undefined])(`does not apply confidence color to ${table ? "array" : "field"} value text at confidence %s`, confidence => {
            const current = { ...field };
            if (table) current.id = current.path = "/contents/0/fields/LineItems/valueArray/0/valueObject/Name";
            if (confidence === undefined) delete current.confidence;
            else current.confidence = confidence;
            setup(current);
            const popup = screen.getByRole("tooltip", { name: "Field preview" });
            expect(popup.querySelector<HTMLElement>(".cu-flyover-value dd")?.style.color).toBe("");
            expect(popup.querySelector<HTMLElement>(".cu-flyover-confidence")?.style.color).toBe(
                confidence === undefined ? "rgb(55, 65, 81)" : confidence === 0 ? "rgb(155, 28, 28)" :
                    table ? "rgb(30, 64, 175)" : "rgb(30, 58, 42)");
        });
    }
    it("keeps paragraph Content on the shared value-text style and escapes returned markup", () => {
        setup({ ...field, detailView: "paragraphs", value: "<script>bad()</script>" });
        const popup = screen.getByRole("tooltip", { name: "Paragraph preview" });
        expect(popup.textContent).toBe("Content<script>bad()</script>");
        expect(popup.querySelector("script")).toBeNull();
        expect(screen.queryByText("Confidence")).toBeNull();
        expect(screen.queryByText("Value")).toBeNull();
        expect(popup.querySelector<HTMLElement>(".cu-flyover-value dd")?.style.color).toBe("");
    });
});
