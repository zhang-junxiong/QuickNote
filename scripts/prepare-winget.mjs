// Prepare files for local validation against an already published, versioned NSIS installer.
// Nothing is submitted to WinGet or pushed to the release repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";

const version = process.argv[2];
assert(/^\d+\.\d+\.\d+$/.test(version), "Pass a published version, for example 0.1.36");
const id = "zhang-junxiong.QuickNote";
const project = "https://github.com/zhang-junxiong/QuickNote";
const releases = "zhang-junxiong/QuickNote-Releases";
const name = "QuickNote_" + version + "_x64-setup.exe";
const url = "https://github.com/" + releases + "/releases/download/v" + version + "/" + name;
const info = JSON.parse(
  execFileSync("gh", ["api", "repos/" + releases + "/releases/tags/v" + version], {
    encoding: "utf8",
    windowsHide: true,
  }),
);
assert(
  !info.draft && !info.prerelease && info.tag_name === "v" + version,
  "A public stable release is required",
);
const installer = info.assets.find(
  (item) => item.name === name && item.browser_download_url === url,
);
assert(
  installer && installer.state === "uploaded" && /^sha256:[a-f0-9]{64}$/.test(installer.digest),
  "Installer or GitHub digest missing",
);
const pkg = execFileSync(
  "curl.exe",
  [
    "-q",
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--connect-timeout",
    "15",
    "--max-time",
    "180",
    "--retry",
    "2",
    url,
  ],
  { windowsHide: true, maxBuffer: 256 * 1024 * 1024 },
);
const sha = createHash("sha256").update(pkg).digest("hex");
assert.equal(pkg.length, installer.size);
assert.equal(installer.digest, "sha256:" + sha);
assert.equal(pkg.subarray(0, 2).toString(), "MZ");
const manifestVersion = "1.10.0";
const fixed = { PackageIdentifier: id, PackageVersion: version };
const manufacturer = "quicknote";
const folder = path.join(
  "packaging",
  "winget",
  "manifests",
  "z",
  "zhang-junxiong",
  "QuickNote",
  version,
);
const definitions = [
  ["", "version", { DefaultLocale: "zh-CN" }],
  [
    ".locale.zh-CN",
    "defaultLocale",
    {
      PackageLocale: "zh-CN",
      Publisher: manufacturer,
      PublisherUrl: "https://github.com/zhang-junxiong",
      PublisherSupportUrl: project + "/issues",
      PackageName: "QuickNote",
      PackageUrl: project,
      License: "MIT",
      LicenseUrl: project + "/blob/main/LICENSE",
      ShortDescription: "本地优先的 Windows Markdown 笔记应用，支持独立快速记录和离线搜索。",
      Description:
        "在本地文件夹保存普通 Markdown 笔记，支持行内编辑、源码、离线截图搜索和手动 Git 同步。",
      Moniker: "quicknote",
      Tags: ["markdown", "note-taking", "offline", "productivity"],
      ReleaseNotesUrl: info.html_url,
    },
  ],
  [
    ".installer",
    "installer",
    {
      InstallerType: "nullsoft",
      Scope: "user",
      InstallModes: ["interactive", "silent"],
      InstallerSwitches: { Silent: "/S", SilentWithProgress: "/S" },
      UpgradeBehavior: "install",
      FileExtensions: ["md", "markdown"],
      AppsAndFeaturesEntries: [{ DisplayName: "QuickNote", Publisher: manufacturer }],
      ReleaseDate: info.published_at.slice(0, 10),
      Installers: [{ Architecture: "x64", InstallerUrl: url, InstallerSha256: sha.toUpperCase() }],
    },
  ],
];
const files = definitions.map(([suffix, kind, fields]) => {
  const target = path.join(folder, id + suffix + ".yaml");
  const schema =
    "# yaml-language-server: $schema=https://aka.ms/winget-manifest." +
    kind +
    "." +
    manifestVersion +
    ".schema.json";
  const contents =
    schema +
    "\n\n" +
    stringify(
      { ...fixed, ...fields, ManifestType: kind, ManifestVersion: manifestVersion },
      { lineWidth: 0 },
    );
  if (fs.existsSync(target))
    assert.equal(
      fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n"),
      contents,
      "Existing manifest differs, check the published release",
    );
  return { target, contents };
});
fs.mkdirSync(folder, { recursive: true });
for (const { target, contents } of files)
  if (!fs.existsSync(target)) fs.writeFileSync(target, contents, { flag: "wx" });
console.log(folder, sha);
execFileSync("winget.exe", ["validate", "--manifest", folder, "--disable-interactivity"], {
  stdio: "inherit",
  windowsHide: true,
});
