import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { bundleStyles, clientBuildOptions } from "../../scripts/client-build-options.mjs";
import { supportedMessageKeys } from "../../src/client/core/localization.js";

test("browser bundles keep Preact private to widget entries", async t => {
    const { metafile, outputFiles } = await build({
        ...clientBuildOptions,
        write: false, metafile: true,
    });
    assert.ok(outputFiles.every(file => !file.path.endsWith(".css")), "each widget ships its own shadow stylesheet inside JS");
    for (const name of Object.keys(metafile.inputs))
        assert.doesNotMatch(name, /node_modules\/preact\/(debug|devtools)\//);
    const chart = Object.values(metafile.outputs).find(out => out.entryPoint === "src/client/ir-chart.js");
    for (const name of Object.keys(chart.inputs))
        assert.doesNotMatch(name, /node_modules\/preact\//);
    const viewer = outputFiles.find(file => path.basename(file.path) === "ir.js");
    t.diagnostic(`ir.js uses ${gzipSync(viewer.contents).length} gzip bytes`);
});

test("private classes with the same source name stay distinct across modules and shared CSS", async t => {
    const directory = await mkdtemp(path.join(tmpdir(), "ir-css-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const entry = path.join(directory, "styles.js");
    await Promise.all([
        writeFile(entry, 'import "./shared.css"; export { default as first } from "./first.module.css"; export { default as second } from "./second.module.css";'),
        writeFile(path.join(directory, "shared.css"), ".a, .entry { display: block }"),
        writeFile(path.join(directory, "first.module.css"), `
            .entry { display: flex }
            .empty {}
            .pair { composes: entry; composes: host from global; opacity: .5 }
            :global(.host) .entry:not(.empty) { content: ".first_entry"; background-image: url("https://example.test/.first_entry") }
        `),
        writeFile(path.join(directory, "second.module.css"), ".entry { display: grid }"),
    ]);
    const { contents } = await bundleStyles(entry);
    const { first, second, cssText } = await import("data:text/javascript;base64," + Buffer.from(contents).toString("base64"));
    assert.equal(new Set(["a", "entry", first.entry, second.entry]).size, 4);
    for (const name of [first.entry, second.entry, first.empty]) assert.match(name, /^ir-/);
    assert.ok(first.pair.split(" ").includes(first.entry));
    assert.ok(first.pair.split(" ").includes("host"));
    assert.ok(first.pair.split(" ").filter(token => token !== "host").every(token => token.startsWith("ir-")));
    assert.ok(cssText.includes(`.host .${first.entry}:not(.${first.empty})`));
    assert.ok(cssText.includes('content:".first_entry"'));
    assert.ok(cssText.includes("https://example.test/.first_entry"));
    assert.ok(cssText.includes(`.${first.entry}{display:flex}`));
    assert.ok(cssText.includes(`.${second.entry}{display:grid}`));
    assert.ok(cssText.includes(".a,.entry{display:block}"));
});

test("Preact components cannot insert HTML strings", async () => {
    const files = await readdir("src/client", { withFileTypes: true, recursive: true });
    for (const entry of files) {
        if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
        const file = path.join(entry.parentPath, entry.name);
        if (path.resolve(file) === path.resolve("src/client/core/preact-mount.js")) continue;
        const source = await readFile(file, "utf8");
        if (/\b(?:from\s*|import\s*\(?\s*)["']preact(?:\/[^"']*)?["']/.test(source))
            assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML/, file);
    }
});

test("every message key the client asks for by name is in the English catalog", async () => {
    // A key that is missing from every catalog is shown to the reader as the key itself.
    const catalog = new Set(supportedMessageKeys);
    const files = await readdir("src/client", { withFileTypes: true, recursive: true });
    const missing = [];
    let found = 0;
    for (const entry of files) {
        if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
        const file = path.join(entry.parentPath, entry.name);
        const source = await readFile(file, "utf8");
        // The arguments of t(...) and translate(...) up to the first nested call: the key, or both arms of a
        // conditional that chooses one.
        for (const [, call] of source.matchAll(/\b(?:t|translate)\(([^()]*)/g)) {
            for (const [, , key] of call.matchAll(/(["'])([a-z][A-Za-z]*\.[A-Za-z]+)\1/g)) {
                found++;
                if (!catalog.has(key)) missing.push(`${key} (${file})`);
            }
        }
    }
    assert.deepEqual(missing, []);
    assert.ok(found > 200, `the scan still recognizes the client's translation calls (${found} keys read)`);
});
