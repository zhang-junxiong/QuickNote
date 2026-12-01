export const editorHelpTopics = [
  { id: "editing", title: "编辑和查找" },
  { id: "table", title: "表格" },
  { id: "links", title: "链接与目录" },
  { id: "images", title: "图片" },
  { id: "tabs", title: "标签和副本" },
  { id: "code", title: "代码块" },
  { id: "formulas", title: "公式与图表" },
  { id: "structure", title: "脚注、文档头和提示块" },
  { id: "writing", title: "写作视图" },
  { id: "export", title: "导出笔记" },
] as const;

export type EditorHelpTopic = (typeof editorHelpTopics)[number]["id"];
