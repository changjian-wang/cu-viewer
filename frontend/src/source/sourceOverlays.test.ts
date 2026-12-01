import { describe, expect, it } from "vitest";
import { parseCuResult } from "../model/parseCuResult";
import { parseLabels } from "../model/parseLabels";
import { compareFields } from "../model/fieldComparison";
import { defaultReviewSettings } from "../interaction/reviewFields";
import { isValueSourceField, monetarySourcePairs, outsetSourceFrame, popoverPosition, sourceObjectPreviewFrame, sourceOutlines, sourcePopoverPoints, sourceSelectionFrames } from "./sourceOverlays";

function fixture() {
    const original = {
        apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "pixel",
            pages: [{ pageNumber: 1, width: 100, height: 100 }, { pageNumber: 2, width: 100, height: 100 }],
            markdown: "Saved markdown",
            fields: {
                Name: { type: "string", valueString: "First", source: "D(1,1,2,10,5)" },
                Group: { type: "object", valueObject: {
                    Value: { type: "string", valueString: "Nested", source: "D(1,20,20,10,5);D(2,30,30,10,5)" },
                } },
                Missing: { type: "string", source: "D(1,40,40,10,5)" },
            },
            paragraphs: [{ content: "First paragraph", source: "D(1,1,2,60,10)" }, { content: "Second page", source: "D(2,1,2,60,10)" }],
            tables: [{ rowCount: 1, columnCount: 1, source: "D(1,10,50,60,30)", cells: [
                { rowIndex: 0, columnIndex: 0, content: "Cell", source: "D(1,10,50,10,10)" },
            ] }, { rowCount: 1, columnCount: 1, cells: [] }],
        }],
    };
    const content = parseCuResult(original).contents[0];
    if (!content) throw new Error("Expected overlay content.");
    return { content, original };
}

describe("Studio view-specific source outlines", () => {
    it("keeps base review colors and own confidence outlines without changing image or paragraph styles", () => {
        const content = parseCuResult({ apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "pixel", pages: [{ pageNumber: 1, width: 100, height: 100 }],
            fields: {
                Zero: { type: "number", valueNumber: 0, confidence: 0, source: "D(1,1,1,10,5)" },
                Unknown: { type: "string", valueString: "No score", source: "D(1,20,1,10,5)" },
                Missing: { type: "string", confidence: 0, source: "D(1,40,1,10,5)" },
                Rows: { type: "array", valueArray: [{ type: "string", valueString: "Cell", confidence: 0.9,
                    source: "D(1,1,30,10,5)" }] },
            },
            paragraphs: [{ content: "Paragraph", source: "D(1,1,50,10,5)" }],
        }] }).contents[0]!;
        const review = sourceOutlines(content, "fields", 1, false, defaultReviewSettings, undefined, undefined, true);
        expect(review.map(outline => ({ color: outline.color, low: outline.low }))).toEqual([
            { color: "#ECF3FC", low: true }, { color: "#ECF3FC", low: false },
            { color: "transparent", low: false }, { color: "#DEE9FA", low: false },
        ]);
        expect(sourceOutlines(content, "fields", 1, false)[0]).toMatchObject({ color: "#FCE8E6", low: false });
        expect(sourceOutlines(content, "paragraphs", 1, false, defaultReviewSettings, undefined, undefined, true)[0])
            .toMatchObject({ color: "#F1F3F5", low: false });
        const withoutOutlines = sourceOutlines(content, "fields", 1, false,
            { ...defaultReviewSettings, highlightLow: false }, undefined, undefined, true);
        expect(withoutOutlines.map(outline => outline.color)).toEqual(review.map(outline => outline.color));
        expect(withoutOutlines.every(outline => !outline.low)).toBe(true);
    });

    it("uses a missing label's own PDF geometry and darker color without inventing extracted regions or label confidence", () => {
        const { content, original } = fixture();
        const labels = parseLabels({ fieldLabels: {
            Missing: { type: "string", valueString: "Expected", confidence: 0, source: "D(1,1,1,1,0.2)" },
            Ungrounded: { type: "string", valueString: "No invented box" },
        } }, { kind: "pdf", pages: [{ pageNumber: 1, width: 816, height: 1056 }] }).content;
        const comparison = compareFields(labels.fields, content.fields, true);
        const before = JSON.stringify(original);
        const outlines = sourceOutlines(content, "fields", 1, false, defaultReviewSettings, comparison, labels);
        const missing = outlines.find(item => item.field.id === "/labels/fields/Missing");
        expect(missing).toBeDefined();
        expect(missing!.field).toBe(labels.fields[0]);
        expect(missing!.page).toBe(labels.pages[0]);
        expect(missing!.page!.width).toBe(8.5);
        expect(missing!.low).toBe(false);
        expect(missing!.color).not.toBe(outlines.find(item => item.field.name === "Name")!.color);
        expect(outlines.some(item => item.field.id === "/contents/0/fields/Missing")).toBe(false);
        expect(outlines.some(item => item.field.name === "Ungrounded")).toBe(false);
        expect(JSON.stringify(original)).toBe(before);
    });

    it("associates monetary siblings only when their actual source regions identify the same amount", () => {
        const money = (amount: string, currency: string) => ({ type: "object", valueObject: {
            Amount: { type: "number", valueNumber: 0, source: amount },
            CurrencyCode: { type: "string", valueString: "USD", source: currency },
        } });
        const original = { apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "pixel", pages: [{ pageNumber: 1, width: 100, height: 100 }],
            fields: {
                Money: money("D(1,12,10,8,2)", "D(1,10,10,10,2)"),
                Distant: money("D(1,30,10,8,2)", "D(1,50,10,10,2)"),
                Oversized: money("D(1,40,20,1,2)", "D(1,20,20,40,2)"),
                Ambiguous: money("D(1,62,30,8,2)", "D(1,60,30,10,2);D(1,59,30,11,2)"),
                Repeated: money("D(1,12,50,8,2);D(1,42,50,8,2)", "D(1,10,50,10,2);D(1,40,50,10,2)"),
                SharedCurrency: money("D(1,12,70,8,2);D(1,12.2,70,8,2)", "D(1,10,70,10,2)"),
                MixedAmbiguity: money("D(1,12,80,8,2);D(1,20,80,8,2)", "D(1,10,80,18,2);D(1,10,80,10,2)"),
                Unrelated: { type: "object", valueObject: {
                    Amount: { type: "number", valueNumber: 1, source: "D(1,12,10,8,2)" },
                } },
            },
        }] };
        const content = parseCuResult(original).contents[0]!;
        const comparison = compareFields([], content.fields, true);
        const outlines = sourceOutlines(content, "fields", 1, false, defaultReviewSettings, comparison);
        const before = JSON.stringify(original);
        for (const rotation of [0, 90, 180, 270]) {
            const projected = outlines.map(outline => ({ ...outline, polygon: outline.region.polygon.map(point =>
                rotation === 90 ? { x: -point.y, y: point.x } : rotation === 180 ? { x: -point.x, y: -point.y } :
                    rotation === 270 ? { x: point.y, y: -point.x } : point) }));
            expect(monetarySourcePairs(projected, comparison)
                .map(pair => [pair.amount.field.id, pair.currency.field.id, pair.amount.regionIndex, pair.currency.regionIndex]))
                .toEqual([
                    ["/contents/0/fields/Money/valueObject/Amount", "/contents/0/fields/Money/valueObject/CurrencyCode", 0, 0],
                    ["/contents/0/fields/Repeated/valueObject/Amount", "/contents/0/fields/Repeated/valueObject/CurrencyCode", 0, 0],
                    ["/contents/0/fields/Repeated/valueObject/Amount", "/contents/0/fields/Repeated/valueObject/CurrencyCode", 1, 1],
                ]);
            expect(monetarySourcePairs(projected, undefined)).toEqual([]);
        }
        expect(JSON.stringify(original)).toBe(before);
    });

    it("shares value-source interaction rules only between leaf Fields and Paragraphs", () => {
        const { content, original } = fixture(), before = JSON.stringify(original);
        const field = content.fields[0]!, paragraph = content.paragraphs![0]!.field;
        expect(isValueSourceField("fields", field)).toBe(true);
        expect(isValueSourceField("paragraphs", paragraph)).toBe(true);
        expect(isValueSourceField("fields", paragraph)).toBe(false);
        expect(isValueSourceField("paragraphs", field)).toBe(false);
        expect(isValueSourceField("fields", content.fields[1]!)).toBe(false);
        expect(isValueSourceField("fields", null)).toBe(false);
        for (const view of ["figures", "signatures", "markdown", "result", undefined] as const) {
            expect(isValueSourceField(view, field)).toBe(false);
            expect(isValueSourceField(view, paragraph)).toBe(false);
        }
        expect(JSON.stringify(original)).toBe(before);
    });

    it("renders actual field regions including collapsed descendants without identity colors", () => {
        const { content, original } = fixture();
        const before = JSON.stringify(original);
        const outlines = sourceOutlines(content, "fields", 1, true);
        expect(outlines.map(item => item.field.name)).toEqual(["Name", "Value"]);
        expect(outlines.map(item => item.color)).toEqual(["#F1F3F5", "#F1F3F5"]);
        expect(sourceOutlines(content, "fields", 2, true).map(item => item.field.name)).toEqual(["Value"]);
        expect(JSON.stringify(original)).toBe(before);
    });

    it("keeps ordinary confidence fills separate from label matching colors and outlines", () => {
        const content = parseCuResult({ apiVersion: "2025-11-01", contents: [{
            kind: "document", unit: "pixel", pages: [{ pageNumber: 1, width: 100, height: 100 }],
            fields: { Value: { type: "string", valueString: "Same", confidence: 0.2, source: "D(1,1,1,10,5)" } },
        }] }).contents[0]!;
        const labels = parseLabels({ fieldLabels: { Value: { type: "string", valueString: "Same" } } },
            { kind: "pdf", pages: [{ pageNumber: 1, width: 816, height: 1056 }] }).content;
        const comparison = compareFields(labels.fields, content.fields, true);
        expect(sourceOutlines(content, "fields", 1, false)[0]).toMatchObject({ color: "#FCE8E6", low: false });
        expect(sourceOutlines(content, "fields", 1, false, defaultReviewSettings, comparison, labels)[0])
            .toMatchObject({ color: "#DCFBD7", low: true });
    });

    it("keeps missing-field filtering in sync with the result pane", () => {
        const { content } = fixture();
        expect(sourceOutlines(content, "fields", 1, false).map(item => item.field.name)).toEqual(["Name", "Value", "Missing"]);
        const group = content.fields[1];
        if (!group) throw new Error("Expected a structured field.");
        group.hasValue = false;
        expect(sourceOutlines(content, "fields", 1, true).map(item => item.field.name)).toEqual(["Name"]);
    });

    it("uses field/table switches for all related fills without changing geometry, keys or semantic colors", () => {
        const original = { apiVersion: "2025-11-01", contents: [{ kind: "document", unit: "pixel",
            pages: [{ pageNumber: 1, width: 100, height: 100 }], fields: {
                Normal: { type: "string", valueString: "normal", confidence: 0.9, source: "D(1,1,1,10,5)" },
                Zero: { type: "number", valueNumber: 0, confidence: 0, source: "D(1,20,1,10,5)" },
                Unknown: { type: "string", valueString: "unknown", source: "D(1,40,1,10,5)" },
                Rows: { type: "array", valueArray: [{ type: "object", valueObject: {
                    Normal: { type: "string", valueString: "normal table", confidence: 0.9, source: "D(1,1,30,10,5)" },
                    Low: { type: "string", valueString: "low table", confidence: 0.1, source: "D(1,20,30,10,5)" },
                } }] },
            } }] };
        const content = parseCuResult(original).contents[0];
        const before = JSON.stringify(original), baseline = sourceOutlines(content, "fields", 1, false);
        expect(baseline).toHaveLength(5);
        expect(baseline.map(item => item.color)).toEqual(["#E8F5E9", "#FCE8E6", "#F1F3F5", "#E8F1FF", "#F6C5CC"]);
        for (const [key, enabled] of [
            ["showFields", [false, false, false, true, true]],
            ["showTables", [true, true, true, false, false]],
        ] as const) {
            const settings = { ...defaultReviewSettings, [key]: false };
            const outlines = sourceOutlines(content, "fields", 1, false, settings);
            expect(outlines.map(item => item.enabled)).toEqual(enabled);
            expect(outlines.map(item => ({ ...item, enabled: true }))).toEqual(baseline);
        }
        const normal = sourceOutlines(content, "fields", 1, false, { ...defaultReviewSettings, highlightLow: false });
        expect(normal.map(item => item.enabled)).toEqual([true, true, true, true, true]);
        expect(normal.map(item => item.color)).toEqual(["#E8F5E9", "#E8F5E9", "#F1F3F5", "#E8F1FF", "#E8F1FF"]);
        expect(baseline.map(item => item.low)).toEqual([false, false, false, false, false]);
        expect(normal.every(item => !item.low)).toBe(true);
        expect(JSON.stringify(original)).toBe(before);
    });

    it("uses paragraph sources without adding raw native cells or tables to Fields", () => {
        const { content } = fixture();
        const paragraphs = sourceOutlines(content, "paragraphs", 1, true);
        expect(paragraphs.map(item => item.field.id)).toEqual(["/contents/0/paragraphs/0"]);
        expect(paragraphs[0]?.color).toBe("#F1F3F5");
        expect(sourceOutlines(content, "fields", 1, true).some(outline => outline.field.detailView === "tables")).toBe(false);
    });

    it.each(["markdown", "result", "info"] as const)("does not retain another tab's outlines in %s", view => {
        expect(sourceOutlines(fixture().content, view, 1, true)).toEqual([]);
    });

    it("does not invent sources for ungrounded or malformed tables", () => {
        const input = { apiVersion: "2025-11-01", contents: [{ kind: "document", unit: "pixel",
            pages: [{ pageNumber: 1, width: 100, height: 100 }],
            tables: [{ rowCount: 1, columnCount: 1, source: "bad", cells: [] }] }] };
        const model = parseCuResult(input);
        expect(sourceOutlines(model.contents[0], "fields", 1, true)).toEqual([]);
        expect(model.issues).toContainEqual(expect.objectContaining({ code: "invalid-source", path: "/contents/0/tables/0/source" }));
        expect(model.original).toBe(input);
    });
});

describe("multi-fragment source preview anchors", () => {
    const region = (regionIndex: number, x: number, y: number, width = 100, height = 10) => ({
        regionIndex, polygon: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }],
    });

    it("unites every current-page object source into one unpadded display frame without changing real sources", () => {
        const regions = [region(4, 400, 500), region(1, 20, 20, 40)];
        const before = JSON.stringify(regions);
        expect(sourceObjectPreviewFrame(regions)).toEqual({
            regionIndices: [1, 4],
            polygon: [{ x: 20, y: 20 }, { x: 500, y: 20 }, { x: 500, y: 510 }, { x: 20, y: 510 }],
        });
        expect(JSON.stringify(regions)).toBe(before);
    });

    it("does not fabricate an object frame without sources and reports invalid coordinates", () => {
        expect(sourceObjectPreviewFrame([])).toBeUndefined();
        expect(() => sourceObjectPreviewFrame([region(0, NaN, 20)])).toThrow("finite");
    });

    it("anchors below the complete connected block regardless of source order or focused line", () => {
        const regions = [region(2, 20, 44), region(0, 20, 20), region(1, 25, 32)];
        const before = JSON.stringify(regions);
        for (const focused of [0, 1, 2]) expect(sourcePopoverPoints(regions, focused)).toEqual(regions.flatMap(item => item.polygon));
        expect(JSON.stringify(regions)).toBe(before);
    });

    it("keeps distant same-page occurrences local to the explicitly focused location", () => {
        const regions = [region(0, 20, 20), region(1, 20, 32), region(2, 400, 500)];
        expect(sourcePopoverPoints(regions, 0)).toEqual(regions.slice(0, 2).flatMap(item => item.polygon));
        expect(sourcePopoverPoints(regions, 2)).toEqual(regions[2]?.polygon);
    });

    it("joins nearby word fragments without joining a distant source on the same line", () => {
        const regions = [region(0, 20, 20), region(1, 125, 20), region(2, 400, 20)];
        expect(sourcePopoverPoints(regions, 1)).toEqual(regions.slice(0, 2).flatMap(item => item.polygon));
    });

    for (const scale of [0.25, 2]) {
        it.each([0, 90, 180, 270])(`keeps the same continuous block at zoom ${scale} and rotation %i`, rotation => {
            const regions = [region(0, 20, 20), region(1, 20, 32), region(2, 400, 500)].map(item => ({
                ...item, polygon: item.polygon.map(point => {
                    const x = point.x * scale, y = point.y * scale;
                    return rotation === 90 ? { x: -y, y: x } : rotation === 180 ? { x: -x, y: -y } :
                        rotation === 270 ? { x: y, y: -x } : { x, y };
                }),
            }));
            expect(sourcePopoverPoints(regions, 1)).toEqual(regions.slice(0, 2).flatMap(item => item.polygon));
        });
    }

    it("does not substitute another location when the focused source is on another page", () => {
        expect(sourcePopoverPoints([region(0, 20, 20)], 1)).toBeUndefined();
        expect(sourcePopoverPoints([], 0)).toBeUndefined();
    });

    it("rejects invalid source geometry instead of returning a fabricated anchor", () => {
        expect(() => sourcePopoverPoints([region(0, NaN, 20)], 0)).toThrow("finite");
        expect(() => sourcePopoverPoints([region(0, 20, 20, 0)], 0)).toThrow("positive");
    });

    describe("display-only selection frames", () => {
        for (const scale of [0.25, 0.63, 1.25]) {
            it.each([0, 90, 180, 270])(`merges label word and punctuation fragments at zoom ${scale} and rotation %i`, rotation => {
                const regions = [region(0, 20, 20, 12), region(1, 32, 20, 1), region(2, 34.2, 20, 15)].map(item => ({
                    ...item, polygon: item.polygon.map(point => {
                        const x = point.x * scale, y = point.y * scale;
                        return rotation === 90 ? { x: -y, y: x } : rotation === 180 ? { x: -x, y: -y } :
                            rotation === 270 ? { x: y, y: -x } : { x, y };
                    }),
                }));
                const before = JSON.stringify(regions);
                const frames = sourceSelectionFrames(regions, [], true);
                expect(frames).toHaveLength(1);
                expect(frames[0]?.regionIndices).toEqual([0, 1, 2]);
                expect(JSON.stringify(regions)).toBe(before);
            });
        }

        it("merges continuous label lines after uniting their word fragments", () => {
            const regions = [
                region(0, 20, 20, 12), region(1, 33, 20, 1), region(2, 35, 20, 15),
                region(3, 20, 32, 15), region(4, 36, 32, 12),
            ];
            expect(sourceSelectionFrames(regions, [], true)).toEqual([{
                regionIndices: [0, 1, 2, 3, 4],
                polygon: [{ x: 20, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 42 }, { x: 20, y: 42 }],
            }]);
        });

        it("does not merge label fragments across another field or a column-sized gap", () => {
            const words = [region(0, 20, 20, 12), region(1, 33, 20, 1), region(2, 35, 20, 15)];
            expect(sourceSelectionFrames(words, [region(0, 32.2, 21, 0.6, 8).polygon], true))
                .toEqual(words.map(item => ({ regionIndices: [item.regionIndex], polygon: item.polygon })));
            expect(sourceSelectionFrames([region(0, 20, 20), region(1, 125, 20)], [], true)
                .map(frame => frame.regionIndices)).toEqual([[0], [1]]);
        });

        it("outsets decorative frames by one pixel without changing source points or winding", () => {
            const polygon = region(0, 20, 20, 12).polygon;
            const before = JSON.stringify(polygon);
            const expected = [{ x: 19, y: 19 }, { x: 33, y: 19 }, { x: 33, y: 31 }, { x: 19, y: 31 }];
            expect(outsetSourceFrame(polygon)).toEqual(expected);
            expect(outsetSourceFrame([...polygon].reverse())).toEqual([...expected].reverse());
            expect(JSON.stringify(polygon)).toBe(before);
            expect(() => outsetSourceFrame(polygon, -1)).toThrow("nonnegative");
            expect(() => outsetSourceFrame(region(0, NaN, 20).polygon)).toThrow("finite");
        });

        it("preserves skewed frame edges and bounds acute-corner expansion", () => {
            const polygon = [{ x: 20, y: 20 }, { x: 40, y: 22 }, { x: 39, y: 32 }, { x: 19, y: 30 }];
            const expanded = outsetSourceFrame(polygon);
            for (const [index, point] of polygon.entries()) {
                const next = polygon[(index + 1) % polygon.length]!, outer = expanded[index]!;
                const outerNext = expanded[(index + 1) % polygon.length]!;
                const dx = next.x - point.x, dy = next.y - point.y;
                expect(Math.abs(dx * (outer.y - point.y) - dy * (outer.x - point.x)) / Math.hypot(dx, dy)).toBeCloseTo(1, 8);
                expect(dx * (outerNext.y - outer.y) - dy * (outerNext.x - outer.x)).toBeCloseTo(0, 8);
            }
            const sharp = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
            for (const [index, point] of outsetSourceFrame(sharp).entries()) {
                expect(Math.hypot(point.x - sharp[index]!.x, point.y - sharp[index]!.y)).toBeLessThanOrEqual(2.000001);
            }
        });

        it("uses one exact unpadded envelope without changing real source polygons or indices", () => {
            const regions = [region(0, 20, 20, 40), region(1, 20, 32)];
            const before = JSON.stringify(regions);
            expect(sourceSelectionFrames(regions, [])).toEqual([{
                regionIndices: [0, 1],
                polygon: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 42 }, { x: 20, y: 42 }],
            }]);
            expect(JSON.stringify(regions)).toBe(before);
        });

        it("keeps distant local blocks separate instead of creating one large box", () => {
            const regions = [region(0, 20, 20), region(1, 20, 32), region(2, 400, 500), region(3, 400, 512)];
            expect(sourceSelectionFrames(regions, []).map(frame => frame.regionIndices)).toEqual([[0, 1], [2, 3]]);
        });

        it("does not enclose another field in the new blank corner of a multiline envelope", () => {
            const regions = [region(0, 20, 20, 40), region(1, 20, 32)];
            const blocker = region(0, 80, 22, 20, 8).polygon;
            expect(sourceSelectionFrames(regions, [blocker])).toEqual(regions.map(item => ({
                regionIndices: [item.regionIndex], polygon: item.polygon,
            })));
        });

        it("does not add padding toward a nearby recipient above the selected value", () => {
            const regions = [region(0, 20, 20), region(1, 20, 32)];
            const frames = sourceSelectionFrames(regions, [region(0, 20, 8, 100, 10).polygon]);
            expect(frames).toHaveLength(1);
            expect(frames[0]?.polygon[0]).toEqual({ x: 20, y: 20 });
        });

        it("does not merge nearby fragments from different columns or side-by-side sources", () => {
            for (const regions of [
                [region(0, 20, 20), region(1, 125, 32)],
                [region(0, 20, 20), region(1, 125, 20)],
            ]) expect(sourceSelectionFrames(regions, []).map(frame => frame.regionIndices)).toEqual([[0], [1]]);
        });

        for (const scale of [0.25, 2]) {
            it.each([0, 90, 180, 270])(`merges the same lines at zoom ${scale} and rotation %i`, rotation => {
                const regions = [region(0, 20, 20, 40), region(1, 20, 32)].map(item => ({
                    ...item, polygon: item.polygon.map(point => {
                        const x = point.x * scale, y = point.y * scale;
                        return rotation === 90 ? { x: -y, y: x } : rotation === 180 ? { x: -x, y: -y } :
                            rotation === 270 ? { x: y, y: -x } : { x, y };
                    }),
                }));
                const frames = sourceSelectionFrames(regions, []);
                expect(frames).toHaveLength(1);
                expect(frames[0]?.regionIndices).toEqual([0, 1]);
                const points = regions.flatMap(item => item.polygon);
                expect(frames[0]?.polygon).toEqual([
                    { x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) },
                    { x: Math.max(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) },
                    { x: Math.max(...points.map(point => point.x)), y: Math.max(...points.map(point => point.y)) },
                    { x: Math.min(...points.map(point => point.x)), y: Math.max(...points.map(point => point.y)) },
                ]);
            });
        }

        it("keeps a single source exact and rejects invalid geometry", () => {
            const single = region(4, 20, 20);
            expect(sourceSelectionFrames([single], [])).toEqual([{ regionIndices: [4], polygon: single.polygon }]);
            expect(sourceSelectionFrames([], [])).toEqual([]);
            expect(() => sourceSelectionFrames([region(0, NaN, 20)], [])).toThrow("finite");
        });
    });
});

describe("source-anchored preview placement", () => {
    const viewport = { width: 600, height: 400 }, popup = { width: 330, height: 100 };
    it("prefers below when both sides fit, aligned to the source left edge", () => {
        expect(popoverPosition({ x: 50, y: 200, width: 100, height: 20 }, viewport, popup))
            .toEqual({ x: 50, y: 232, side: "below" });
    });

    it("places the card below at the top edge and clamps it horizontally", () => {
        expect(popoverPosition({ x: 500, y: 0, width: 50, height: 20 }, viewport, popup))
            .toEqual({ x: 262, y: 32, side: "below" });
    });
    it("places the complete card above when it cannot fit below", () => {
        expect(popoverPosition({ x: 50, y: 330, width: 100, height: 20 }, viewport, popup))
            .toEqual({ x: 50, y: 218, side: "above" });
    });
    it("does not overlap the source when neither side has room for the card", () => {
        expect(popoverPosition({ x: 50, y: 80, width: 100, height: 250 }, viewport, popup)).toBeNull();
    });
    it("absorbs browser subpixel rounding without clipping or overlapping the source", () => {
        expect(popoverPosition({ x: 50, y: 260.000004, width: 100, height: 20 }, viewport, popup))
            .toEqual({ x: 50, y: 292, side: "below" });
        expect(popoverPosition({ x: 50, y: 119.999996, width: 100, height: 20 }, { ...viewport, height: 190 }, popup))
            .toEqual({ x: 50, y: 8, side: "above" });
    });
    it("does not display a preview anchored entirely outside the visible viewport", () => {
        expect(popoverPosition({ x: -200, y: 20, width: 100, height: 20 }, viewport, popup)).toBeNull();
    });
    it("rejects invalid layout instead of returning a successful position", () => {
        expect(() => popoverPosition({ x: NaN, y: 0, width: 10, height: 10 }, viewport, popup)).toThrow("finite");
        expect(() => popoverPosition({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 100 }, popup)).toThrow("finite");
    });
});
