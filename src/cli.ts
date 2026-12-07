// Command-line entry: npm start [-- --config path]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startBridge } from "./server";

const i = process.argv.indexOf("--config");
const configFile = path.resolve(i > -1 ? process.argv[i + 1] : "config.json");
const uiFile = fileURLToPath(new URL("../ui/index.html", import.meta.url));

try {
  startBridge(configFile, uiFile);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
