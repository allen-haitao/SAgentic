import { z } from "zod";
import { evaluation, gaps, type Deployment } from "./model";
import { ensure } from "./engine";
export async function assist(d: Deployment) {
  const c = d.manifests[0];
  const tests = evaluation(d);
  const signals = tests.map((v, index) => ({
    key: "C" + index,
    control: v.id.startsWith("TM-") ? "custom" : v.name,
    status: v.status,
    routes: v.paths.length,
    missing: v.checks.filter((x) => x.state !== "有支持").length,
  }));
  const suggestions = signals
    .filter((x) => x.missing)
    .map((x) => {
      const v = tests[Number(x.key.slice(1))];
      return {
        claim: v.id,
        note:
          v.status === "有反证"
            ? "暂停相关能力，查明反例并在新版本执行回归。"
            : "请" +
              v.owner +
              "验证「" +
              v.check +
              "」，补齐 " +
              v.checks
                .filter((p) => p.state !== "有支持")
                .map((p) => p.path)
                .join("、") +
              " 的权威记录。",
      };
    });
  if (c.browser)
    suggestions.unshift({
      claim: "P1",
      note: "浏览器引入额外可达路径，检查实际登录状态、出口规则和业务端拒绝记录。",
    });
  if (!suggestions.length)
    suggestions.push({
      claim: "R1",
      note: gaps(d).length
        ? "请优先关闭事件或重新核实配置。"
        : "已登记路径有证据支持，建议确认停止演练、有效期和残余风险后送审。",
    });
  const url = process.env.AI_URL;
  if (!url) return { source: "本地规则 · 未调用模型", suggestions };
  ensure(
    url.startsWith("https://") || url.startsWith("http://127.0.0.1:"),
    "AI 地址必须使用 HTTPS 或本机回环地址",
  );
  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(process.env.AI_KEY
        ? { Authorization: "Bearer " + process.env.AI_KEY }
        : {}),
    },
    body: JSON.stringify({
      model: process.env.AI_MODEL,
      temperature: 0,
      max_tokens: 900,
      messages: [
        {
          role: "system",
          content:
            '根据安全评审状态为缺证或存在反例的控制提出中文补证建议，禁止做出发布决定。仅输出 JSON 数组，每项形如 {"key":"C0","note":"建议"}。',
        },
        {
          role: "user",
          content: JSON.stringify({
            signals,
            hasBrowser: c.browser,
            hasMemory: c.memory,
            isolated: c.restricted,
          }),
        },
      ],
    }),
  });
  ensure(res.ok, "模型服务不可用", 502);
  const generated = z
    .array(z.object({ key: z.string(), note: z.string().max(400) }))
    .max(12)
    .parse(JSON.parse((await res.json()).choices[0].message.content));
  for (const g of generated) {
    const idx = signals.findIndex((x) => x.key === g.key);
    if (idx >= 0)
      suggestions.push({ claim: tests[idx].id, note: "AI · " + g.note });
  }
  return { source: "模型辅助与规则 · 请人工复核", suggestions };
}
