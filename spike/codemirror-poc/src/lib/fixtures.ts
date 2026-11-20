export interface Fixture {
  id: string;
  name: string;
  category: "core" | "extension" | "edge";
  markdown: string;
}

export const fixtures: Fixture[] = [
  {
    id: "F01",
    name: "标题层级",
    category: "core",
    markdown: "# 一级标题\n\n## 二级标题\n\n### 三级标题\n\n#### 四级标题\n\n##### 五级标题\n\n###### 六级标题\n",
  },
  {
    id: "F02",
    name: "强调与删除线",
    category: "core",
    markdown: "这是 **粗体**、*斜体*、~~删除线~~ 和 `行内代码`，以及 ***粗斜体***。\n",
  },
  {
    id: "F03",
    name: "无序列表（嵌套）",
    category: "core",
    markdown: "- 第一项\n- 第二项\n  - 嵌套 A\n  - 嵌套 B\n    - 更深一层\n- 第三项\n",
  },
  {
    id: "F04",
    name: "有序列表",
    category: "core",
    markdown: "1. 第一步\n2. 第二步\n3. 第三步\n   1. 子步骤\n   2. 子步骤\n",
  },
  {
    id: "F05",
    name: "任务列表",
    category: "core",
    markdown: "- [ ] 未完成事项\n- [x] 已完成事项\n- [ ] 带 **粗体** 的任务\n",
  },
  {
    id: "F06",
    name: "引用",
    category: "core",
    markdown: "> 这是一段引用。\n> 第二行引用。\n>\n> > 嵌套引用。\n",
  },
  {
    id: "F07",
    name: "代码块与语言标记",
    category: "core",
    markdown: "```ts\nconst a: number = 1;\nfunction add(x: number, y: number) {\n  return x + y;\n}\n```\n\n行内代码 `npm run tauri build`。\n",
  },
  {
    id: "F08",
    name: "表格（对齐）",
    category: "core",
    markdown: "| 名称 | 数量 | 说明 |\n| :--- | ---: | :---: |\n| 苹果 | 3 | 水果 |\n| 白菜 | 12 | 蔬菜 |\n",
  },
  {
    id: "F09",
    name: "链接与图片",
    category: "core",
    markdown: "[Gitee](https://gitee.com) 和 [带括号的链接](https://example.com/a_(b))。\n\n![示例图片](../assets/images/demo.png \"图片标题\")\n",
  },
  {
    id: "F10",
    name: "分隔线与硬换行",
    category: "core",
    markdown: "第一行末尾两个空格  \n第二行（硬换行）。\n\n---\n\n最后一段。\n",
  },
  {
    id: "F11",
    name: "中文混排与标点",
    category: "core",
    markdown: "QuickNote 是一款本地优先的 Markdown 笔记软件。\n\n测试：中文，标点；“引号”、《书名号》、以及 English mixed 123。\n",
  },
  {
    id: "F12",
    name: "转义字符",
    category: "edge",
    markdown: "\\*不是斜体\\* 和 \\`不是代码\\`，以及 C:\\\\Users\\\\name。\n",
  },
  {
    id: "F13",
    name: "Setext 标题",
    category: "edge",
    markdown: "一级标题\n========\n\n二级标题\n--------\n",
  },
  {
    id: "F14",
    name: "缩进代码块",
    category: "edge",
    markdown: "普通段落。\n\n    这是四个空格缩进的代码块。\n    第二行。\n",
  },
  {
    id: "F15",
    name: "HTML 块",
    category: "extension",
    markdown: "<details>\n  <summary>折叠内容</summary>\n  <p>HTML 块内容</p>\n</details>\n",
  },
  {
    id: "F16",
    name: "脚注",
    category: "extension",
    markdown: "这里有一个脚注引用[^1]。\n\n[^1]: 脚注内容。\n",
  },
  {
    id: "F17",
    name: "数学公式",
    category: "extension",
    markdown: "行内公式 $a^2 + b^2 = c^2$。\n\n$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$\n",
  },
  {
    id: "F18",
    name: "引用式链接",
    category: "edge",
    markdown: "[引用式链接][ref] 与 [另一个][ref2]。\n\n[ref]: https://example.com/one\n[ref2]: https://example.com/two \"标题\"\n",
  },
  {
    id: "F19",
    name: "波浪线代码围栏",
    category: "edge",
    markdown: "~~~python\nprint(\"hello\")\n~~~\n",
  },
  {
    id: "F20",
    name: "松散列表",
    category: "edge",
    markdown: "- 第一段\n\n- 第二段\n\n  - 子项一段\n\n  - 子项二段\n",
  },
  {
    id: "F21",
    name: "图片与链接混合段落",
    category: "core",
    markdown: "文字前 ![图标](../assets/images/icon.png) 文字中间 [链接](https://example.com) 文字结尾。\n",
  },
  {
    id: "F22",
    name: "无语言代码围栏",
    category: "edge",
    markdown: "```\nplain text\n  indented\n```\n",
  },
  {
    id: "F23",
    name: "列表内含代码与引用",
    category: "edge",
    markdown: "- 列表项\n\n  > 引用块\n\n  ```js\n  console.log(1);\n  ```\n",
  },
  {
    id: "F24",
    name: "连续空行与首尾空白",
    category: "edge",
    markdown: "\n\n段落一。\n\n\n\n段落二。\n\n",
  },
];

export const imeSentences = [
  "这是一个中文输入法测试，包含标点，以及 English mixed 和数字 123。",
  "快速记录应该打开就能写，不能丢字、不能重复、不能跳光标。",
  "我们在列表项里输入中文：第一项是想法，第二项是待办。",
  "测试候选词选择：时间、实践、事件、世界、视觉。",
];
