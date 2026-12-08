import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

const MAX_ENTRY_BYTES = 500_000;
const HEIF_HASHES = {
    "heif.worker.js": "a9a7f604205223a433163e38ad4108f4bf6b0290d66245e26bb7454cf89a1dae",
    "heic_decoder.js": "37e9954f836e53cf877418a4ad419fa82f6187ade49e047543b10fe80340fbec",
    "heic_decoder_bg.wasm": "ea8b4707cdcf65c256e14639ab339664fc14b5c231063e80660c287684b129e8",
};

function files(directory) {
    return readdirSync(directory).map(name => ({
        name,
        path: resolve(directory, name),
        bytes: statSync(resolve(directory, name)).size,
    }));
}

function requireSingle(items, pattern, label) {
    const matches = items.filter(item => pattern.test(item.name));
    if (matches.length !== 1) {
        throw new Error(`Expected one ${label}, found ${matches.length}.`);
    }
    return matches[0];
}

function verifyEntry(entry, label) {
    if (entry.bytes > MAX_ENTRY_BYTES) {
        throw new Error(`${label} is ${entry.bytes} bytes, above the ${MAX_ENTRY_BYTES}-byte entry budget.`);
    }
}

const library = files(resolve("dist"));
const demo = files(resolve("dist-demo", "assets"));
const libraryHeif = files(resolve("dist", "heif"));
const demoHeif = files(resolve("dist-demo", "assets", "heif"));
const libraryWorker = requireSingle(files(resolve("dist", "markdown")), /^markdown\.worker\.js$/, "library Markdown worker");
const demoWorker = requireSingle(files(resolve("dist-demo", "assets", "markdown")), /^markdown\.worker\.js$/, "demo Markdown worker");
for (const worker of [libraryWorker, demoWorker]) {
    const parsed = Promise.withResolvers();
    const timer = setTimeout(() => parsed.reject(new Error("The bundled Markdown worker did not reply.")), 5000);
    try {
        // Run the actual parser without a DOM; the math library also exports unused browser renderers.
        runInNewContext(readFileSync(worker.path, "utf8"), { self: {
            addEventListener(kind, receive) {
                if (kind === "message") receive({ data: { type: "parse", document: 1, page: 0, markdown: "&copy; and $x^2$" } });
            },
            postMessage: parsed.resolve,
        } }, { timeout: 5000, filename: worker.path });
        const result = await parsed.promise;
        const blocks = JSON.stringify(result.blocks);
        if (result.type !== "ready" || !blocks?.includes("\u00a9") || !blocks.includes('"tagName":"msup"')) {
            throw new Error(`The bundled Markdown worker could not render entities and math without a DOM: ${result.message ?? result.type}.`);
        }
    } finally {
        clearTimeout(timer);
    }
}
const libraryEntry = requireSingle(library, /^index\.js$/, "library entry");
const libraryMarkdown = requireSingle(library, /^MarkdownPane-.*\.js$/, "library Markdown chunk");
const libraryJson = requireSingle(library, /^JsonPane-.*\.js$/, "library JSON chunk");
const demoEntry = requireSingle(demo, /^index-.*\.js$/, "demo entry");
const demoMarkdown = requireSingle(demo, /^MarkdownPane-.*\.js$/, "demo Markdown chunk");
const demoJson = requireSingle(demo, /^JsonPane-.*\.js$/, "demo JSON chunk");
const largePdf = requireSingle(demo, /^large-bank-statement-.*\.pdf$/, "built-in Large PDF");
const largeResult = requireSingle(demo, /^large-bank-statement\.pdf\.result-.*\.json$/, "built-in Large PDF result");
const labeledPdf = requireSingle(demo, /^invoice-(?!multipage-).*\.pdf$/, "built-in labeled PDF");
const labels = requireSingle(demo, /^invoice\.pdf\.labels-.*\.json$/, "built-in PDF labels");
const multipagePdf = requireSingle(demo, /^invoice-multipage-.*\.pdf$/, "built-in multi-page invoice");
const multipageLabels = requireSingle(demo, /^invoice-multipage\.pdf\.labels-.*\.json$/, "built-in multi-page labels");
const multipageResult = requireSingle(demo, /^invoice-multipage\.pdf\.result-.*\.json$/, "built-in multi-page result");
for (const [asset, source] of [[largePdf, "large-bank-statement.pdf"], [largeResult, "large-bank-statement.pdf.result.json"],
    [labeledPdf, "labels/invoice.pdf"], [labels, "labels/invoice.pdf.labels.json"],
    [multipagePdf, "labels/invoice-multipage.pdf"], [multipageLabels, "labels/invoice-multipage.pdf.labels.json"],
    [multipageResult, "labels/invoice-multipage.pdf.result.json"]]) {
    const expected = createHash("sha256").update(readFileSync(resolve("tests", "fixtures", source))).digest("hex");
    const actual = createHash("sha256").update(readFileSync(asset.path)).digest("hex");
    if (actual !== expected) throw new Error(`The built-in Demo asset ${asset.name} does not match ${source}.`);
}
if (library.some(item => /^(?:large-bank-statement|invoice)[.-]/.test(item.name))) {
    throw new Error("Demo sample data must not be included in the reusable library.");
}
const detailPanes = ["ParagraphsPane", "FiguresPane", "SignaturesPane", "InfoPane"];
if ([...library, ...demo].some(item => /^(?:TablesPane|TableGrid)-.*\.js$/.test(item.name))) {
    throw new Error("The removed standalone Tables view must not ship a native grid chunk.");
}
const detailChunks = Object.fromEntries(detailPanes.map(name => [name, {
    libraryBytes: requireSingle(library, new RegExp(`^${name}-.*\\.js$`), `library ${name} chunk`).bytes,
    demoBytes: requireSingle(demo, new RegExp(`^${name}-.*\\.js$`), `demo ${name} chunk`).bytes,
}]));

verifyEntry(libraryEntry, "Library entry");
verifyEntry(demoEntry, "Demo entry");
for (const [name, expected] of Object.entries(HEIF_HASHES)) {
    for (const [label, directory] of [["library", libraryHeif], ["demo", demoHeif]]) {
        const file = requireSingle(directory, new RegExp(`^${name.replace(".", "\\.")}$`), `${label} ${name}`);
        const actual = createHash("sha256").update(readFileSync(file.path)).digest("hex");
        if (actual !== expected) throw new Error(`${label} ${name} hash ${actual} does not match ${expected}.`);
    }
}

console.log(JSON.stringify({
    maxEntryBytes: MAX_ENTRY_BYTES,
    library: {
        entryBytes: libraryEntry.bytes,
        markdownChunkBytes: libraryMarkdown.bytes,
        markdownWorkerBytes: libraryWorker.bytes,
        jsonChunkBytes: libraryJson.bytes,
    },
    demo: {
        entryBytes: demoEntry.bytes,
        markdownChunkBytes: demoMarkdown.bytes,
        markdownWorkerBytes: demoWorker.bytes,
        jsonChunkBytes: demoJson.bytes,
        largePdfBytes: largePdf.bytes,
        largeResultBytes: largeResult.bytes,
        labeledPdfBytes: labeledPdf.bytes,
        labelsBytes: labels.bytes,
        multipagePdfBytes: multipagePdf.bytes,
        multipageLabelsBytes: multipageLabels.bytes,
        multipageResultBytes: multipageResult.bytes,
    },
    detailChunks,
    heif: {
        decoderJavaScriptBytes: requireSingle(libraryHeif, /^heic_decoder\.js$/, "library HEIF JavaScript").bytes,
        decoderWasmBytes: requireSingle(libraryHeif, /^heic_decoder_bg\.wasm$/, "library HEIF WASM").bytes,
        workerBytes: requireSingle(libraryHeif, /^heif\.worker\.js$/, "library HEIF worker").bytes,
    },
}, null, 2));
