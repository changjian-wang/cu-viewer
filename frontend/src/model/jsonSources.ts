import { parseSource } from "./parseCuResult";
import type { CuContent, CuParseIssue, CuRegion } from "./types";

export interface JsonSourceTarget {
    path: string;
    content: CuContent;
    regions: readonly CuRegion[];
}

export function resolveJsonSource(path: string, value: unknown, contents: readonly CuContent[]): {
    target: JsonSourceTarget | null;
    warnings: string[];
} | undefined {
    const match = /^\/(?:result\/)?contents\/(0|[1-9]\d*)\//.exec(path);
    if (!match || !path.endsWith("/source")) return undefined;
    const content = contents[Number(match[1])];
    if (!content) return { target: null, warnings: ["Source geometry is unavailable for this content."] };
    const issues: CuParseIssue[] = [];
    const { regions } = parseSource(value, content, path, issues);
    return {
        target: regions.length ? { path, content, regions } : null,
        warnings: issues.length ? [...new Set(issues.map(issue => issue.message))] :
            regions.length ? [] : ["No source regions were returned."],
    };
}
