import { lazy, Suspense } from "react";
import type { ComponentProps } from "react";

const MarkdownPane = lazy(() => import("./MarkdownPane").then(module => ({ default: module.MarkdownPane })));

export function LazyMarkdownPane(props: ComponentProps<typeof MarkdownPane>) {
    return <Suspense fallback={<div className="cu-state" role="status">Loading Markdown view…</div>}>
        <MarkdownPane {...props} />
    </Suspense>;
}
