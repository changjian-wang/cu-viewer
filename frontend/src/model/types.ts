export type CuUnit = "inch" | "pixel";
export type CuApiVersion = "2025-11-01" | "2026-06-01-preview" | "2027-01-01";
export type CuDetailRecord = Readonly<Record<string, unknown>>;
export type CuDetailView = "paragraphs" | "tables" | "figures" | "signatures";

export interface CuPoint {
    x: number;
    y: number;
}

export interface CuRegion {
    pageNumber: number;
    polygon: [CuPoint, CuPoint, CuPoint, CuPoint];
}

export interface CuTextSpan {
    offset: number;
    length: number;
}

export interface CuWord {
    id: string;
    content: string;
    region?: CuRegion;
    span?: CuTextSpan;
}

export interface CuLine {
    span: CuTextSpan;
    regions: readonly CuRegion[];
}

export interface CuPage {
    pageNumber: number;
    width?: number;
    height?: number;
    textAngle?: number;
    words?: readonly CuWord[];
    lines?: readonly CuLine[];
}

export interface CuField {
    id: string;
    path: string;
    name: string;
    type: string;
    valueKey?: string;
    hasValue: boolean;
    value: unknown;
    needsSourceReview?: true;
    confidence?: number;
    source?: string;
    regions: CuRegion[];
    children: CuField[];
    detailView?: CuDetailView;
    origin?: "label";
}

export interface CuDetailItem {
    id: string;
    raw: CuDetailRecord;
    field: CuField;
    role?: string;
}

export interface CuParagraph extends CuDetailItem {
    content: string;
    span?: CuTextSpan;
}

export interface CuTableCell extends CuDetailItem {
    content: string;
    kind: string;
    rowIndex: number;
    columnIndex: number;
    rowSpan: number;
    columnSpan: number;
}

export interface CuTable extends CuDetailItem {
    rowCount: number;
    columnCount: number;
    cells: CuTableCell[];
    rows: (CuTableCell | null | undefined)[][];
    layoutError?: string;
    caption?: string;
    footnotes: string[];
}

export interface CuFigure extends CuDetailItem {
    figureId: string;
    kind: string;
    caption?: string;
    description?: string;
    footnotes: string[];
}

export interface CuSignature extends CuDetailItem {
    signatureId: string;
}

export interface CuContent {
    id: string;
    kind: string;
    path?: string;
    mimeType?: string;
    analyzerId?: string;
    unit?: CuUnit;
    startPageNumber?: number;
    endPageNumber?: number;
    markdown?: string;
    paragraphs?: readonly CuParagraph[];
    tables?: readonly CuTable[];
    figures?: readonly CuFigure[];
    signatures?: readonly CuSignature[];
    metadata?: Readonly<Record<string, string>>;
    pages: CuPage[];
    fields: CuField[];
    fieldsDeclared?: boolean;
}

export interface CuParseIssue {
    code: string;
    path: string;
    message: string;
}

export interface CuResultModel {
    apiVersion: CuApiVersion;
    analyzerId?: string;
    stringEncoding?: unknown;
    original: unknown;
    contents: CuContent[];
    issues: CuParseIssue[];
}
