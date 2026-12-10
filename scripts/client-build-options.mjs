import { mkdir, writeFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import path from "node:path";
import { build, transform } from "esbuild";

const generatedStyles = path.resolve("src/client/.generated/styles.js");

/** Namespaces only the class selectors esbuild marks as renamed symbols in its CSS source map. */
function reserveClassNames(css, sourceMap, names) {
    // Match emitted CSS identifiers, including escaped punctuation and code points.
    const selector = /\.((?:[-\w\u0080-\uFFFF]|\\(?:[\da-fA-F]{1,6}\s?|.))+)/g;
    return css.split("\n").map((line, index) => line.replace(selector, (token, name, offset) => {
        const location = sourceMap.findEntry(index, offset + 1);
        if (!location.name || location.generatedLine !== index || location.generatedColumn !== offset + 1) return token;
        const decoded = name.replace(/\\(?:([\da-fA-F]{1,6})\s?|(.))/g,
            (_, hex, char) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char);
        names.add(decoded);
        return ".ir-local-" + name;
    })).join("\n");
}

/** Builds the native CSS Modules class maps and their shadow stylesheet as one importable module. */
export async function bundleStyles(entryPoint) {
    const result = await build({
        entryPoints: [entryPoint], outdir: "out", bundle: true, format: "esm", target: "es2022",
        // Retain empty selectors and qualified local names for the source-map pass.
        minifyWhitespace: true, sourcemap: "external", metafile: true, write: false,
    });
    const js = result.outputFiles.find(file => file.path.endsWith(".js"));
    const css = result.outputFiles.find(file => file.path.endsWith(".css"));
    const map = result.outputFiles.find(file => file.path === css.path + ".map");
    const names = new Set();
    const reserved = reserveClassNames(css.text, new SourceMap(JSON.parse(map.text)), names);
    const minified = await transform(reserved, { loader: "css", minify: true, target: "es2022" });
    const modules = await import("data:text/javascript;base64," + Buffer.from(js.contents).toString("base64"));
    const exports = Object.entries(modules).map(([name, classes]) => {
        const pairs = Object.entries(classes).map(([key, tokens]) => [key, tokens.split(" ")
            .map(token => names.has(token) ? "ir-local-" + token : token).join(" ")]);
        return `export const ${name} = ${JSON.stringify(Object.fromEntries(pairs))};`;
    });
    exports.push("export const cssText = " + JSON.stringify(minified.code) + ";");
    return {
        contents: exports.join("\n"),
        watchFiles: Object.keys(result.metafile.inputs).map(input => path.resolve(input)),
    };
}

/** Shared by the release build, watch mode and bundle tests. */
export const clientBuildOptions = {
    entryPoints: [
        "src/client/ir.js",
        "src/client/ir-admin.js",
        "src/client/ir-chart.js",
    ],
    outdir: "src/InteractiveReport.Client.Json/Ui/dist",
    bundle: true,
    entryNames: "[name]",
    format: "esm",
    target: "es2022",
    minify: true,
    sourcemap: true,
    plugins: [{
        name: "embedded-css",
        setup(client) {
            client.onResolve({ filter: /\/\.generated\/styles\.js$/ }, () => ({
                path: "styles.js", namespace: "embedded-css",
            }));
            client.onLoad({ filter: /.*/, namespace: "embedded-css" }, async () => {
                const styles = await bundleStyles("src/client/styles.js");
                if (client.initialOptions.write !== false) {
                    // Direct Node imports use the same class map as the packaged browser asset.
                    await mkdir(path.dirname(generatedStyles), { recursive: true });
                    await writeFile(generatedStyles, styles.contents);
                }
                return { ...styles, loader: "js" };
            });
        },
    }],
};
