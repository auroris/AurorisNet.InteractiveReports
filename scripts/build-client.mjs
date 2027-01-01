// Browser build entrypoint: bundles the viewer, administration, and optional chart entries with
// identical ESM and asset-loading rules. A one-shot build serves packaging and CI; watch mode
// keeps shared esbuild contexts alive and disposes all of them during shutdown.

import { build, context } from "esbuild";
import { clientBuildOptions } from "./client-build-options.mjs";
import { removeCompressed } from "./compress-client.mjs";

const options = { ...clientBuildOptions, logLevel: "info" };

// The compressed copies of the last build would be served in place of the new bundles.
await removeCompressed();

if (process.argv.includes("--watch")) {
    const buildContext = await context(options);
    await buildContext.watch();
    console.log("Watching InteractiveReport client sources…");
} else {
    await build(options);
}
