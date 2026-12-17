#!/usr/bin/env node
// automax: picks the tests scripts/automax-test.sh runs. Reads the files the fork changed since its base tag
// (argv[2], one per line on stdin), prints test files: changed tests, tests next to changed sources, and tests that
// import a changed server/shared source by relative path. Upstream files only; nothing here is shipped.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const root = process.cwd();
const changed = readFileSync(0, "utf8").split("\n").map(s => s.trim()).filter(Boolean);
const isTest = f => /\.test\.tsx?$/.test(f);
const isSource = f => /\.(ts|tsx)$/.test(f) && !isTest(f) && !f.endsWith(".d.ts");
const out = new Set();
const why = new Map();
const add = (f, reason) => { if (existsSync(join(root, f))) { out.add(f); if (!why.has(f)) why.set(f, reason); } };

for (const f of changed.filter(isTest)) add(f, "changed");
const sources = changed.filter(isSource);
const sourceSet = new Set(sources.map(f => f.replace(/\.tsx?$/, "")));
for (const f of sources) {
  const stem = f.replace(/\.tsx?$/, "");
  for (const ext of [".test.ts", ".test.tsx"]) add(stem + ext, `next to ${f}`);
  const d = dirname(f), b = stem.slice(d.length + 1);
  for (const sub of ["__tests__"]) for (const ext of [".test.ts", ".test.tsx"]) add(join(d, sub, b + ext), `next to ${f}`);
}

// Tests importing a changed server/ or packages/ source by relative path.
const walk = (dir, acc = []) => {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === "dist" || e.startsWith(".")) continue;
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc); else if (isTest(p)) acc.push(relative(root, p));
  }
  return acc;
};
const importRe = /(?:from\s+|import\s*\(\s*|vi\.mock\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g;
const backendSources = new Set([...sourceSet].filter(s => s.startsWith("server/") || s.startsWith("packages/")));
if (backendSources.size && !process.argv.includes("--no-importers")) {
  for (const t of [...walk(join(root, "server/src")), ...walk(join(root, "packages"))]) {
    const text = readFileSync(join(root, t), "utf8");
    for (const m of text.matchAll(importRe)) {
      const target = normalize(join(dirname(t), m[1])).replace(/\.(js|ts|tsx|mjs)$/, "");
      const hit = backendSources.has(target) ? target : backendSources.has(join(target, "index")) ? join(target, "index") : null;
      if (hit) { add(t, `imports ${hit}`); break; }
    }
  }
}
const verbose = process.argv.includes("--why");
for (const f of [...out].sort()) console.log(verbose ? `${f}\t${why.get(f)}` : f);
