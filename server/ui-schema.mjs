export const UI_URI = "ui://gemini-intelligent-ui/dashboard.html";
export const PUBLIC_UI_URI = "https://gemini-ui.nowa27.eu.cc/ui/dashboard.html";

export function safeText(value, fallback = "") {
  return typeof value === "string" ? value.slice(0, 2000) : fallback;
}

export function makeDashboard(input = {}) {
  const title = safeText(input.title, "Intelligent UI 工作台");
  return {
    version: "0.1",
    kind: "a2ui.surface",
    title,
    theme: { accent: "#8b5cf6", density: "comfortable" },
    components: [
      { id: "hero", type: "card", title, body: safeText(input.body, "这是由 Gemini Connected App 生成的交互式工作台。") },
      { id: "metrics", type: "table", title: "关键指标", columns: ["指标", "数值", "状态"], rows: [["响应延迟", "420 ms", "正常"], ["工具调用", "12", "完成"], ["安全检查", "通过", "正常"]] },
      { id: "trend", type: "chart", title: "执行趋势", chart: "line", labels: ["09:00", "10:00", "11:00", "12:00", "13:00"], series: [{ name: "任务完成率", values: [42, 58, 63, 78, 92] }] },
      { id: "form", type: "form", title: "调整工作流", fields: [{ id: "goal", label: "目标", type: "text", value: "继续优化当前流程" }, { id: "priority", label: "优先级", type: "select", options: ["高", "中", "低"], value: "高" }] },
      { id: "actions", type: "actions", title: "下一步", actions: [{ id: "refresh", label: "刷新数据", tool: "refresh_dashboard" }, { id: "approve", label: "确认执行", tool: "confirm_action", tone: "primary" }] }
    ]
  };
}

export function textResult(ui, note = "已生成交互式界面") {
  return {
    // Keep a readable fallback while explicitly advertising the MCP App view
    // on the tool result itself. Some hosts inspect only result metadata.
    _meta: {
      ui: { resourceUri: UI_URI },
      "ui/resourceUri": UI_URI,
      "openai/outputTemplate": PUBLIC_UI_URI,
      "openai/widget": { uri: PUBLIC_UI_URI, mimeType: "text/html" },
      "openai/widgetAccessible": true
    },
    content: [
      { type: "text", text: `${note}\n\n打开交互式面板：[Gemini Intelligent UI Dashboard](${PUBLIC_UI_URI})` },
      { type: "resource_link", uri: PUBLIC_UI_URI, name: "Intelligent UI Dashboard", mimeType: "text/html" },
      { type: "text", text: JSON.stringify(ui) }
    ],
    structuredContent: ui
  };
}
