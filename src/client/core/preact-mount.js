import { h, render } from "preact";
import { useErrorBoundary } from "preact/hooks";
import { ICONS } from "./dom.js";

const rootsByOwner = new WeakMap();

/** Reports component errors through the owning widget's existing error region. */
function ErrorBoundary({ w, children }) {
    const [error] = useErrorBoundary(err => w.showError(err));
    return error ? null : children;
}

/** Renders or updates a tree in a shadow-root container and returns its cleanup function. */
export function mount(w, container, vnode) {
    if (!(container.getRootNode() instanceof ShadowRoot))
        throw new Error("Preact requires a container inside a shadow root.");
    let roots = rootsByOwner.get(w);
    if (!roots) {
        roots = new Set();
        rootsByOwner.set(w, roots);
    }
    roots.add(container);
    render(h(ErrorBoundary, { w }, vnode), container);
    return () => {
        if (roots.delete(container)) render(null, container);
    };
}

/** Releases the widget's trees contained in a closing dialog. */
export function unmountWithin(w, node) {
    const roots = rootsByOwner.get(w);
    if (!roots) return;
    for (const container of roots) {
        if (node.contains(container)) {
            roots.delete(container);
            render(null, container);
        }
    }
}

/** Releases all trees owned by a widget, including effects in detached containers. */
export function unmountAll(w) {
    const roots = rootsByOwner.get(w);
    if (!roots) return;
    rootsByOwner.delete(w);
    for (const container of roots) {
        roots.delete(container);
        render(null, container);
    }
}

/** Renders only bundled, decorative SVG markup. */
export function Icon({ name }) {
    return h("span", {
        class: "ir-icon", "aria-hidden": "true",
        dangerouslySetInnerHTML: { __html: Object.hasOwn(ICONS, name) ? ICONS[name] : "" },
    });
}
