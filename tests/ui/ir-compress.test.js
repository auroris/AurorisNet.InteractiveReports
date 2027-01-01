// The compressed copies that the packaged server hands out: each one unpacks to its original, and none
// outlives a change of it.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { compressAssets, removeCompressed } from "../../scripts/compress-client.mjs";

test("scripts and help pages get Brotli and gzip copies that unpack to the original", async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "ir-compress-"));
    t.after(() => rm(directory, { recursive: true }));
    t.mock.method(console, "log", () => {});
    const script = "export const text = 'École';\n".repeat(200);
    await writeFile(path.join(directory, "ir.js"), script);
    await writeFile(path.join(directory, "help.fr-CA.html"), `<p>${"Aide. ".repeat(200)}</p>`);
    await writeFile(path.join(directory, "ir.js.map"), "{}".repeat(200));
    // Nothing is smaller than this, so a copy would only cost the browser time.
    await writeFile(path.join(directory, "tiny.js"), "0");
    await writeFile(path.join(directory, "gone.js.br"), "a copy whose original is gone");

    await compressAssets(directory);

    assert.deepEqual((await readdir(directory)).sort(), [
        "help.fr-CA.html", "help.fr-CA.html.br", "help.fr-CA.html.gz",
        "ir.js", "ir.js.br", "ir.js.gz", "ir.js.map", "tiny.js",
    ]);
    assert.equal(brotliDecompressSync(await readFile(path.join(directory, "ir.js.br"))).toString(), script);
    assert.equal(gunzipSync(await readFile(path.join(directory, "ir.js.gz"))).toString(), script);

    await removeCompressed(directory);
    assert.deepEqual((await readdir(directory)).sort(), ["help.fr-CA.html", "ir.js", "ir.js.map", "tiny.js"]);
    await removeCompressed(path.join(directory, "missing"));
});
