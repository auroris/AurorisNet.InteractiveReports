import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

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
        setup(build) {
            build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
                const css = await transform(await readFile(path, "utf8"), {
                    loader: "css", minify: true, sourcefile: path,
                });
                return { contents: css.code, loader: "text", warnings: css.warnings, watchFiles: [path] };
            });
        },
    }],
};
