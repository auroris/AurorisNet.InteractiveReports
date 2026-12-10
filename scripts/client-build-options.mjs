import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const generatedStyles = path.resolve("src/client/.generated/styles.js");

/** Builds the native CSS Modules class maps and their shadow stylesheet as one importable module. */
export async function bundleStyles(entryPoint) {
    const result = await build({
        entryPoints: [entryPoint], outdir: "out", bundle: true, format: "esm", target: "es2022",
        minify: true, metafile: true, write: false,
    });
    const js = result.outputFiles.find(file => file.path.endsWith(".js"));
    const css = result.outputFiles.find(file => file.path.endsWith(".css"));
    return {
        contents: js.text + "export const cssText = " + JSON.stringify(css.text) + ";\n",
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
