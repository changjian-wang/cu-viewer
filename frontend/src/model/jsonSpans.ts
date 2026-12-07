import { textBoundary } from "../markdown/model";
import type { TextRange } from "./textSearch";
import type { CuTextSpan } from "./types";

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readJsonSpan(value: unknown): CuTextSpan | undefined {
    if (!record(value) || typeof value.offset !== "number" || typeof value.length !== "number") return undefined;
    const { offset, length } = value;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
        !Number.isSafeInteger(offset + length)) return undefined;
    return { offset, length };
}

export function isJsonSpanPath(path: string): boolean {
    return /^\/(?:result\/)?contents\/(?:0|[1-9]\d*)\/(?:[^/]+\/)*(?:span|spans(?:\/(?:0|[1-9]\d*))?)$/.test(path);
}

export function isSpanEncoding(value: unknown): value is "codePoint" | "utf16" | "utf8" {
    return value === "codePoint" || value === "utf16" || value === "utf8";
}

const utf8Length = (code: number): number => code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;

export function createEncodedSpanReader(text: string, encoding: unknown = "codePoint"):
    ((span: CuTextSpan) => TextRange | undefined) | undefined {
    if (!isSpanEncoding(encoding)) return undefined;
    const changes: { offset: number; index: number; end: number; delta: number }[] = [];
    let units = 0, cursor = 0;
    if (encoding !== "utf16") {
        // Most Markdown offsets are unchanged; index only where encoded and UTF-16 positions diverge.
        for (const character of text) {
            const code = character.codePointAt(0)!;
            if (encoding === "utf8" && code >= 0xd800 && code <= 0xdfff) break;
            const length = encoding === "codePoint" ? 1 : utf8Length(code);
            if (length !== character.length) changes.push({ offset: units, index: cursor,
                end: units + length, delta: cursor + character.length - units - length });
            cursor += character.length;
            units += length;
        }
    }
    const decode = (offset: number): number | undefined => {
        if (encoding === "utf16") return offset <= text.length && textBoundary(text, offset) === offset ? offset : undefined;
        if (offset > units) return undefined;
        let low = 0, high = changes.length;
        while (low < high) {
            const middle = Math.floor((low + high) / 2);
            if (changes[middle]!.offset <= offset) low = middle + 1; else high = middle;
        }
        const change = changes[low - 1];
        if (!change) return offset;
        if (offset < change.end) return offset === change.offset ? change.index : undefined;
        return offset + change.delta;
    };
    return ({ offset, length }) => {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 ||
            !Number.isSafeInteger(offset + length)) return undefined;
        const start = decode(offset), end = decode(offset + length);
        return start === undefined || end === undefined ? undefined : { start, end };
    };
}

export function sliceEncodedSpan(text: string, offset: number, length: number, encoding: unknown = "codePoint"): string {
    return createSpanSlicer(text, encoding)(offset, length);
}

export function createSpanSlicer(text: string, encoding: unknown = "codePoint"): (offset: number, length: number) => string {
    const direct = encoding === "utf16" || (encoding === "codePoint" && !/[\ud800-\udbff]/.test(text)) ||
        (encoding === "utf8" && !/[^\t\n\r -~]/.test(text));
    return (offset, length) => sliceSpan(text, offset, length, encoding, direct);
}

function sliceSpan(text: string, offset: number, length: number, encoding: unknown, direct: boolean): string {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
        !Number.isSafeInteger(offset + length)) throw new RangeError("Span offset and length must be nonnegative safe integers.");
    if (!isSpanEncoding(encoding)) {
        throw new RangeError("Unsupported stringEncoding; expected codePoint, utf16 or utf8.");
    }
    const end = offset + length;
    if (direct) {
        if (end > text.length) throw new RangeError("Span exceeds the content Markdown.");
        if (textBoundary(text, offset) !== offset || textBoundary(text, end) !== end) {
            throw new RangeError("Span boundary splits a Unicode character.");
        }
        return text.slice(offset, end);
    }
    let units = 0, cursor = 0, start: number | undefined;
    for (const character of text) {
        if (units === offset) start = cursor;
        if (units === end) break;
        const code = character.codePointAt(0)!;
        if (encoding === "utf8" && code >= 0xd800 && code <= 0xdfff) {
            throw new RangeError("UTF-8 spans cannot reference an unpaired surrogate.");
        }
        units += encoding === "codePoint" ? 1 : utf8Length(code);
        cursor += character.length;
        if ((units > offset && start === undefined) || units > end) throw new RangeError("Span boundary splits a Unicode character.");
    }
    if (units === offset) start = cursor;
    if (units !== end || start === undefined) throw new RangeError("Span exceeds the content Markdown.");
    return text.slice(start, cursor);
}

export function jsonSpanPreview(root: unknown, path: string): string | undefined {
    if (!isJsonSpanPath(path) || !record(root)) return undefined;
    const keys = path.slice(1).split("/").map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    const wrapped = keys[0] === "result";
    const result = wrapped ? root.result : root;
    if (!record(result) || !Array.isArray(result.contents)) return "Span preview unavailable: no content collection.";
    const content: unknown = result.contents[Number(keys[wrapped ? 2 : 1])];
    if (!record(content) || typeof content.markdown !== "string") return "Span preview unavailable: no Markdown for this content.";
    const markdown = content.markdown;
    let value: unknown = root;
    for (const key of keys) {
        if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) {
            return "Span preview unavailable: span entry is missing.";
        }
        value = Reflect.get(value, key);
    }
    const spans: readonly unknown[] = Array.isArray(value) ? value : [value];
    if (!spans.length) return "No spans were returned.";
    // Content Understanding defaults to codePoint when stringEncoding is omitted.
    const encoding = result.stringEncoding === undefined ? "codePoint" : result.stringEncoding;
    try {
        if (!isSpanEncoding(encoding)) {
            throw new RangeError("Unsupported stringEncoding; expected codePoint, utf16 or utf8.");
        }
        const slice = createSpanSlicer(markdown, encoding);
        const previews = spans.slice(0, 3).map(span => {
            if (!record(span) || typeof span.offset !== "number" || typeof span.length !== "number") {
                throw new RangeError("Span must contain numeric offset and length.");
            }
            const text = slice(span.offset, span.length);
            const preview = text.slice(0, textBoundary(text, Math.min(512, text.length)));
            return `${text.length ? preview : "(empty span)"}${
                preview.length < text.length ? "\n[Preview shortened]" : ""}`;
        });
        if (spans.length > 3) previews.push(`Showing 3 of ${spans.length} spans; hover an individual entry for its text.`);
        return previews.join("\n");
    } catch (error) {
        if (error instanceof RangeError) return `Span preview unavailable: ${error.message}`;
        throw error;
    }
}
