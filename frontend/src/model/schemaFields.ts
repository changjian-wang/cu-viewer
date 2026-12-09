import { fieldRegions, isFieldGroup } from "../interaction/interaction";
import { jsonChildPath } from "./jsonTree";
import type { CuField } from "./types";

export interface SchemaFieldIndex {
    readonly byResult: ReadonlyMap<string, string>;
    readonly byDefinition: ReadonlyMap<string, readonly CuField[]>;
}

export type AnalyzerDefinitionLoader = (index: number, signal: AbortSignal) => Promise<object>;

export interface SchemaOnlyField {
    readonly definition: object;
    readonly path: string;
}

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function indexSchemaFields(definition: unknown, fields: readonly CuField[]): SchemaFieldIndex {
    const byResult = new Map<string, string>();
    const byDefinition = new Map<string, readonly CuField[]>();
    if (!object(definition)) return { byResult, byDefinition };
    const key = Object.hasOwn(definition, "fieldSchema") ? "fieldSchema" : "field_schema";
    const schema = definition[key];
    if (!object(schema) || !object(schema.fields)) return { byResult, byDefinition };
    const pending: { node: unknown; path: string; extracted: readonly CuField[] }[] = [];
    const addFields = (values: Record<string, unknown>, path: string, extracted: readonly CuField[]): void => {
        const named = new Map<string, CuField[]>();
        for (const field of extracted) {
            const matches = named.get(field.name);
            if (matches) matches.push(field);
            else named.set(field.name, [field]);
        }
        for (const [name, node] of Object.entries(values)) {
            pending.push({ node, path: jsonChildPath(path, name), extracted: named.get(name) ?? [] });
        }
    };
    addFields(schema.fields, `/${key}/fields`, fields);
    while (pending.length) {
        const { node, path, extracted } = pending.pop()!;
        if (!object(node)) continue;
        byDefinition.set(path, extracted);
        for (const field of extracted) byResult.set(field.path, path);
        if (node.type === "object" && object(node.properties)) {
            addFields(node.properties, `${path}/properties`, extracted.flatMap(field => field.type === "object" ? field.children : []));
        } else if (node.type === "array" && object(node.items)) {
            pending.push({ node: node.items, path: `${path}/items`,
                extracted: extracted.flatMap(field => field.type === "array" ? field.children : []) });
        }
    }
    return { byResult, byDefinition };
}

export function resultFieldValuePath(field: CuField): string {
    return field.hasValue && field.valueKey && !isFieldGroup(field) ? jsonChildPath(field.path, field.valueKey) : field.path;
}

export function schemaResultInstance(candidates: readonly CuField[], selected: CuField | null,
    isPageAvailable: (page: number) => boolean): CuField | undefined {
    if (selected && candidates.includes(selected)) return selected;
    let instances = candidates;
    if (selected) {
        const ancestor = candidates.find(field => selected.path.startsWith(`${field.path}/`));
        if (ancestor) return ancestor;
        // Field IDs alternate a value container and its child after /contents/N/fields/Name.
        const segments = selected.id.split("/");
        for (let index = segments.length - 2; index >= 5; index -= 2) {
            if (segments[index] !== "valueArray") continue;
            const item = segments.slice(0, index + 2).join("/");
            const sameItem = candidates.filter(field => field.id.startsWith(`${item}/`));
            if (sameItem.length) { instances = sameItem; break; }
        }
    }
    return instances.find(field => fieldRegions(field).some(region => isPageAvailable(region.pageNumber))) ?? instances[0];
}
