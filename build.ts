import { mkdirSync } from "node:fs";
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin";
import { version as packageVersion } from "./package.json";

const all = ["bun-windows-x64", "bun-darwin-arm64", "bun-darwin-x64", "bun-linux-x64"] as const;
type Target = (typeof all)[number];

const asked = process.argv.slice(2);
for (const t of asked) {
  if (!all.includes(t as Target)) throw new Error(`unknown target ${t}, pick from: ${all.join(" ")}`);
}
const targets = (asked.length ? asked : all) as Target[];
const version = process.env.KEYSMITH_VERSION?.replace(/^v/, "") || packageVersion;

mkdirSync("dist", { recursive: true });
for (const target of targets) {
  const name = `keysmith-${target.slice(4)}${target.includes("windows") ? ".exe" : ""}`;
  const result = await Bun.build({
    entrypoints: ["./src/main.tsx"],
    plugins: [createSolidTransformPlugin()],
    define: {
      "process.env.OPENTUI_LIBC": JSON.stringify("glibc"),
      "process.env.KEYSMITH_VERSION": JSON.stringify(version),
    },
    compile: {
      target,
      outfile: `dist/${name}`,
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: false,
      autoloadPackageJson: false,
      ...(target.includes("windows") && { windows: { icon: "assets/keysmith.ico", title: "keysmith" } }),
    },
    minify: true,
  });
  if (!result.success) throw new AggregateError(result.logs, `build failed: ${target}`);
  console.log(`built dist/${name}`);
}
