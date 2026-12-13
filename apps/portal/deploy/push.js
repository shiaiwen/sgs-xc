/**
 * 本机构建后上传 dist 到服务器。
 * 用法：在本项目目录执行 npm run deploy
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { withSshOpts } = require("../../../tools/deploy-ssh-options.cjs");

const rootDir = path.resolve(__dirname, "..");
const target = process.env.XC_SSH || "admin@123.56.3.130";
const remote = process.env.XC_REMOTE || "/opt/xc";
const distDir = path.join(rootDir, "dist");
const outDir = path.join(rootDir, "out");

function run(command, args = [], options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: "inherit",
    ...options,
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("npm run build", [], { shell: true });

if (!fs.existsSync(outDir)) {
  console.error("构建后没有找到 out 目录");
  process.exit(1);
}

fs.rmSync(distDir, { recursive: true, force: true });
fs.cpSync(outDir, distDir, { recursive: true });

const remoteIncoming = `${remote}/dist-incoming`;
// 先上传到临时目录，成功后再替换正式 dist，避免上传中断时整站空白。
run("ssh", withSshOpts([
  target,
  `sudo mkdir -p ${remote} && sudo chown -R "$(whoami):$(whoami)" ${remote} && rm -rf ${remoteIncoming} && mkdir -p ${remoteIncoming}`,
]));
run("scp", withSshOpts(["-r", "dist", `${target}:${remoteIncoming}/`]));
// 安装包在 dist/downloads，由发版单独上传。整站替换时先挪走再放回，避免把线上安装包清掉。
run("ssh", withSshOpts([
  target,
  `if [ -d ${remote}/dist/downloads ]; then rm -rf ${remoteIncoming}/dist/downloads; mv ${remote}/dist/downloads ${remoteIncoming}/dist/downloads; fi && rm -rf ${remote}/dist && mv ${remoteIncoming}/dist ${remote}/dist && rmdir ${remoteIncoming} 2>/dev/null || true`,
]));

console.log(`已同步到 ${target}:${remote}/dist`);
