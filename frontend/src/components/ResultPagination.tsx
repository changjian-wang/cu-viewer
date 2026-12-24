import { useRef } from "react";

interface ResultPaginationProps {
    label: string;
    page: number;
    pages: number;
    summary?: string;
    onChange: (page: number) => void;
}

export function ResultPagination({ label, page, pages, summary, onChange }: ResultPaginationProps) {
    const position = useRef<HTMLSpanElement>(null);
    if (pages <= 1) return null;
    const step = (next: number, trigger: HTMLButtonElement): void => {
        if ((next === 0 || next === pages - 1) && trigger.matches(":focus-visible")) {
            position.current?.focus({ preventScroll: true });
        }
        onChange(next);
    };
    return <div className="cu-result-pagination" role="group" aria-label={`${label} pagination`}>
        <button type="button" aria-label={`First ${label} page`} disabled={page === 0}
            onClick={event => step(0, event.currentTarget)}>First</button>
        <button type="button" aria-label={`Previous ${label} page`} disabled={page === 0}
            onClick={event => step(page - 1, event.currentTarget)}>Previous</button>
        <span ref={position} aria-live="polite" tabIndex={-1}>{summary ?? `Page ${page + 1} of ${pages}`}</span>
        <button type="button" aria-label={`Next ${label} page`} disabled={page === pages - 1}
            onClick={event => step(page + 1, event.currentTarget)}>Next</button>
        <button type="button" aria-label={`Last ${label} page`} disabled={page === pages - 1}
            onClick={event => step(pages - 1, event.currentTarget)}>Last</button>
    </div>;
}
