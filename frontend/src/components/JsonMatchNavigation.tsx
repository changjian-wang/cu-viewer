import { useId, useState } from "react";
import type { CSSProperties } from "react";
import { ViewerIcon } from "./ViewerIcon";

export function JsonMatchNavigation({ label, statusLabel, previousLabel, nextLabel, status, position, count, onStep, onJump }: {
    label: string; statusLabel: string; previousLabel: string; nextLabel: string;
    status: string; position: number; count: number;
    onStep: (direction: number) => void; onJump: (position: number) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const [invalid, setInvalid] = useState(false);
    const errorId = useId();
    const total = count.toLocaleString("en-US");
    const inputStyle: CSSProperties & { "--cu-match-digits": number } = { "--cu-match-digits": String(count).length };
    const reset = (): void => { setDraft(null); setInvalid(false); };
    const step = (direction: number): void => { reset(); onStep(direction); };
    return <div className="cu-field-navigation cu-json-match-navigation" role="group" aria-label={label}>
        <button type="button" className="cu-icon-button" aria-label={previousLabel} title={`${previousLabel} (Shift+Enter)`}
            disabled={!count} onClick={() => step(-1)}><ViewerIcon name="left" /></button>
        {count > 0 && <div className="cu-json-match-position">
            <input aria-label="Match number" inputMode="numeric" style={inputStyle}
                value={draft ?? String(position + 1)} title={`Enter a match number from 1 to ${total}`}
                aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
                onChange={event => { setDraft(event.target.value); setInvalid(false); }}
                onBlur={reset}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Escape" && draft !== null) {
                        event.preventDefault(); event.stopPropagation(); reset();
                    }
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const text = event.currentTarget.value.trim(), number = Number(text);
                    if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(number) || number > count) {
                        setInvalid(true); return;
                    }
                    reset(); onJump(number - 1);
                }} />
            <span aria-hidden="true">/ {total}</span>
        </div>}
        <span className={count ? "cu-visually-hidden" : undefined} role="status" aria-label={statusLabel}>
            {count ? `${position + 1} / ${total}` : status}
        </span>
        <button type="button" className="cu-icon-button" aria-label={nextLabel} title={`${nextLabel} (Enter)`}
            disabled={!count} onClick={() => step(1)}><ViewerIcon name="right" /></button>
        {invalid && <div id={errorId} className="cu-inline-error" role="alert">Enter a whole match number from 1 to {total}.</div>}
    </div>;
}
