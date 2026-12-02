#!/usr/bin/env node
// Copyright © 2026 Vant <sl_kevln@163.com>
/**
 * pack:guard — 发布内容护栏。
 *
 * 步骤：npm pack --dry-run --json（身份/文件清单）→ 真实 npm pack → tar 解列复核，
 * 断言：包身份与版本符合 package.json、必需文件齐全、禁止内容（src/tests/scripts/
 * 配置/源码/压缩包）不出现、仅携带锁文件标记的依赖、五个官方依赖精确固定、engines.node >= 20。
 * 任何断言失败 → 非零退出。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8"));
const EXPECTED_NAME = "@kevlns/v-cli";
const EXPECTED_VERSION = PKG.version;
const REQUIRED_FILES = [
  "dist/cli.mjs",
  "dist/sdk.mjs",
  "dist/sdk.d.ts",
  "AGENTS.md",
  "schemas/v-cli-plugin.schema.json",
  "skills/v-cli/SKILL.md",
  "README.md",
  "docs/registration-execution.md",
  "docs/execution-identities.md",
  "docs/provider-protocols.md",
  "docs/provider-development.md",
  "LICENSE",
  "package.json",
  "node_modules/@kevlns/u-cli-mod/package.json",
  "node_modules/@kevlns/u-cli-mod/dist/cli.js",
  "node_modules/@kevlns/u-cli-mod/v-cli.plugin.json",
];
const FORBIDDEN_PREFIXES = [
  "src/",
  "tests/",
  "scripts/",
  "tsup.config",
  "vitest.config",
  "tsconfig.json",
];

function unexpectedFile(file, lockPackages) {
  if (file.startsWith("node_modules/")) {
    const parent = file.lastIndexOf("node_modules/") + "node_modules/".length;
    const [pkg] = file.slice(parent).match(/^(?:@[^/]+\/)?[^/]+/) ?? [];
    return !pkg || !lockPackages[file.slice(0, parent) + pkg]?.inBundle;
  }
  return file.endsWith(".tgz") || FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix));
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

/** 跨平台 npm 解析：优先 npm_execpath（npm run 环境），回退 npm-cli.js，最后裸命令 */
function npmExec() {
  if (process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
    return { cmd: process.execPath, args: [process.env.npm_execpath] };
  }
  const fallback = path.join(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  if (fs.existsSync(fallback)) {
    return { cmd: process.execPath, args: [fallback] };
  }
  return { cmd: npmCmd, args: [] };
}

function npmExecFile(args, options) {
  const npm = npmExec();
  return execFileSync(npm.cmd, [...npm.args, ...args], options);
}

export function runPackGuard({ cwd = ROOT, keepTarball = false } = {}) {
  const errors = [];
  let tgzPath = null;
  let tarEntries = [];
  try {
    const lockPackages = JSON.parse(fs.readFileSync(path.join(cwd, "package-lock.json"), "utf8")).packages;
    // 1) dry-run 身份 + 文件清单（--ignore-scripts：dist 已由 npm run build 产出，避免测试期重建竞态）
    const dryOut = npmExecFile(["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd,
      encoding: "utf-8",
    });
    const dryInfo = JSON.parse(dryOut)[0];
    if (dryInfo.name !== EXPECTED_NAME) {
      errors.push(`pack 身份 name 错误: ${dryInfo.name}（期望 ${EXPECTED_NAME}）`);
    }
    if (dryInfo.version !== EXPECTED_VERSION) {
      errors.push(`pack 身份 version 错误: ${dryInfo.version}（期望 ${EXPECTED_VERSION}）`);
    }
    const dryPaths = dryInfo.files.map((f) => f.path);
    for (const required of REQUIRED_FILES) {
      if (!dryPaths.includes(required)) {
        errors.push(`dry-run 缺少必需文件: ${required}`);
      }
    }
    const unexpectedDry = dryPaths.find((file) => unexpectedFile(file, lockPackages));
    if (unexpectedDry) errors.push(`dry-run 出现禁止内容: ${unexpectedDry}`);

    // 2) 真实 pack（--ignore-scripts 同上；发布时 prepack 构建由 npm publish 保证）
    const packOut = npmExecFile(["pack", "--json", "--ignore-scripts"], { cwd, encoding: "utf-8" });
    const packed = JSON.parse(packOut)[0];
    const filename = packed.filename;
    const expectedTarball = `kevlns-v-cli-${EXPECTED_VERSION}.tgz`;
    if (filename !== expectedTarball) {
      errors.push(`tar 包名错误: ${filename}（期望 ${expectedTarball}）`);
    }
    tgzPath = path.join(cwd, filename);

    // 3) tar 解列复核（相对路径：Windows bsdtar 会把盘符冒号当远程主机）
    const tarRel = path.relative(cwd, tgzPath);
    const tar = spawnSync("tar", ["-tf", tarRel], { cwd, encoding: "utf-8" });
    if (tar.status !== 0) {
      errors.push(`tar -tf 失败: ${tar.stderr || tar.error?.message || "未知"}`);
    } else {
      const entries = tar.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
      tarEntries = entries;
      for (const required of REQUIRED_FILES) {
        if (!entries.includes(`package/${required}`)) {
          errors.push(`tar 中缺少必需文件: ${required}`);
        }
      }
      const unexpectedTar = entries.find((entry) => !entry.startsWith("package/") || unexpectedFile(entry.slice(8), lockPackages));
      if (unexpectedTar) errors.push(`tar 中出现禁止内容: ${unexpectedTar}`);
    }

    // 4) 包内 package.json 复核（依赖精确固定 + engines + SDK exports）
    const pkgOut = spawnSync("tar", ["-xOf", tarRel, "package/package.json"], { cwd, encoding: "utf-8" });
    if (pkgOut.status !== 0) {
      errors.push(`tar -xOf package/package.json 失败: ${pkgOut.stderr || "未知"}`);
    } else {
      const inner = JSON.parse(pkgOut.stdout);
      const unityName = "@kevlns/u-cli-mod";
      const bundledUnity = JSON.parse(execFileSync("tar", ["-xOf", tarRel, `package/node_modules/${unityName}/package.json`], { cwd, encoding: "utf8" }));
      if (!inner.bundleDependencies?.includes(unityName) || bundledUnity.name !== unityName || bundledUnity.version !== inner.dependencies[unityName]) {
        errors.push(`包内 Unity 工具与声明不一致: ${bundledUnity.name}@${bundledUnity.version}`);
      }
      const officialPackages = [
        "@kevlns/art-workshop", "@kevlns/ship-cli", "@kevlns/figma-to-uprefab",
        "@kevlns/xlmerge", "@kevlns/u-cli-mod",
      ];
      for (const dep of officialPackages) {
        const expect = PKG.dependencies?.[dep];
        if (!/^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i.test(expect ?? "") || inner.dependencies?.[dep] !== expect) {
          errors.push(
            `包内 dependencies.${dep} = ${JSON.stringify(inner.dependencies?.[dep])}（期望精确 ${expect}）`,
          );
        }
      }
      if (typeof inner.engines?.node !== "string" || !inner.engines.node.includes(">=20")) {
        errors.push(`包内 engines.node = ${JSON.stringify(inner.engines?.node)}（期望包含 >=20）`);
      }
      // SDK 出口：exports["."] 必须是 types + import，且目标文件真实在包内
      const rootExport = inner.exports?.["."];
      const exportTypes = typeof rootExport === "object" ? rootExport?.types : undefined;
      const exportImport = typeof rootExport === "object" ? rootExport?.import : undefined;
      if (exportTypes !== "./dist/sdk.d.ts" || exportImport !== "./dist/sdk.mjs") {
        errors.push(
          `包内 exports["."] = ${JSON.stringify(rootExport)}（期望 { types: "./dist/sdk.d.ts", import: "./dist/sdk.mjs" }）`,
        );
      } else {
        for (const rel of [exportTypes, exportImport]) {
          if (!tarEntries.includes(`package/${rel.replace(/^\.\//, "")}`)) {
            errors.push(`包内 exports["."] 指向的文件不在 tar 中: ${rel}`);
          }
        }
      }
      if (inner.types !== "./dist/sdk.d.ts") {
        errors.push(`包内 types = ${JSON.stringify(inner.types)}（期望 ./dist/sdk.d.ts）`);
      }
      if (inner.name !== EXPECTED_NAME || inner.version !== EXPECTED_VERSION) {
        errors.push(`包内 package.json 身份错误: ${inner.name}@${inner.version}`);
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    if (tgzPath && !keepTarball) {
      try {
        fs.unlinkSync(tgzPath);
      } catch {
        // 清理失败不掩盖主结论
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// CLI 入口
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = runPackGuard();
  if (result.ok) {
    console.log(`pack:guard OK — ${EXPECTED_NAME}@${EXPECTED_VERSION} 内容符合发布护栏`);
    process.exit(0);
  }
  console.error("pack:guard 失败:");
  for (const e of result.errors) console.error(`  - ${e}`);
  process.exit(1);
}
