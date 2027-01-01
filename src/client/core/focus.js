// Keyboard focus after a control removes or disables itself. The browser then moves focus to the
// page's body, which sends a keyboard user back to the top of the page.

/**
 * Moves focus to the first usable candidate, but only when it is lost. A person who has moved on to
 * another control, in the widget or in the host page, while the server answered is left alone.
 *
 * @param {ShadowRoot} root - The widget's shadow root.
 * @param {...(Element|null|undefined)} candidates - The controls to try, in order of preference.
 * @returns {void} No value.
 *
 * Side effects: focuses the first candidate that is connected, enabled and shown.
 */
export function recoverFocus(root, ...candidates) {
    const active = root.activeElement;
    // A button that disables itself can stay the active element until the browser's next rendering.
    if (active && !active.disabled) return;
    const pageActive = root.ownerDocument.activeElement;
    if (!active && pageActive && pageActive !== root.ownerDocument.body) return;
    candidates.find(node => node?.isConnected && !node.disabled && !node.closest("[hidden]"))?.focus();
}
