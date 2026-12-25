// Copies a package and its dependency closure from a pnpm node_modules layout into a flat
// node_modules directory (dereferencing symlinks), for the offline release bundle.
import { existsSync, mkdirSync, realpathSync, cpSync, readFileSync } from "node:fs";
import path from "node:path";

export function copyClosure(entryPackageDir, destNodeModules, copied = new Set()) {
  const real = realpathSync(entryPackageDir);
  if (copied.has(real)) return copied;
  copied.add(real);
  const pkg = JSON.parse(readFileSync(path.join(real, "package.json"), "utf8"));
  const dest = path.join(destNodeModules, pkg.name);
  mkdirSync(path.dirname(dest), { recursive: true });
  if (!existsSync(dest)) cpSync(real, dest, { recursive: true, dereference: true });
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}) };
  // pnpm: dependencies are siblings in <store>/<pkg>/node_modules
  const siblingRoot = path.dirname(real.endsWith(pkg.name) ? real : real);
  for (const dep of Object.keys(deps)) {
    const candidates = [path.join(siblingRoot, dep), path.join(real, "node_modules", dep)];
    const found = candidates.find((c) => existsSync(c));
    if (!found) continue; // optional / platform package for another OS
    copyClosure(found, destNodeModules, copied);
  }
  return copied;
}
