export const UI_URI = "ui://gemini-intelligent-ui/dashboard.html";
export const PUBLIC_UI_URI = "https://gemini-ui.nowa27.eu.cc/ui/dashboard.html";

export const ALLOWED_COMPONENT_TYPES = new Set([
  "card",
  "table",
  "chart",
  "form",
  "actions",
]);

export function safeText(value, fallback = "") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 2000) : fallback;
}

export function makeDashboard(input = {}) {
  const title = safeText(input.title, "Intelligent UI 工作台");
  const body = safeText(
    input.body,
    "这是由 Gemini Connected App 通过 MCP Apps 协议生成的安全声明式交互工作台。"
  );
  const now = safeText(input.updatedAt, new Date().toISOString().slice(11, 19) + " UTC");
  const goal = safeText(input.goal, "继续优化当前流程");
  const priority = ["高", "中", "低"].includes(input.priority) ? input.priority : "高";
  const statusLabel = safeText(input.status, "正常");
  const latency = safeText(input.latency, "420 ms");
  const callCount = safeText(input.callCount, "12");
  const trendValues = Array.isArray(input.trendValues) && input.trendValues.length === 5
    ? input.trendValues.map((n) => Math.max(0, Math.min(100, Number(n) || 0)))
    : [42, 58, 63, 78, 92];

  return {
    version: "0.1",
    kind: "a2ui.surface",
    title,
    updatedAt: now,
    summary: `${title}：${body}`,
    theme: { accent: "#6d42d7", density: "comfortable" },
    components: [
      {
        id: "hero",
        type: "card",
        title,
        body,
        meta: `更新时间：${now}`,
      },
      {
        id: "metrics",
        type: "table",
        title: "关键指标",
        columns: ["指标", "数值", "状态"],
        rows: [
          ["响应延迟", latency, statusLabel],
          ["工具调用", callCount, "完成"],
          ["白名单校验", "通过", "正常"],
        ],
      },
      {
        id: "trend",
        type: "chart",
        title: "执行趋势",
        chart: "line",
        labels: ["09:00", "10:00", "11:00", "12:00", "13:00"],
        series: [{ name: "任务完成率 (%)", values: trendValues }],
      },
      {
        id: "form",
        type: "form",
        title: "调整工作流",
        fields: [
          { id: "goal", label: "目标", type: "text", value: goal },
          { id: "priority", label: "优先级", type: "select", options: ["高", "中", "低"], value: priority },
        ],
      },
      {
        id: "actions",
        type: "actions",
        title: "下一步操作",
        actions: [
          {
            id: "refresh",
            label: "刷新数据",
            tool: "refresh_dashboard",
            mode: "readonly",
            requiresConfirmation: false,
          },
          {
            id: "approve",
            label: "确认执行",
            tool: "confirm_action",
            tone: "primary",
            mode: "write",
            requiresConfirmation: true,
          },
        ],
      },
    ],
  };
}

export function textResult(ui) {
  // Per Google Connected Apps MCP server optimization guide:
  // Serialize structured JSON in TextContent because structuredContent is not
  // yet forwarded by all Connected Apps surfaces, while also returning
  // structuredContent for full SEP-1865 MCP Apps hosts.
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(ui),
      },
    ],
    structuredContent: ui,
  };
}
