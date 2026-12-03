import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const templates = resolve(import.meta.dirname, "..", "tests", "fixtures", "business-documents");
const output = resolve(process.argv[2] ?? templates);
const documents = [
    { name: "invoice", pages: 1 },
    { name: "account-statement", pages: 3 },
    { name: "operations-review", pages: 2 },
];
for (const { name } of documents) {
    assert.ok(!existsSync(resolve(output, `${name}.pdf`)), `Refusing to overwrite ${name}.pdf; choose a different output directory.`);
}

async function extractPages(pdf) {
    const loading = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false });
    try {
        const document = await loading.promise;
        const pages = [];
        for (let number = 1; number <= document.numPages; number++) {
            const page = await document.getPage(number);
            const text = await page.getTextContent();
            pages.push(text.items.flatMap(item => "str" in item ? [item.str] : []).join(" ").replace(/\s+/g, " ").trim());
        }
        return pages;
    } finally { await loading.destroy(); }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
    const results = [];
    const context = await browser.newContext();
    await context.route(/^https?:\/\//, route => route.abort());
    const page = await context.newPage();
    for (const { name, pages: expected } of documents) {
        await page.goto(pathToFileURL(resolve(templates, `${name}.html`)).href);
        const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
        const pages = await extractPages(pdf);
        assert.equal(pages.length, expected, `${name} page count`);
        assert.ok(pages.every(text => text.length > 200), `${name} has a blank or non-text page`);
        if (name === "invoice") {
            assert.match(pages[0], /Balance due \$2,854\.48/);
        } else if (name === "account-statement") {
            assert.ok(pages.every(text => text.includes("Transaction date")), "Ledger headers must repeat across all pages.");
            const references = await page.locator("#ledger tr").evaluateAll(rows => rows.map(row => row.getAttribute("data-reference")));
            assert.equal(new Set(references).size, 66);
            const outputText = pages.join(" ");
            for (const reference of references) {
                assert.ok(reference && outputText.split(reference).length === 2, `Missing or duplicated ledger row: ${reference}`);
            }
            assert.match(pages.at(-1), /Closing balance:/);
        } else {
            assert.match(pages[0], /2\. Fulfillment and dispatch/);
            assert.match(pages[1], /2\.2 Carrier handoff and recovery/);
        }
        results.push({ name, pdf, pages: pages.length });
    }
    mkdirSync(output, { recursive: true });
    for (const { name, pdf } of results) writeFileSync(resolve(output, `${name}.pdf`), pdf, { flag: "wx" });
    console.log(JSON.stringify(results.map(({ name, pages, pdf }) => ({ name: `${name}.pdf`, pages, bytes: pdf.length }))));
} finally {
    await browser.close();
}
