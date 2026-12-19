import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const entry = join(root, "dist", "index.js");
const files = ["config/hrmos-profile", "secrets/hrmos"];
const args = process.argv.slice(2);
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || major === 23 || (major === 22 && minor < 12)) {
  console.error("请安装 Node.js 24 或 26，再运行 npm ci 和 npm run check。");
  process.exit(1);
}

if (args.includes("--print-config")) {
  console.log(JSON.stringify({
    mcpServers: {
      "hrmos-attendance": { command: process.execPath, args: [entry] },
    },
  }, null, 2));
} else if (args.includes("--doctor")) {
  // Never print settings, credentials, file contents or exception payloads.
  try {
    await access(entry);
    const { loadConfig, assertConfigured } = await import("../dist/config.js");
    const cfg = await loadConfig();
    assertConfigured(cfg);
    console.log("本地配置和构建检查通过；未联网，尚未验证账号或项目权限。");
  } catch {
    console.error("本地检查未通过。请先构建，并核对个人登录信息、公司路径、部门和项目。未联网。");
    process.exitCode = 1;
  }
} else {
  for (const stem of files) {
    const dest = join(root, stem + ".local.json");
    await mkdir(dirname(dest), { recursive: true });
    try {
      await writeFile(dest, await readFile(join(root, stem + ".example.json")), { flag: "wx", mode: 0o600 });
      console.log("已新建 " + stem + ".local.json");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.log("已保留 " + stem + ".local.json");
    }
  }
  console.log("请仅在本机填写上述文件，不要将账号密码粘贴给 AI。然后运行 npm run doctor。");
}
