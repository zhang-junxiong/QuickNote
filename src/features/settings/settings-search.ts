export interface SettingHit {
  section: string;
  label: string;
  selector: string;
  terms?: string;
}

const index: SettingHit[] = [
  {
    section: "appearance",
    label: "主题",
    selector: ".theme-options",
    terms: "深色 浅色 亮色 暗色 跟随系统 外观",
  },
  {
    section: "appearance",
    label: "编辑器字号",
    selector: "#editor-size",
    terms: "外观 文字大小 字体",
  },
  {
    section: "appearance",
    label: "界面缩放",
    selector: "#window-zoom",
    terms: "外观 比例 放大 缩小 DPI",
  },
  {
    section: "appearance",
    label: "启动时打开",
    selector: "#session-resume",
    terms: "外观 标签 位置 恢复 上次 笔记 重启",
  },
  {
    section: "editor",
    label: "自动配对",
    selector: "#editor-pairs",
    terms: "括号 引号 Markdown 补全",
  },
  { section: "editor", label: "显示代码块行号", selector: "#code-numbers" },
  { section: "editor", label: "代码块长行自动换行", selector: "#code-wrap", terms: "折行" },
  {
    section: "editor",
    label: "显示标题层级编号",
    selector: "#heading-numbers",
    terms: "大纲 目录 序号",
  },
  {
    section: "editor",
    label: "输入时添加中英文空格",
    selector: "#chinese-spaces",
    terms: "中文输入 排版",
  },
  { section: "editor", label: "输入时转换直角引号", selector: "#corner-quotes", terms: "中文输入" },
  {
    section: "editor",
    label: "格式快捷键",
    selector: ".format-shortcuts",
    terms: "键位 加粗 粗体 斜体 下划线 删除线 表格 行内代码 链接 清除格式",
  },
  {
    section: "quick-capture",
    label: "快速记录与托盘",
    selector: ".shortcut-input",
    terms: "全局快捷键 快记 窗口 关闭 退出",
  },
  {
    section: "file-association",
    label: "Windows 文件关联",
    selector: "#file-association",
    terms: "默认应用 Markdown 打开方式 md",
  },
  { section: "updates", label: "检查软件更新", selector: "#software-update", terms: "升级 版本" },
  { section: "updates", label: "关于 QuickNote", selector: "#about", terms: "版本" },
  { section: "updates", label: "开发者诊断", selector: ".dev-panel", terms: "自检" },
  {
    section: "workspace",
    label: "工作区管理",
    selector: "/workspaces",
    terms: "文件夹 切换 移除 重新定位 迁移",
  },
  {
    section: "workspace",
    label: "备份与恢复",
    selector: "/workspaces?tab=backup",
    terms: "工作区 ZIP 还原",
  },
];
export function searchSettings(input: string, hasWorkspace: boolean) {
  const words = input.normalize("NFKC").toLowerCase().trim().split(/\s+/);
  return index.filter((hit) => {
    if (!hasWorkspace && hit.selector === "#session-resume") return false;
    const text = [hit.label, hit.terms, hit.section === "editor" ? "编辑器" : ""]
      .join(" ")
      .toLowerCase();
    return words.every((part) => text.includes(part));
  });
}
