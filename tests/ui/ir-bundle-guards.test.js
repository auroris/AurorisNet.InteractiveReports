import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

// ir.js before Preact on 2026-12-09 was 73,541 gzip bytes.
const gzipBudget = 73_541 + 7_168;

test("browser bundles keep Preact private to widget entries and within the gzip budget", async () => {
    const { metafile, outputFiles } = await build({
        entryPoints: ["src/client/ir.js", "src/client/ir-admin.js", "src/client/ir-chart.js"],
        outdir: "src/InteractiveReport.Client.Json/Ui/dist",
        bundle: true, entryNames: "[name]", format: "esm", target: "es2022",
        loader: { ".css": "text" }, minify: true, sourcemap: true,
        write: false, metafile: true,
    });
    for (const name of Object.keys(metafile.inputs))
        assert.doesNotMatch(name, /node_modules\/preact\/(debug|devtools)\//);
    const chart = Object.values(metafile.outputs).find(out => out.entryPoint === "src/client/ir-chart.js");
    for (const name of Object.keys(chart.inputs))
        assert.doesNotMatch(name, /node_modules\/preact\//);
    const viewer = outputFiles.find(file => path.basename(file.path) === "ir.js");
    const size = gzipSync(viewer.contents).length;
    assert.ok(size <= gzipBudget, `ir.js uses ${size} gzip bytes; budget is ${gzipBudget}`);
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
