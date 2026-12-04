import { describe, expect, it } from "vitest";
import { availableResultTabs } from "./resultViews";
import { parseCuResult } from "./parseCuResult";
import type { CuContent } from "./types";

function content(overrides: Partial<CuContent> = {}): CuContent {
    return { id: "/contents/0", kind: "document", pages: [], fields: [], ...overrides };
}

describe("Studio result tab availability", () => {
    it("provides Fields for reference labels without inventing an Analyze result or separate Label tab", () => {
        expect(availableResultTabs(undefined, undefined, undefined, true).map(tab => tab.label)).toEqual(["Fields"]);
        expect(availableResultTabs(undefined, {}, undefined, true).map(tab => tab.label)).toEqual(["Fields", "Result"]);
    });

    it("derives all known tabs in Studio order without adding tabs for unknown properties", () => {
        const raw = {
            apiVersion: "2026-06-01-preview",
            analyzerId: "root-analyzer",
            contents: [{
                kind: "document",
                fields: { Zero: { type: "integer", valueInteger: 0 } },
                markdown: "# Saved",
                paragraphs: [{ content: "Saved" }],
                tables: [{ rowCount: 1, columnCount: 1, cells: [] }],
                figures: [{ id: "figure" }],
                signatures: [{ id: "signature" }],
                metadata: { Author: "Contoso" },
                futureProperty: [0, false],
            }],
        };
        const model = parseCuResult(raw);
        expect(availableResultTabs(model.contents[0], raw, model.apiVersion).map(tab => tab.label))
            .toEqual(["Fields", "Markdown", "Paragraphs", "Figures", "Signatures", "Info", "Result"]);
    });

    it("hides absent and empty values while keeping provided raw JSON inspectable", () => {
        const value = content({
            markdown: " \n", paragraphs: [], tables: [], figures: [], signatures: [], metadata: { Empty: " " },
        });
        expect(availableResultTabs(value, {}, "2026-06-01-preview").map(tab => tab.id)).toEqual(["result"]);
        expect(availableResultTabs(undefined, undefined)).toEqual([]);
        expect(availableResultTabs(undefined, null).map(tab => tab.id)).toEqual(["result"]);
    });

    it("keeps zero, false, null and missing field values inspectable through Fields", () => {
        const raw = {
            apiVersion: "2025-11-01",
            contents: [{
                kind: "document",
                fields: {
                    Zero: { type: "integer", valueInteger: 0 },
                    False: { type: "boolean", valueBoolean: false },
                    Null: { type: "string", valueString: null },
                    Missing: { type: "string" },
                },
            }],
        };
        const model = parseCuResult(raw);
        expect(availableResultTabs(model.contents[0], raw, model.apiVersion).map(tab => tab.id))
            .toEqual(["fields", "info", "result"]);
    });

    it("keeps Signatures preview-only while Info shows returned data across API versions and contents", () => {
        const raw = {
            apiVersion: "2026-06-01-preview",
            contents: [{ kind: "document", signatures: [{ id: "signature" }], metadata: { Author: "Contoso" } }],
        };
        const value = parseCuResult(raw).contents[0];
        expect(availableResultTabs(value, raw, "2025-11-01").map(tab => tab.id)).toEqual(["info", "result"]);
        expect(availableResultTabs(value, raw, "2026-06-01-preview").map(tab => tab.id))
            .toEqual(["signatures", "info", "result"]);
        expect(availableResultTabs(content(), raw, "2026-06-01-preview").map(tab => tab.id)).toEqual(["info", "result"]);
    });

    it.each(["usage", "infos", "warnings"])("shows Info when only %s is returned", section => {
        const raw = { apiVersion: "2025-11-01", contents: [], [section]: section === "usage" ? { pages: 0 } : [] };
        expect(availableResultTabs(undefined, raw, "2025-11-01").map(tab => tab.id)).toEqual(["info", "result"]);
    });

    it("shows analyzer context in Info without adding a Code tab", () => {
        expect(availableResultTabs(content({ analyzerId: "child" }), { analyzerId: "root" }, "2026-06-01-preview")
            .map(tab => tab.id)).toEqual(["info", "result"]);
    });
    it("hides Fields for table-only results without exposing a Tables tab or changing raw data", () => {
        const raw = { apiVersion: "2025-11-01", contents: [{ kind: "document",
            tables: [{ rowCount: 1, columnCount: 2, cells: [{ rowIndex: 0, columnIndex: 0, columnSpan: 2, content: "Raw native table" }] }],
        }] };
        const before = JSON.stringify(raw), model = parseCuResult(raw);
        expect(availableResultTabs(model.contents[0], raw, model.apiVersion).map(tab => tab.id)).toEqual(["info", "result"]);
        expect(model.contents[0]!.fields).toEqual([]);
        expect(model.original).toBe(raw);
        expect(JSON.stringify(raw)).toBe(before);
    });

    it.each([undefined, {}])("starts fieldless layout tabs with Markdown when fields are %j", fields => {
        const raw = { apiVersion: "2026-06-01-preview", analyzerId: "prebuilt-layout", contents: [{
            kind: "document", fields, markdown: "# Layout",
            tables: [{ rowCount: 1, columnCount: 1, cells: [{ rowIndex: 0, columnIndex: 0, content: "Native cell" }] }],
        }] };
        const model = parseCuResult(raw);
        expect(availableResultTabs(model.contents[0], raw, model.apiVersion).map(tab => tab.id))
            .toEqual(["markdown", "info", "result"]);
    });

    it("keeps other tabs when Markdown moves to the source pane", () => {
        const raw = { apiVersion: "2027-01-01", contents: [{ kind: "document",
            markdown: "# Extracted notes", fields: { Title: { type: "string", valueString: "Notes" } },
            paragraphs: [{ content: "Notes" }],
        }] };
        const model = parseCuResult(raw);
        expect(availableResultTabs(model.contents[0], raw, model.apiVersion, false, true).map(tab => tab.id))
            .toEqual(["fields", "paragraphs", "info", "result"]);
    });
});
