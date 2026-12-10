// Browser build entrypoint: bundles the viewer, administration, and optional chart entries with
// identical ESM and asset-loading rules. A one-shot build serves packaging and CI; watch mode
// keeps shared esbuild contexts alive and disposes all of them during shutdown.

import { build, context } from "esbuild";
import { clientBuildOptions } from "./client-build-options.mjs";

const options = { ...clientBuildOptions, logLevel: "info" };

if (process.argv.includes("--watch")) {
    const buildContext = await context(options);
    await buildContext.watch();
    console.log("Watching InteractiveReport client sources…");
} else {
    await build(options);
}
