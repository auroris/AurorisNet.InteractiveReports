// Publish the same Core engine used by the server into the static demo's browser runtime.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = process.cwd();
const project = path.join(root, "samples", "BrowserDemo");
const demo = path.join(root, "demo");
const source = path.join(root, "src", "demo");
const client = path.join(root, "src", "InteractiveReport.Client.Json", "Ui", "dist");
const publishDir = path.join(project, "obj", "demo-publish");
const published = path.join(publishDir, "wwwroot", "_framework");

// A fresh publish directory keeps files with obsolete content hashes out of the site.
fs.rmSync(publishDir, { recursive: true, force: true });
execFileSync("dotnet", ["publish", "-c", "Release", "-o", publishDir, "--nologo", "-v:quiet"], { cwd: project, stdio: "inherit" });
fs.mkdirSync(demo, { recursive: true });
fs.rmSync(path.join(demo, "_framework"), { recursive: true, force: true });
fs.cpSync(published, path.join(demo, "_framework"), {
    recursive: true,
    // Static hosting negotiates compression. Publish one copy of each runtime asset.
    filter: filename => !/\.(br|gz|map|pdb)$/.test(filename),
});
for (const oldAsset of ["browser-server.js", "browser-server.js.map", "sql-wasm.js", "sql-wasm.wasm"])
    fs.rmSync(path.join(demo, oldAsset), { force: true });
for (const asset of ["index.html", "sample-data.js", "_headers", "404.html"])
    fs.copyFileSync(path.join(source, asset), path.join(demo, asset));
for (const asset of ["ir.js", "ir-chart.js", "help.en.html"])
    fs.copyFileSync(path.join(client, asset), path.join(demo, asset));
await build({
    entryPoints: [path.join(source, "transport.js")],
    outfile: path.join(demo, "demo-host.js"),
    bundle: true,
    external: ["./_framework/dotnet.js"],
    format: "esm",
    target: "es2022",
    minify: true,
});
console.log("Built the static WebAssembly demo in demo/");
