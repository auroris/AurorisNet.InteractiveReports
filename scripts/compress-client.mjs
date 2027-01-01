// Writes Brotli and gzip copies of the packaged scripts and help pages beside them in Ui/dist. The server
// picks one by the browser's Accept-Encoding, so a site that compresses nothing itself still sends the report
// in a quarter of its size. Node.js brings both compressors.
//
//   node scripts/compress-client.mjs
//
// A copy is only as good as the file it was made from, so every script that writes to Ui/dist first removes the
// copies there, and `npm run build` makes new ones last. Source maps stay as they are: only developer tools ask
// for them.

import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const assets = path.resolve("src/InteractiveReport.Client.Json/Ui/dist");

/** Lists the asset folder, which a fresh checkout does not have yet. */
async function files(directory) {
    try { return await readdir(directory); } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
}

/** Removes the compressed copies, so that none outlives a change of its original. */
export async function removeCompressed(directory = assets) {
    for (const name of await files(directory))
        if (/\.(br|gz)$/.test(name)) await rm(path.join(directory, name));
}

/** Compresses every script and page, keeping only a copy that is smaller than its original. */
export async function compressAssets(directory = assets) {
    await removeCompressed(directory);
    for (const name of (await files(directory)).filter(name => /\.(js|html)$/.test(name))) {
        const content = await readFile(path.join(directory, name));
        const copies = {
            br: await promisify(brotliCompress)(content, { params: {
                [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
                [constants.BROTLI_PARAM_SIZE_HINT]: content.length,
            } }),
            gz: await promisify(gzip)(content, { level: constants.Z_BEST_COMPRESSION }),
        };
        for (const [extension, copy] of Object.entries(copies))
            if (copy.length < content.length) await writeFile(path.join(directory, `${name}.${extension}`), copy);
        console.log(`${name}: ${content.length} bytes, ${copies.br.length} with Brotli, ${copies.gz.length} with gzip`);
    }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await compressAssets();
