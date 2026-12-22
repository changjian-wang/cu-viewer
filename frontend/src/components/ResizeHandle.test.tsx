// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ResizeHandle } from "./ResizeHandle";

it("resets the separator to its default width with Enter and retains focus", () => {
    const onChange = vi.fn();
    render(<ResizeHandle label="Pane width" value={680} min={500} max={760} step={24} defaultValue={600} onChange={onChange} />);
    const handle = screen.getByRole("separator", { name: "Pane width" });
    handle.focus();
    fireEvent.keyDown(handle, { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(600);
    expect(handle.ownerDocument.activeElement).toBe(handle);
});
