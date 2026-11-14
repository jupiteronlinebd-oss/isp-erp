import { cp, mkdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const source = resolve(root, "apps/mobile/dist");
const destination = resolve(root, "build/client/mobile-app");
const sourceInfo = await stat(source).catch(() => null);
if (!sourceInfo?.isDirectory()) throw new Error("Expo web export is missing. Run the mobile web export before packaging.");
await mkdir(resolve(root, "build/client"), { recursive: true });
await rm(destination, { recursive: true, force: true });
await cp(source, destination, { recursive: true });
console.log(`Packaged mobile PWA at ${destination}`);
