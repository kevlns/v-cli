#!/usr/bin/env node
// Copyright © 2026 Vant <sl_kevln@163.com>
/**
 * test:package — 发布后安装冒烟测试（真实 npm 全局安装）。
 *
 * 流程：npm pack 生成 tgz → 在隔离临时 prefix 中做一次真实 `npm install --global`，
 * 官方依赖 xlmerge / u-cli-mod / figma-to-uprefab / ship-cli / art-workshop 由 registry
 * 正常解析安装 → 通过 npm 生成的 bin wrapper（非直接运行 dist/cli.mjs）执行 CLI，断言：
 *   - `--version` 与 package.json 一致；
 *   - `plugin list --json` 报告 xlmerge available；Unity 在 Windows 和 macOS 为 available、
 *     Windows 和 macOS 提供 Unity 和 Figma 路由，其他平台报告 platform-mismatch；
 *   - `agent index --json` / `agent describe --json` 暴露官方清单全量元数据
 *     （arguments/options/output/exitCodes/safety）；
 *   - `agent docs` 逐字节输出安装包内 SKILL.md，`agent docs --json` 给出
 *     package/version/sha256/content 且哈希自洽（test:package 的 docs 断言）；
 *   - `--help` / `agent --help` / `agent init --help` 中可发现 AI Agent 快速开始
 *     与推荐顺序（help 是 agent 的发现入口）；
 *   - `v-cli xlmerge --help` 路由成功且输出确属 xlmerge；
 *   - Windows 和 macOS 上 `v-cli unity --version` 成功，其他平台 断言 fail-closed 平台不匹配。
 *
 * 隔离：V_CLI_HOME 指向临时目录、cwd 为独立空工作目录、显式移除
 * V_CLI_PLUGIN_RESOLVE_FROM。不使用 shell 拼接（execFileSync/spawnSync 显式参数数组，
 * win32 的 .cmd shim 经 cmd.exe /d /s /c + windowsVerbatimArguments 启动，参数为固定
 * 静态词元）。tgz 与临时目录在 finally 清理；任何断言失败输出命令 stdout/stderr。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const ROOT = process.cwd();
const IS_WIN = process.platform === "win32";
const { version: VERSION, dependencies } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const ART_VERSION = dependencies["@kevlns/art-workshop"];
const XL_VERSION = dependencies["@kevlns/xlmerge"];
const EDITOR_PLATFORM = ["win32","darwin"].includes(process.platform);
const UNITY_VERSION = dependencies["@kevlns/u-cli-mod"];
const FIGMA_VERSION = dependencies["@kevlns/figma-to-uprefab"];
const SHIP_VERSION = dependencies["@kevlns/ship-cli"];
const STREAM_CAP = 4000;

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

/** 截断输出流（失败诊断用，避免刷屏） */
function excerpt(text) {
  const s = String(text ?? "");
  return s.length > STREAM_CAP ? `${s.slice(0, STREAM_CAP)}\n…（截断，共 ${s.length} 字符）` : s;
}

/** SHA-256（hex） */
function sha256(str) {
  return createHash("sha256").update(str, "utf-8").digest("hex");
}

/** 执行 npm 命令；失败时把 stdout/stderr 带进错误信息 */
function runNpm(args, options) {
  const npm = npmExec();
  try {
    return execFileSync(npm.cmd, [...npm.args, ...args], {
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    });
  } catch (err) {
    const detail = `${err.message}\n--- stdout ---\n${excerpt(err.stdout)}\n--- stderr ---\n${excerpt(err.stderr)}`;
    throw new Error(`npm ${args.join(" ")} 失败: ${detail}`);
  }
}

/** 通过安装产物的 bin wrapper 运行 v-cli（win32 经 cmd.exe 启动 .cmd shim）。 */
function cliRun(prefix, args, options) {
  const shim = IS_WIN ? path.join(prefix, "v-cli.cmd") : path.join(prefix, "bin", "v-cli");
  if (!fs.existsSync(shim)) {
    let listing = "";
    try {
      listing = fs.readdirSync(IS_WIN ? prefix : path.join(prefix, "bin")).join(", ");
    } catch {
      // 目录不存在时保持空列表
    }
    throw new Error(`安装产物缺少 bin wrapper: ${shim}（prefix 内容: ${listing || "空"}）`);
  }
  const base = {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    ...options,
  };
  if (IS_WIN) {
    // .cmd 无法直接 spawn（EINVAL）；cmd /d /s /c 外扩一层引号（/S 剥掉最外层一对），
    // windowsVerbatimArguments 保证命令原样传给 cmd。参数为受控静态词元，无注入面。
    const cmdLine = `"${`"${shim}" ${args.join(" ")}`}"`;
    return spawnSync("cmd.exe", ["/d", "/s", "/c", cmdLine], {
      ...base,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync(shim, args, base);
}

/** 运行 v-cli 并断言退出码 0；失败时抛出带 stdout/stderr 的错误 */
function cliExpectOk(prefix, args, options) {
  const r = cliRun(prefix, args, options);
  if (r.error) {
    throw new Error(`v-cli ${args.join(" ")} 启动失败: ${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(
      `v-cli ${args.join(" ")} 退出码 ${r.status}（期望 0）\n--- stdout ---\n${excerpt(r.stdout)}\n--- stderr ---\n${excerpt(r.stderr)}`,
    );
  }
  return r.stdout ?? "";
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

/** 断言命令元数据包含 arguments/options/output/exitCodes/safety 五要素 */
function hasFullMeta(c) {
  return (
    Array.isArray(c?.arguments) &&
    Array.isArray(c?.options) &&
    typeof c?.output === "object" &&
    c?.output !== null &&
    typeof c?.exitCodes === "object" &&
    c?.exitCodes !== null &&
    Array.isArray(c?.safety)
  );
}

/** 官方依赖是否真实落盘（npm 各版本布局可能 hoist 或嵌套，取并集） */
function installedDepPath(prefix, pkg) {
  const roots = IS_WIN
    ? [path.join(prefix, "node_modules"), path.join(prefix, "node_modules", "@kevlns", "v-cli", "node_modules")]
    : [path.join(prefix, "lib", "node_modules"), path.join(prefix, "lib", "node_modules", "@kevlns", "v-cli", "node_modules")];
  for (const root of roots) {
    const p = path.join(root, pkg, "package.json");
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

/** 完整校验：真实全局安装 → wrapper 运行 → 逐项断言；临时目录由 finally 清理 */
function smoke(filename) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v-cli-pkg-smoke-"));
  const prefix = path.join(tmp, "prefix");
  const home = path.join(tmp, "home");
  const work = path.join(tmp, "work");
  fs.mkdirSync(prefix, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });

  const artConfig = path.join(tmp, "art-config.json");
  fs.writeFileSync(artConfig, JSON.stringify({ paths: { workspace: work, output: path.join(tmp, "output"), refs: path.join(tmp, "refs"), cache: path.join(tmp, "cache") }, autoSyncSkills: false }));
  const env = { ...process.env, V_CLI_HOME: home, VANT_HOME: path.join(tmp, 'vant'), ART_WORKSHOP_CONFIG: artConfig };
  delete env.V_CLI_PLUGIN_RESOLVE_FROM; // 纯净安装：不继承任何插件解析钩子
  delete env.npm_config_prefix;

  try {
    // 1) 真实 npm 全局安装进隔离 prefix（官方依赖从 registry 解析）
    console.log("[test:package] npm install --global --prefix（隔离）…");
    runNpm(
      ["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", path.join(ROOT, filename)],
      { cwd: ROOT, env, timeout: 300_000 },
    );
    for (const dep of ["@kevlns/xlmerge", "@kevlns/u-cli-mod", "@kevlns/figma-to-uprefab", "@kevlns/ship-cli", "@kevlns/art-workshop"]) {
      assert(
        installedDepPath(prefix, dep),
        `npm 全局安装后未能解析到官方依赖 ${dep}（registry 解析失败？）`,
      );
    }

    const runOpts = { cwd: work, env };
    {
      const artRows = JSON.parse(cliExpectOk(prefix, ["plugin", "list", "--json"], runOpts));
      assert(artRows.some(row => row.name === "art" && row.status === "available" && row.version === ART_VERSION), "美术工坊没有被自动发现");
      const artDesc = JSON.parse(cliExpectOk(prefix, ["agent", "describe", "art", "--json"], runOpts));
      const artManifest = JSON.parse(fs.readFileSync(path.join(path.dirname(installedDepPath(prefix, "@kevlns/art-workshop")), "v-cli.plugin.json"), "utf8"));
      assert(artDesc.commands?.length === artManifest.agent.commands.length, "美术工坊命令发现不完整");
      for (const command of artManifest.agent.commands.map(command => command.path.join(" ")))
        assert(hasFullMeta(artDesc.commands?.find(c => c.path.join(" ") === command)), "美术工坊清单缺少 " + command);
      assert(artManifest.agent.commands.some(command => command.capabilityId === "art.style-confirm"), "安装包缺少风格确认能力");
      assert(artManifest.agent.commands.some(command => command.capabilityId === "art.style-sample-job" && command.options?.some(option => /^--input(?:\s|$)/.test(option.flags))), "安装包缺少可编辑样张方案");
      const artDocs = JSON.parse(cliExpectOk(prefix, ["agent", "docs", "art", "--json"], runOpts));
      assert(artDocs.package === "@kevlns/art-workshop" && artDocs.sha256 === sha256(artDocs.content), "美术工坊随包规范读取失败");
      assert(cliExpectOk(prefix, ["art", "--version"], runOpts).trim() === ART_VERSION, "美术工坊版本路由失败");
      assert(cliExpectOk(prefix, ["art", "--help"], runOpts).includes("generate"), "美术工坊帮助路由失败");
      const settings = JSON.parse(cliExpectOk(prefix, ["art", "config", "show"], runOpts));
      assert(settings.file === artConfig && settings.paths.workspace === work, "美术工坊未使用同一份外部本地配置");
      const index = JSON.parse(cliExpectOk(prefix, ["art", "agent", "index"], runOpts));
      assert(index.modules.some(module => module.name === "edit"), "美术工坊原生模块发现失败");
      const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
      if (nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 13)) {
        const video = JSON.parse(cliExpectOk(prefix, ["art", "video", "describe"], runOpts));
        const connection = video.settingsSchema?.properties?.connections?.items?.properties;
        const generationModes = connection?.models?.items?.properties?.modes?.items?.enum;
        assert(JSON.stringify(generationModes) === JSON.stringify(["text", "boundary", "reference"]),
          "安装版视频路由未读到可配置的生成方式");
        assert(!Object.hasOwn(connection, "group"), "安装版视频路由仍暴露废弃设置");
        const media = JSON.parse(cliExpectOk(prefix, ["art", "video", "media", "status"], runOpts));
        assert(typeof media.available === "boolean" && typeof media.status === "string", "安装版视频媒体检测路由失败");
      }
      console.log("[test:package] art: 自动发现、生成与生命周期清单、规范哈希、帮助和外部配置路由通过");
    }
    {
      const shipRows = JSON.parse(cliExpectOk(prefix, ["plugin", "list", "--json"], runOpts));
      assert(shipRows.some(row => row.name === "ship" && row.status === "available" && row.version === SHIP_VERSION), "ship 没有被自动发现");
      const shipDesc = JSON.parse(cliExpectOk(prefix, ["agent", "describe", "ship", "--json"], runOpts));
      assert(hasFullMeta(shipDesc.commands?.find(c => c.path.join(" ") === "wx push")), "ship wx push 清单元数据不完整");
      assert(cliExpectOk(prefix, ["ship", "--version"], runOpts).trim() === SHIP_VERSION, "ship 路由未到真实插件");
      assert(cliExpectOk(prefix, ["ship", "wx", "push", "--help"], runOpts).includes("--version <text>"), "ship 上传参数与工具版本参数未解耦");
      console.log("[test:package] ship: 自动发现、完整清单、规范哈希、真实命令路由通过");
    }

    // 2) --version
    const version = cliExpectOk(prefix, ["--version"], runOpts).trim();
    assert(version === VERSION, `安装版 CLI --version = ${version}（期望 ${VERSION}）`);

    // 3) plugin list --json：官方插件可用性
    const list = JSON.parse(cliExpectOk(prefix, ["plugin", "list", "--json"], runOpts));
    const xl = list.find((r) => r.source === "official" && r.name === "xlmerge");
    assert(xl, "plugin list 缺少官方行 xlmerge");
    assert(
      xl.status === "available" && xl.version === XL_VERSION,
      `xlmerge 状态 = ${xl.status}@${xl.version ?? "-"}（期望 available@${XL_VERSION}）`,
    );
    const unity = list.find((r) => r.source === "official" && r.name === "unity");
    assert(unity, "plugin list 缺少官方行 unity");
    if (EDITOR_PLATFORM) {
      assert(
        unity.status === "available" && unity.version === UNITY_VERSION,
        `unity 状态 = ${unity.status}@${unity.version ?? "-"}（受支持平台期望 available@${UNITY_VERSION}）`,
      );
    } else {
      assert(
        unity.status === "platform-mismatch",
        `unity 状态 = ${unity.status}（非 受支持平台期望 platform-mismatch）`,
      );
    }

    // 4) agent index --json：官方清单全量元数据
    const figma = list.find((r) => r.source === "official" && r.name === "figma");
    assert(figma, "plugin list 缺少官方行 figma");
    assert(figma.version === FIGMA_VERSION, "figma 版本与固定依赖不一致");
    assert(figma.status === (EDITOR_PLATFORM ? "available" : "platform-mismatch"), "figma 平台门禁不符");
    const rows = JSON.parse(cliExpectOk(prefix, ["agent", "index", "--json"], runOpts));
    const figmaRow = rows.find((r) => r.type === "official" && r.name === "figma");
    const figmaDesc = JSON.parse(cliExpectOk(prefix, ["agent", "describe", "figma", "--json"], runOpts));
    assert(figmaDesc.package === "@kevlns/figma-to-uprefab", "figma 插件身份不符");
    if (EDITOR_PLATFORM) {
      assert(figmaRow?.metadataStatus === "full", "agent index figma 元数据不完整");
      assert(hasFullMeta(figmaDesc.commands?.find((c) => c.path.join(" ") === "build")), "agent describe figma build 元数据不完整");
    } else {
      assert(figmaRow?.status === "platform-mismatch", "agent index figma 应报告平台不匹配");
    }
    if (EDITOR_PLATFORM) {
      assert(cliExpectOk(prefix, ["figma", "--version"], runOpts).trim() === FIGMA_VERSION, "figma 路由版本不符");
      const figmaHelp = cliExpectOk(prefix, ["figma", "--help"], runOpts);
      assert(figmaHelp.includes("export") && figmaHelp.includes("contract"), "figma --help 未路由到插件");
    } else {
      const r = cliRun(prefix, ["figma", "--version"], runOpts);
      assert(r.status !== 0 && /仅支持平台/.test(r.stderr ?? ""), "figma 应拒绝不支持的平台 路由");
    }
    const xlRow = rows.find((r) => r.type === "official" && r.name === "xlmerge");
    assert(xlRow?.metadataStatus === "full", `agent index xlmerge metadataStatus = ${xlRow?.metadataStatus}（期望 full）`);
    const xlDetect = xlRow?.commands?.find((c) => c.path.join(" ") === "detect");
    assert(hasFullMeta(xlDetect), "agent index xlmerge detect 缺少 arguments/options/output/exitCodes/safety");
    const unRow = rows.find((r) => r.type === "official" && r.name === "unity");
    if (EDITOR_PLATFORM) {
      assert(unRow?.metadataStatus === "full", `agent index unity metadataStatus = ${unRow?.metadataStatus}（受支持平台期望 full）`);
      const unDoctor = unRow?.commands?.find((c) => c.path.join(" ") === "doctor");
      assert(hasFullMeta(unDoctor), "agent index unity doctor 缺少 arguments/options/output/exitCodes/safety");
    } else {
      assert(
        unRow?.metadataStatus === "minimal" && unRow?.status === "platform-mismatch",
        `agent index unity metadataStatus = ${unRow?.metadataStatus}（非 受支持平台期望 minimal）`,
      );
    }

    // 5) agent describe --json：单命令完整记录
    const xlDesc = JSON.parse(cliExpectOk(prefix, ["agent", "describe", "xlmerge", "--json"], runOpts));
    assert(
      xlDesc.name === "xlmerge" &&
        xlDesc.type === "official" &&
        xlDesc.package === "@kevlns/xlmerge" &&
        xlDesc.status === "available" &&
        xlDesc.metadataStatus === "full",
      `agent describe xlmerge 身份/状态不符: ${JSON.stringify({ name: xlDesc.name, type: xlDesc.type, package: xlDesc.package, status: xlDesc.status, metadataStatus: xlDesc.metadataStatus })}`,
    );
    const xlDescDetect = xlDesc.commands?.find((c) => c.path.join(" ") === "detect");
    assert(hasFullMeta(xlDescDetect), "agent describe xlmerge detect 缺少 arguments/options/output/exitCodes/safety");
    if (EDITOR_PLATFORM) {
      const unDesc = JSON.parse(cliExpectOk(prefix, ["agent", "describe", "unity", "--json"], runOpts));
      const unDescDoctor = unDesc.commands?.find((c) => c.path.join(" ") === "doctor");
      assert(hasFullMeta(unDescDoctor), "agent describe unity doctor 缺少 arguments/options/output/exitCodes/safety");
    }

    // 6) xlmerge --help 路由到插件本体
    const help = cliExpectOk(prefix, ["xlmerge", "--help"], runOpts);
    assert(help.includes("resolve_xlsx_conflict.py"), "xlmerge --help 输出不像 xlmerge 的用法头");
    assert(!help.includes("安装后可用"), "xlmerge --help 落到了 v-cli 静态注册占位（未路由到插件）");

    // 7) unity 路由：支持的桌面平台成功，其他平台拒绝路由
    if (EDITOR_PLATFORM) {
      const ver = cliExpectOk(prefix, ["unity", "--version"], runOpts).trim();
      assert(ver === UNITY_VERSION, `unity --version = ${ver}（期望 ${UNITY_VERSION}）`);
    } else {
      const r = cliRun(prefix, ["unity", "--version"], runOpts);
      assert(
        r.status !== 0 && r.status !== null && /仅支持平台/.test(r.stderr ?? ""),
        `不支持的平台上 unity 路由应当 fail-closed（退出码 ${r.status ?? "信号中断"}）；stderr: ${excerpt(r.stderr)}`,
      );
    }

    // 8) agent docs：真实安装包内 SKILL.md 逐字节输出 + JSON 哈希自洽 + 帮助发现
    const installedPkgRoot = IS_WIN
      ? path.join(prefix, "node_modules", "@kevlns", "v-cli")
      : path.join(prefix, "lib", "node_modules", "@kevlns", "v-cli");
    const installedCapabilities = JSON.parse(cliExpectOk(prefix, ["capability", "list", "--json"], runOpts));
    const localCapabilities = JSON.parse(execFileSync(process.execPath, [path.join(ROOT, "dist/cli.mjs"), "capability", "list", "--json"], {encoding:"utf8",cwd:runOpts.cwd,env:runOpts.env}));
    const ids = result => result.capabilities.map(row => row.id).sort();
    const expectedIds = ids(localCapabilities);
    assert(JSON.stringify(ids(installedCapabilities)) === JSON.stringify(expectedIds), "安装版 capability 与当前构建的完整能力集合不一致");
    for (const id of ["unity.compile-query", "unity.test-query", "figma.contract", "art.run-status", "art.run-resume", "art.candidate-finalize", "art.style-export", "art.style-import", "art.style-sources"])
      assert(expectedIds.includes(id), "缺少必要能力：" + id);
    const sdkProbe = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { pathToFileURL } from "node:url";
      const sdk = await import(pathToFileURL(process.argv[1]).href);
      const expected = ${JSON.stringify(expectedIds)};
      const actual = sdk.createDefaultRegistry().list().map(row => row.id).sort();
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("SDK 与 CLI 注册表不一致");
      if (typeof sdk.runCapability !== "function") throw new Error("SDK 执行入口缺失");
      if (sdk.validateValue(false, {type:"boolean",enum:[true]}).length === 0) throw new Error("SDK 未执行真实校验");
      console.log("installed-sdk-ok");
    `, path.join(installedPkgRoot, "dist/sdk.mjs")], { encoding: "utf-8", cwd: runOpts.cwd, env: runOpts.env });
    assert(sdkProbe.includes("installed-sdk-ok"), "安装版 SDK 导入失败");
    console.log("[test:package] 安装版 capability 与 SDK 导入、注册、schema 校验通过");
    const transferProbe = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs";
      import path from "node:path";
      import {pathToFileURL} from "node:url";
      const sdk = await import(pathToFileURL(process.argv[1]).href);
      const project = path.join(process.cwd(), "style-transfer");
      const workspace = path.join(project, ".vant/art");
      fs.mkdirSync(path.join(project,".vant/config"),{recursive:true});
      fs.writeFileSync(path.join(project,".vant/config/v-cli.json"), JSON.stringify({schemaVersion:1,bindings:{art:{workspace:".vant/art",output:".vant/art/output",cache:".vant/art/cache",projectId:"cellgame"}}}));
      fs.cpSync(process.argv[2],path.join(workspace,"projects/cellgame"),{recursive:true});
      const stylePath=path.join(workspace,"projects/cellgame/styles/cellgame/style.json");
      const style=JSON.parse(fs.readFileSync(stylePath,"utf8"));
      style.coreHash=JSON.parse(fs.readFileSync(path.join(path.dirname(stylePath),"core.json"),"utf8")).coreHash;
      fs.writeFileSync(stylePath,JSON.stringify(style));
      fs.writeFileSync(path.join(project,"sources.json"),JSON.stringify([path.join(project,"shared")]));
      const registry=sdk.createDefaultRegistry();
      const run=async(id,input)=>{
        const receipt=await sdk.runCapability(registry,{projectRoot:project,capabilityId:id,input});
        if(receipt.execution.status!=="succeeded")throw new Error(JSON.stringify(receipt));
        if(receipt.acceptance.status!=="not-run")throw new Error("Unexpected invented business acceptance");
        return receipt.output.result;
      };
      const exported=await run("art.style-export",{id:"cellgame",out:"shared/frozen.style.json"});
      const listed=await run("art.style-sources",{input:"sources.json"});
      if(listed.items?.[0]?.items?.[0]?.bundleHash!==exported.bundleHash)throw new Error("source identity mismatch");
      const imported=await run("art.style-import",{file:"shared/frozen.style.json"});
      if(imported.source?.bundleHash!==exported.bundleHash||imported.status!=="frozen")throw new Error("import identity mismatch");
      const repeated=await run("art.style-import",{file:"shared/frozen.style.json"});
      if(repeated.id!==imported.id)throw new Error("import not idempotent");
      console.log("installed-style-transfer-ok");
    `,path.join(installedPkgRoot,"dist/sdk.mjs"),path.join(ROOT,"tests/fixtures/art-style")], {encoding:"utf8",cwd:work,env,timeout:60000});
    assert(transferProbe.includes("installed-style-transfer-ok"), "安装版结构化风格导出、来源扫描和幂等导入失败");
    console.log("[test:package] 安装版 SDK 实际执行冻结风格导出、来源扫描、导入与幂等校验通过");
    const installedDocs = fs.readFileSync(path.join(installedPkgRoot, "skills/v-cli/SKILL.md"), "utf-8");
    const repoDocs = fs.readFileSync(path.join(ROOT, "skills/v-cli/SKILL.md"), "utf-8");
    assert(installedDocs === repoDocs, "安装包内 SKILL.md 与仓库 SKILL.md 不一致");
    const authorsNote = cliExpectOk(prefix, ["agent", "docs"], runOpts);
    assert(authorsNote === installedDocs, "agent docs stdout 与安装包内 SKILL.md 不一致（应逐字节相等）");
    const docsJson = JSON.parse(cliExpectOk(prefix, ["agent", "docs", "--json"], runOpts));
    assert(
      docsJson.package === "@kevlns/v-cli" && docsJson.version === VERSION,
      `agent docs --json 身份 = ${docsJson.package}@${docsJson.version}（期望 @kevlns/v-cli@${VERSION}）`,
    );
    assert(docsJson.content === installedDocs, "agent docs --json content 与安装包内 SKILL.md 不一致");
    assert(docsJson.sha256 === sha256(installedDocs), "agent docs --json sha256 与 content 不一致");
    const declared=JSON.parse(cliExpectOk(prefix,["agent","skills","--json"],runOpts));
    for (const tool of ["figma", "ship", "unity", "xlmerge"]) {
      assert(declared.skills.some(skill => skill.tool === tool), tool + " 缺少运行技能");
    }
    const init = JSON.parse(cliExpectOk(prefix, ["project", "init", "--project", work, "--json"], runOpts));
    assert(init.ok && init.skills.names.includes("vant-spine-production"), "project init 未同步 Spine 制作指南");
    const index = JSON.parse(fs.readFileSync(path.join(env.VANT_HOME, "state/tool-skills/index.json"), "utf8"));
    const artBundle = index.tools.find(tool => tool.id === "art");
    const spine = artBundle?.skills.find(skill => skill.id === "vant-spine-production");
    assert(spine && fs.existsSync(path.join(env.VANT_HOME, "skills", artBundle.path, spine.path)), "受管 Spine 技能未落盘");
    for(const skill of declared.skills){
      const docs=JSON.parse(cliExpectOk(prefix,["agent","docs",skill.id,"--json"],runOpts));
      assert(docs.content === fs.readFileSync(skill.path, "utf8") && docs.content.startsWith("---"),"运行技能必须使用frontmatter");
      assert(docs.sha256===sha256(docs.content),"技能文档哈希不一致");
    }
    const topHelp = cliExpectOk(prefix, ["--help"], runOpts);
    for (const line of [
      "AI Agent 快速开始",
      "1. v-cli agent docs",
      "2. v-cli agent index --json",
      "3. v-cli agent describe <name> --json",
      "4. v-cli agent skills --json",
    ]) {
      assert(topHelp.includes(line), `安装版 --help 缺少 ${line}`);
    }
    const agentHelp = cliExpectOk(prefix, ["agent", "--help"], runOpts);
    assert(agentHelp.includes("docs") && agentHelp.includes("export"), "安装版 agent --help 缺少 docs/export");
    const docsHelp = cliExpectOk(prefix, ["agent", "docs", "--help"], runOpts);
    for (const line of ["sha256", "v-cli agent docs xlmerge --json"]) {
      assert(docsHelp.includes(line), `安装版 agent docs --help 缺少 ${line}`);
    }
    const exportHelp=cliExpectOk(prefix,["agent","export","--help"],runOpts);
    assert(exportHelp.includes("--host") && exportHelp.includes("--directory"),"显式导出缺少宿主或目标");

    return `test:package OK — ${filename} 真实全局安装后 wrapper 冒烟全绿：--version=${version}，xlmerge@${XL_VERSION} available，unity@${UNITY_VERSION} / figma@${FIGMA_VERSION} ${EDITOR_PLATFORM ? "available" : "platform-mismatch（fail-closed 已断言）"}，agent docs sha256=${sha256(installedDocs).slice(0, 12)}…，help 发现 AI Agent 快速开始`;
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // 清理失败不掩盖主结论
    }
  }
}

let tgzPath = null;
try {
  const packOut = runNpm(["pack", "--json", "--ignore-scripts"], { cwd: ROOT });
  const filename = JSON.parse(packOut)[0].filename;
  tgzPath = path.join(ROOT, filename);
  console.log(smoke(filename));
} catch (err) {
  console.error(`test:package 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  if (tgzPath) {
    try {
      fs.unlinkSync(tgzPath);
    } catch {
      // 忽略清理失败
    }
  }
}
