import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { indexMarkdownSourceText, indexMarkdownWords } from "./markdownSources";
import { parseCuResult } from "./parseCuResult";

function result(words: unknown, apiVersion = "2025-11-01") {
    return { apiVersion, contents: [{
        kind: "document", unit: "pixel", fields: {},
        pages: [{ pageNumber: 1, width: 100, height: 100, words },
            { pageNumber: 2, width: 100, height: 100 }],
    }] };
}

describe("CU page word sources", () => {
    it.each(["2025-11-01", "2026-06-01-preview"])("maps %s words without requiring extracted fields", apiVersion => {
        const raw = result([{ content: "WORD_ONLY", confidence: 0.3, source: "D(1,10,20,30,10)" }], apiVersion);
        const before = JSON.stringify(raw);
        const model = parseCuResult({ status: "Succeeded", result: raw });
        const page = model.contents[0]?.pages[0];
        expect(page?.words).toEqual([{ id: "/contents/0/pages/0/words/0", content: "WORD_ONLY",
            region: { pageNumber: 1, polygon: [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 30 }, { x: 10, y: 30 }] } }]);
        expect(model.contents[0]?.fields).toEqual([]);
        expect(model.issues).toEqual([]);
        expect(JSON.stringify(raw)).toBe(before);
    });

    it("preserves frozen caller words, including empty text, instead of writing normalized polygons into them", () => {
        const word = Object.freeze({ content: "", source: "D(1,10,20,40,20,40,30,10,30)", confidence: 0 });
        const words = Object.freeze([word]);
        const raw = result(words);
        const model = parseCuResult(raw);
        expect(model.original).toBe(raw);
        expect(model.contents[0]?.pages[0]?.words?.[0]?.content).toBe("");
        expect(model.contents[0]?.pages[0]?.words?.[0]?.region).toBeDefined();
        expect(Object.keys(word)).toEqual(["content", "source", "confidence"]);
        expect(word.source).toBe("D(1,10,20,40,20,40,30,10,30)");
    });

    it.each([undefined, null, []])("keeps missing or empty word data optional", words => {
        const model = parseCuResult(result(words));
        expect(model.issues).toEqual([]);
        expect(model.contents[0]?.pages[0]?.words ?? []).toEqual([]);
    });

    it("retains word text without inventing geometry when source is absent", () => {
        const model = parseCuResult(result([{ content: "Ungrounded" }]));
        expect(model.contents[0]?.pages[0]?.words).toEqual([{ id: "/contents/0/pages/0/words/0", content: "Ungrounded" }]);
        expect(model.contents[0]?.pages[0]?.words?.[0]?.region).toBeUndefined();
        expect(model.issues).toEqual([]);
    });

    it("reports malformed word containers and text at their original paths while preserving valid fields", () => {
        const raw = result([null, { content: 7, source: "D(1,10,20,30,10)" }, { content: "Valid", source: "D(1,10,20,30,10)" }]);
        const model = parseCuResult(raw);
        expect(model.contents[0]?.pages[0]?.words?.map(word => word.id)).toEqual(["/contents/0/pages/0/words/2"]);
        expect(model.issues.map(issue => issue.path)).toEqual(["/contents/0/pages/0/words/0", "/contents/0/pages/0/words/1/content"]);
        const invalid = parseCuResult(result({ content: "Not an array" }));
        expect(invalid.issues).toContainEqual(expect.objectContaining({ code: "invalid-content-detail", path: "/contents/0/pages/0/words" }));
        expect(invalid.original).toBeTruthy();
    });

    it("rejects malformed, out-of-bounds and cross-page word sources with explicit warnings", () => {
        const model = parseCuResult({ status: "Succeeded", result: result([
            { content: "Bad", source: "bad" }, { content: "Outside", source: "D(1,95,10,20,10)" },
            { content: "Wrong page", source: "D(2,10,20,30,10)" }, { content: "Missing page", source: "D(3,10,20,30,10)" },
        ]) });
        expect(model.contents[0]?.pages[0]?.words?.some(word => word.region !== undefined)).toBe(false);
        expect(model.issues.map(issue => issue.code)).toEqual(["invalid-source", "source-out-of-bounds", "source-page-mismatch", "missing-source-page"]);
        expect(model.issues.every(issue => issue.path.startsWith("/result/contents/0/pages/0/words/"))).toBe(true);
        expect(model.contents[0]?.pages[0]?.words?.map(word => word.content)).toEqual(["Bad", "Outside", "Wrong page", "Missing page"]);
    });

    it("uses the first word source region and retains words that share a polygon", () => {
        const model = parseCuResult(result([
            { content: "First", source: "D(1,10,20,30,10);D(1,50,50,20,10)" },
            { content: "Duplicate", confidence: 0.99, source: "D(1,10,20,40,20,40,30,10,30)" },
        ]));
        const words = model.contents[0]?.pages[0]?.words;
        expect(words?.map(word => word.content)).toEqual(["First", "Duplicate"]);
        expect(words?.[0]?.region?.polygon[2]).toEqual({ x: 40, y: 30 });
        expect(words?.[1]?.region).toEqual(words?.[0]?.region);
        expect(model.issues).toEqual([]);
    });

    it("requires verified units and dimensions rather than fabricating a yellow region", () => {
        const raw = result([{ content: "Geometry unavailable", source: "D(1,10,20,30,10)" }]);
        const page = raw.contents[0]?.pages[0];
        if (!page) throw new Error("Expected the first page.");
        page.width = 0;
        page.height = 0;
        const model = parseCuResult(raw);
        expect(model.issues.map(issue => issue.code)).toEqual(["invalid-page-dimensions", "unavailable-source-geometry"]);
        expect(model.contents[0]?.pages[0]?.words?.[0]?.region).toBeUndefined();
    });

    it.each([undefined, "codePoint", "utf16", "utf8"])("locates repeated and partially selected Markdown words with %s offsets", encoding => {
        const markdown = "é😀 **same**\r\n[same](https://example.invalid) and tail";
        const first = markdown.indexOf("same"), second = markdown.lastIndexOf("same");
        const index = (end: number) => encoding === "utf8" ? Buffer.byteLength(markdown.slice(0, end)) :
            encoding === "utf16" ? end : [...markdown.slice(0, end)].length;
        const span = (start: number, end: number) => ({ offset: index(start), length: index(end) - index(start) });
        const model = parseCuResult({ status: "Succeeded", result: { apiVersion: "2027-01-01", stringEncoding: encoding, contents: [{
            kind: "document", unit: "pixel", markdown,
            pages: [{ pageNumber: 1, width: 100, height: 100, words: [
                { content: "same", span: span(first, first + 4), source: "D(1,10,10,15,6)" },
                { content: "same", source: "D(1,30,10,15,6)" },
            ] }, { pageNumber: 2, width: 100, height: 100, words: [
                { content: "not the displayed text", span: span(second, second + 4), source: "D(2,40,40,15,6)" },
                { content: "tail", span: span(markdown.length - 4, markdown.length) },
                { content: "Too far", span: { offset: 900, length: 2 }, source: "D(2,60,40,15,6)" },
                ...(encoding === "utf8" || encoding === "utf16" ? [
                    { content: "Bad character boundary", span: { offset: encoding === "utf8" ? 1 : 2, length: 3 },
                        source: "D(2,80,40,15,6)" },
                ] : []),
            ] }],
        }] } });
        const content = model.contents[0]!;
        const words = indexMarkdownWords(content, model.stringEncoding, () => true);
        if (!words) throw new Error("Expected indexed source words.");
        const check = (ranges: Parameters<typeof words>[0]) => words(ranges).regions.map(region => [region.pageNumber, region.polygon[0].x]);
        expect(check([{ start: second + 1, end: second + 2 }])).toEqual([[2, 40]]);
        expect(check([{ start: first + 3, end: first + 4 }, { start: second, end: second + 1 }])).toEqual([[1, 10], [2, 40]]);
        expect(check([{ start: 0, end: first }, { start: markdown.length - 4, end: markdown.length }])).toEqual([]);
        expect(indexMarkdownWords(content, encoding, page => page === 1)?.([{ start: second, end: second + 4 }]).regions).toEqual([]);
    });

    it.each(["codePoint", "utf16", "utf8"])("maps current-page line and paragraph hits using %s spans", encoding => {
        const markdown = "\u00e9\ud83d\ude00\n\nsame\n\nsame tail";
        const first = markdown.indexOf("same"), second = markdown.lastIndexOf("same");
        const offset = (end: number) => encoding === "utf8" ? Buffer.byteLength(markdown.slice(0, end)) :
            encoding === "utf16" ? end : [...markdown.slice(0, end)].length;
        const span = (start: number, end: number) => ({ offset: offset(start), length: offset(end) - offset(start) });
        const raw = result(undefined);
        const content = {
            ...raw.contents[0], markdown,
            pages: [
                { pageNumber: 1, width: 100, height: 100, lines: [
                    { content: "same", span: span(first, first + 4), source: "D(1,10,10,20,5)" },
                ] },
                { pageNumber: 2, width: 100, height: 100, lines: [
                    { content: "same", span: span(second, second + 4), source: "D(2,10,10,20,5)" },
                    { content: "bad page", span: span(first, first + 4), source: "D(1,40,10,20,5)" },
                    { content: "bad span", span: { offset: -1, length: 4 }, source: "D(2,40,10,20,5)" },
                    { content: "no geometry", span: span(first, first + 4) },
                ] },
            ],
            paragraphs: [
                { content: "same", span: span(first, first + 4), source: "D(1,10,10,30,15)" },
                { content: "same tail", span: span(second, markdown.length), source: "D(2,10,10,30,15)" },
            ],
        };
        const model = parseCuResult({ ...raw, stringEncoding: encoding, contents: [content] });
        const hit = indexMarkdownSourceText(model.contents[0]!, model.stringEncoding);
        if (!hit) throw new Error("Expected indexed source text.");
        const mapped = (start: number, end: number, pageNumber: number, width: number, height: number) => ({
            range: { start, end },
            regions: [{ pageNumber, polygon: [{ x: 10, y: 10 }, { x: 10 + width, y: 10 },
                { x: 10 + width, y: 10 + height }, { x: 10, y: 10 + height }] }],
        });
        expect(hit(1, { x: 20, y: 12 })).toEqual({
            line: mapped(first, first + 4, 1, 20, 5), paragraph: mapped(first, first + 4, 1, 30, 15),
        });
        expect(hit(2, { x: 20, y: 12 })).toEqual({
            line: mapped(second, second + 4, 2, 20, 5), paragraph: mapped(second, markdown.length, 2, 30, 15),
        });
        expect(hit(2, { x: 20, y: 23 })).toEqual({
            line: undefined, paragraph: mapped(second, markdown.length, 2, 30, 15),
        });
        expect(hit(2, { x: 45, y: 12 })).toBeNull();
        expect(model.issues).toEqual([
            expect.objectContaining({ code: "source-page-mismatch", path: "/contents/0/pages/1/lines/1/source" }),
            expect.objectContaining({ code: "invalid-line-span", path: "/contents/0/pages/1/lines/2/span" }),
        ]);
    });

    it.each([
        ["mixed-financial-docs.pdf", [197, 95, 106, 140]],
        ["receipt.png", [39]],
    ] as const)("maps every saved %s page word without adding warnings or changing input", (filename, counts) => {
        const raw: unknown = JSON.parse(readFileSync(resolve("tests", "fixtures", `${filename}.result.json`), "utf8"));
        const before = JSON.stringify(raw);
        const model = parseCuResult(raw);
        const pages = model.contents[0]?.pages;
        expect(pages?.map(page => page.words?.length)).toEqual(counts);
        expect(pages?.map(page => page.words?.filter(word => word.region !== undefined).length)).toEqual(counts);
        expect(model.issues).toEqual([]);
        expect(model.original).toBe(raw);
        expect(JSON.stringify(raw)).toBe(before);
    });
});
