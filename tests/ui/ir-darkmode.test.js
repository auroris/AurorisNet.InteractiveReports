import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Window } from "happy-dom";
import { readTheme } from "../../src/client/chart/theme.js";

const window = new Window({ url: "https://host.example/dashboard" });
Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

// Import the built client bundles (which bundle ir.css via esbuild)
await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir-admin.js");

const irCssPath = path.resolve("src/client/ir.css");
const irCss = fs.readFileSync(irCssPath, "utf8");

// The rules of a stylesheet with comments removed. A rule nested in @media is read by its own selector.
const cssRules = css => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim().replace(/\s+/g, " "), body }));
const tokensOf = body => new Map([...body.matchAll(/(--ir-[\w-]+)\s*:\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
// The four blocks that give the theme tokens their values.
const themeSelectors = {
    defaults: selector => selector === ":host",
    dark: selector => selector.startsWith(":is(") && selector.includes(':host([theme="dark"])'),
    systemDark: selector => selector.startsWith(":host(:not("),
    light: selector => selector.startsWith(":is(") && selector.includes(':host([theme="light"])'),
};
const themeBlock = name => {
    const found = cssRules(irCss).filter(rule => themeSelectors[name](rule.selector));
    assert.equal(found.length, 1, `ir.css has one ${name} theme block`);
    return { scheme: /color-scheme:\s*(\w+)/.exec(found[0].body)?.[1], tokens: tokensOf(found[0].body) };
};
const sortedTokens = tokens => [...tokens].sort(([left], [right]) => left < right ? -1 : 1);

test("ir.css offers every documented way to select a theme", () => {
    // Explicit dark mode triggers on the host
    assert.match(irCss, /:host\(\[theme="dark"\]\)/);
    assert.match(irCss, /:host\(\[data-theme="dark"\]\)/);
    assert.match(irCss, /:host\(\.dark\)/);
    assert.match(irCss, /:host\(\[dark\]\)/);

    // Ancestor / framework context dark mode
    assert.match(irCss, /:host-context\(\[data-theme="dark"\]\)/);
    assert.match(irCss, /:host-context\(\[data-bs-theme="dark"\]\)/);
    assert.match(irCss, /:host-context\(\.dark\)/);

    // System preference media query
    assert.match(irCss, /@media\s*\(prefers-color-scheme:\s*dark\)/);

    // Explicit light mode overrides
    assert.match(irCss, /:host\(\[theme="light"\]\)/);
    assert.match(irCss, /:host-context\(\[data-theme="light"\]\)/);

    // Forgiving selector list (:is) so Firefox and Safari do not drop the rule due to :host-context
    assert.match(irCss, /:is\([\s\S]*:host\(\[theme="dark"\]\)[\s\S]*:host-context\(/);
});

test("the explicit dark, system dark and explicit light blocks declare the same tokens", () => {
    const defaults = themeBlock("defaults"), dark = themeBlock("dark");
    const systemDark = themeBlock("systemDark"), light = themeBlock("light");

    assert.deepEqual([defaults.scheme, dark.scheme, systemDark.scheme, light.scheme], ["light", "dark", "dark", "light"]);
    assert.ok(dark.tokens.size >= 50, `the dark block was read (${dark.tokens.size} tokens)`);
    // A token added to one dark block and forgotten in the other gives the two ways into dark mode different colours.
    assert.deepEqual(sortedTokens(systemDark.tokens), sortedTokens(dark.tokens),
        "the system preference shows the same dark theme as an explicit one");
    // A token missing here stays dark when a page asks for light under a dark system preference.
    assert.deepEqual(
        sortedTokens(light.tokens),
        sortedTokens(new Map([...dark.tokens.keys()].map(name => [name, defaults.tokens.get(name)]))),
        "an explicit light theme puts every token the dark theme changes back to its default");
});

test("component rules take their colours from theme tokens", () => {
    const colour = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\)/g;
    const themed = selector => Object.values(themeSelectors).some(matches => matches(selector));
    const literalColours = css => cssRules(css).filter(rule => !themed(rule.selector))
        .flatMap(rule => [...rule.body.matchAll(colour)].map(([literal]) => `${rule.selector} ${literal}`));

    // A colour written into a rule does not follow the theme. White text on the accent and danger fills is the
    // exception: both fills stay dark enough for it in either theme.
    assert.deepEqual(literalColours(irCss), [".ir-btn-primary #fff", ".ir-btn-danger #fff", ".ir-createbtn:hover #fff"]);

    const modules = fs.readdirSync("src/client", { recursive: true }).filter(name => name.endsWith(".module.css"));
    assert.ok(modules.length >= 12, `the component stylesheets were found (${modules.length})`);
    for (const name of modules)
        assert.deepEqual(literalColours(fs.readFileSync(path.join("src/client", name), "utf8")), [], name);
});

// WCAG relative luminance and contrast of two opaque #rrggbb colours.
const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const luminance = rgb => {
    const [r, g, b] = rgb.map(value => value / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (left, right) => {
    const [light, dark] = [luminance(left), luminance(right)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
};

test("filled buttons and control borders have the contrast WCAG asks for, in both themes", () => {
    for (const fill of ["accent", "danger"])
        assert.match(irCss, new RegExp(`background: color-mix\\(in srgb, var\\(--ir-${fill}\\), black var\\(--ir-btn-shade\\)\\)`));
    for (const name of ["defaults", "dark"]) {
        const tokens = themeBlock(name).tokens;
        const colour = token => channels(tokens.get(token));
        const shade = 1 - parseFloat(tokens.get("--ir-btn-shade")) / 100;
        const white = [255, 255, 255];
        for (const [what, fill] of Object.entries({
            "the primary button": colour("--ir-accent").map(value => value * shade),
            "the primary button under the pointer": colour("--ir-btn-primary-hover"),
            "the danger button": colour("--ir-danger").map(value => value * shade),
            "the danger button under the pointer": colour("--ir-btn-danger-hover"),
        })) assert.ok(contrast(white, fill) >= 4.5, `${name}: white on ${what} is ${contrast(white, fill).toFixed(2)}:1`);
        for (const surface of ["--ir-bg", "--ir-bg-soft", "--ir-btn-hover"]) {
            const found = contrast(colour("--ir-control-border"), colour(surface));
            assert.ok(found >= 3, `${name}: a control's border on ${surface} is ${found.toFixed(2)}:1`);
        }
    }
});

test("InteractiveReportElement supports the theme attribute and property", () => {
    const ir = window.document.createElement("interactive-report");
    assert.equal(ir.theme, null);

    ir.theme = "dark";
    assert.equal(ir.getAttribute("theme"), "dark");
    assert.equal(ir.theme, "dark");

    ir.setAttribute("theme", "light");
    assert.equal(ir.theme, "light");

    ir.theme = null;
    assert.equal(ir.hasAttribute("theme"), false);
    assert.equal(ir.theme, null);
});

test("InteractiveReportAdminElement supports the theme attribute and property", () => {
    const admin = window.document.createElement("interactive-report-admin");
    assert.equal(admin.theme, null);

    admin.theme = "dark";
    assert.equal(admin.getAttribute("theme"), "dark");
    assert.equal(admin.theme, "dark");

    admin.theme = null;
    assert.equal(admin.hasAttribute("theme"), false);
});

// readTheme asks the browser for each token; here the browser answers from a map.
function themeWith(tokens) {
    const original = globalThis.getComputedStyle;
    globalThis.getComputedStyle = () => ({ getPropertyValue: name => tokens[name] ?? "" });
    try {
        return readTheme(window.document.createElement("canvas"));
    } finally {
        globalThis.getComputedStyle = original;
    }
}

test("readTheme takes the element's tokens, trims them, and uses the default for one that is missing", () => {
    const theme = themeWith({
        "--ir-chart-1": " #3898ec ",
        "--ir-chart-2": "#f07d4f",
        "--ir-chart-3": "",
        "--ir-chart-grid": "#2c323a",
        "--ir-chart-text": "#9aa4af",
        "--ir-bg": "\n    #1e2227",
    });
    assert.deepEqual(theme.palette.slice(0, 4), ["#3898ec", "#f07d4f", "#1baf7a", "#eda100"],
        "a token the page left empty takes the light default, as does one it never set");
    assert.equal(theme.grid, "#2c323a");
    assert.equal(theme.text, "#9aa4af");
    assert.equal(theme.surface, "#1e2227");
    assert.deepEqual(theme.font, { family: 'system-ui, -apple-system, "Segoe UI", sans-serif', size: 12 });
});

test("the chart's fallback theme is the light theme ir.css declares", () => {
    // A chart drawn where computed styles are unavailable (print, a headless render) must match the stylesheet.
    const defaults = themeBlock("defaults").tokens;
    const declared = name => {
        const value = defaults.get(name);
        const reference = /^var\((--ir-[\w-]+)\)$/.exec(value)?.[1];
        return reference ? defaults.get(reference) : value;
    };
    const theme = themeWith({});
    assert.deepEqual(theme.palette, [1, 2, 3, 4, 5, 6, 7, 8].map(slot => declared(`--ir-chart-${slot}`)));
    assert.equal(theme.grid, declared("--ir-chart-grid"));
    assert.equal(theme.text, declared("--ir-chart-text"));
    assert.equal(theme.surface, declared("--ir-bg"));
    assert.equal(theme.font.family, declared("--ir-font"));
});
