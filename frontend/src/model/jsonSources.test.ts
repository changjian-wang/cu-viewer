import { describe, expect, it } from "vitest";
import { indexJsonDescendantSources, isSpanLocateTarget, jsonLocationNotice, locateDescendantSources, locateSpanSources } from "./jsonSources";
import { parseCuResult } from "./parseCuResult";

const pages = [1, 2].map(pageNumber => ({ pageNumber, width: 100, height: 100 }));

describe("Result JSON group location", () => {
    it("indexes complete branches without borrowing other branches or duplicating equal polygons", async () => {
        const paragraph = { content: "One", source: "D(1,10,20,30,10)" };
        const tail = { content: "Later", source: "D(1,10,20,30,10);D(2,20,40,30,10);D(2,0,0,0,1)" };
        const paragraphs = [paragraph, ...Array.from({ length: 99 }, () => ({ content: "No source" })), tail];
        const other = { source: "D(1,50,50,10,10)" };
        const raw = { kind: "document", unit: "pixel", pages, paragraphs, other };
        const content = parseCuResult({ apiVersion: "2027-01-01", contents: [raw] }).contents[0]!;
        const index = await indexJsonDescendantSources(raw, content, new AbortController().signal);
        const target = locateDescendantSources(index, paragraphs, content, "/contents/0/paragraphs");
        expect(target.regions.map(region => [region.pageNumber, region.polygon[0]])).toEqual([
            [1, { x: 10, y: 20 }], [2, { x: 20, y: 40 }],
        ]);
        expect(target.notice).toContain("Some descendant source regions");
        expect(index.ranges.has(pages)).toBe(false);
    });

    it.each(["codePoint", "utf16", "utf8"])("uses %s offsets, preserves disjoint matches and excludes a word at the end", encoding => {
        const markdown = "\u{1f600} CONTOSO LTD. INVOICE\nNEXT FAR";
        const start = (value: string): number => {
            const prefix = markdown.slice(0, markdown.indexOf(value));
            return encoding === "utf16" ? prefix.length : encoding === "utf8" ?
                new TextEncoder().encode(prefix).length : [...prefix].length;
        };
        const word = (content: string, pageNumber: number, x: number) => ({
            content, span: { offset: start(content), length: content.length },
            source: `D(${pageNumber},${x},10,5,4)`,
        });
        const main = { offset: start("CONTOSO"), length: start("INVOICE") - start("CONTOSO") };
        const raw = {
            kind: "document", unit: "pixel", markdown, pages: [
                { ...pages[0], words: [word("CONTOSO", 1, 10), word("LTD.", 1, 16), word("INVOICE", 1, 22)] },
                { ...pages[1], words: [word("NEXT", 2, 10), word("FAR", 2, 70)] },
            ],
        };
        const content = parseCuResult({ apiVersion: "2027-01-01", contents: [raw] }).contents[0]!;
        const section = locateSpanSources({ span: main }, content, "/contents/0/sections/0", encoding);
        expect(section.regions).toEqual([{ pageNumber: 1, polygon: [
            { x: 10, y: 10 }, { x: 21, y: 10 }, { x: 21, y: 14 }, { x: 10, y: 14 },
        ] }]);
        const style = locateSpanSources({ spans: [
            { offset: start("CONTOSO") + 1, length: 1 }, // A partial overlap retains the actual word region.
            { offset: start("NEXT"), length: 4 }, { offset: start("FAR"), length: 3 },
            { offset: start("FAR"), length: 3 }, { offset: start("CONTOSO"), length: 10_000 },
        ] }, content, "/contents/0/styles/0", encoding);
        expect(style.regions.map(region => [region.pageNumber, region.polygon[0].x])).toEqual([[1, 10], [2, 10], [2, 70]]);
        expect(jsonLocationNotice(style, 1, () => true)).toContain("Highlight continues on page 2.");
        expect(jsonLocationNotice(style, 2, () => true)).not.toContain("continues");
        expect(style.notice).toBe("Some spans could not be located.");

        const group = locateSpanSources([
            { spans: [main, { offset: start("NEXT"), length: 4 }] },
            { span: { offset: start("CONTOSO") + 1, length: 1 } },
            { span: { offset: start("FAR"), length: 3 } },
            { span: { offset: start("NEXT"), length: 10_000 } },
        ], content, "/contents/0/sections", encoding);
        expect(group.regions.map(region => [region.pageNumber, region.polygon[0].x, region.polygon[2].x]))
            .toEqual([[1, 10, 21], [2, 10, 15], [2, 70, 75]]);
        expect(group.spanGroups?.map(region => [region.entryIndex, region.pageNumber, region.polygon[0].x, region.polygon[2].x]))
            .toEqual([[0, 1, 10, 21], [0, 2, 10, 15], [1, 1, 10, 15], [2, 2, 70, 75]]);
        expect(group.notice).toBe("Some spans could not be located.");
    });

    it.each(["", "/result"])("keeps style word matches and warnings without enclosing frames (%s)", prefix => {
        const markdown = "Title Missing\nLater";
        const word = (text: string) => ({ content: text, span: { offset: markdown.indexOf(text), length: text.length } });
        const title = word("Title"), missing = word("Missing"), later = word("Later");
        const content = parseCuResult({ apiVersion: "2027-01-01", contents: [{
            kind: "document", unit: "pixel", markdown,
            pages: [
                { ...pages[0], words: [{ ...title, source: "D(1,10,10,5,4)" }, missing] },
                { ...pages[1], words: [{ ...later, source: "D(2,20,20,5,4)" }] },
            ],
        }] }).contents[0]!;
        const path = `${prefix}/contents/0/styles`;
        const entry = { spans: [title.span, later.span] };
        const single = locateSpanSources(entry, content, `${path}/0`, "codePoint");
        const group = locateSpanSources([entry, { span: missing.span }], content, path, "codePoint");
        expect(group.regions).toEqual(single.regions);
        expect(group.regions.map(region => region.pageNumber)).toEqual([1, 2]);
        expect(single.spanGroups).toBeUndefined();
        expect(group.spanGroups).toBeUndefined();
        expect(group.notice).toBe("Some spans could not be located.");
    });

    it("offers a whole-array locator only for scoped nonempty span collections on supported versions", () => {
        const entry = { span: { offset: 0, length: 1 } };
        expect(isSpanLocateTarget([entry], "/sections", "2025-11-01")).toBe(true);
        expect(isSpanLocateTarget([entry], "/styles", "2027-01-01")).toBe(true);
        expect(isSpanLocateTarget([entry], "/styles", "2026-06-01-preview")).toBe(false);
        expect(isSpanLocateTarget([], "/styles", "2027-01-01")).toBe(false);
        expect(isSpanLocateTarget([entry], "/other/sections", "2027-01-01")).toBe(false);
        expect(isSpanLocateTarget(entry, "/sections/0", "2027-01-01")).toBe(true);
    });
});
