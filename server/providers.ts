import { z } from "zod";
import { ensure } from "./engine";

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
const provider = z
  .object({
    id: name,
    scope: z.string().min(1),
    deployment: name,
    kind: z.enum(["openai", "anthropic", "gemini"]),
    origin: z
      .string()
      .url()
      .refine((s) => s.startsWith("https://") && new URL(s).origin === s),
    model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/),
    key: z.string().regex(/^[!-~]{8,1024}$/),
  })
  .strict()
  .refine((p) => p.kind !== "gemini" || name.safeParse(p.model).success);
export type Provider = z.infer<typeof provider>;
export function providers(raw: string | undefined, demo: boolean) {
  let list: Provider[];
  try {
    list = z
      .array(provider)
      .max(256)
      .parse(JSON.parse(raw || "[]"));
  } catch {
    throw Error("MODEL_PROVIDERS 配置格式无效");
  }
  ensure(!demo || !list.length, "演示环境禁止配置外部模型");
  ensure(
    new Set(list.map((x) => x.id)).size === list.length,
    "模型目标标识重复",
  );
  return list;
}
export function target(p: Provider) {
  return { id: p.id, kind: p.kind, origin: p.origin, model: p.model };
}
const count = z.number().int().min(0).max(100000000);
const positive = count.positive();
function metering(input: unknown, output: unknown, total?: unknown) {
  const i = positive.parse(input),
    o = positive.parse(output);
  if (total !== undefined)
    ensure(positive.parse(total) === i + o, "用量不一致");
  return { input: i, output: o };
}
function single(items: any) {
  ensure(Array.isArray(items) && items.length === 1, "只接受一个文本结果");
  return items[0];
}
const text = z
  .string()
  .min(1)
  .max(64000)
  .refine((v) => !!v.trim());
function parse(kind: Provider["kind"], r: any) {
  if (kind === "openai") {
    const c = single(r.choices),
      u = r.usage;
    ensure(
      c.finish_reason === "stop" &&
        c.message.role === "assistant" &&
        !c.message.tool_calls &&
        !c.message.function_call &&
        !c.message.refusal,
      "非纯文本结果",
    );
    return {
      text: text.parse(c.message.content),
      ...metering(
        u.prompt_tokens,
        u.completion_tokens,
        positive.parse(u.total_tokens),
      ),
    };
  }
  if (kind === "anthropic") {
    const part = single(r.content),
      u = r.usage;
    ensure(
      r.stop_reason === "end_turn" &&
        r.role === "assistant" &&
        part.type === "text",
      "非纯文本结果",
    );
    return {
      text: text.parse(part.text),
      ...metering(
        count.parse(u.input_tokens) +
          count.parse(u.cache_creation_input_tokens ?? 0) +
          count.parse(u.cache_read_input_tokens ?? 0),
        u.output_tokens,
      ),
    };
  }
  const c = single(r.candidates),
    part = single(c.content.parts),
    u = r.usageMetadata;
  ensure(
    c.finishReason === "STOP" &&
      c.content.role === "model" &&
      !part.thought &&
      Object.keys(part).every((k) => k === "text" || k === "thoughtSignature"),
    "非纯文本结果",
  );
  return {
    text: text.parse(part.text),
    ...metering(
      u.promptTokenCount,
      positive.parse(u.candidatesTokenCount) +
        count.parse(u.thoughtsTokenCount ?? 0),
      positive.parse(u.totalTokenCount),
    ),
  };
}
export async function complete(
  p: Provider,
  prompt: string,
  max: number,
  transport = fetch,
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const messages = [{ role: "user", content: prompt }];
  let path: string, body: object;
  if (p.kind === "openai") {
    path = "/v1/chat/completions";
    headers.authorization = "Bearer " + p.key;
    body = {
      model: p.model,
      messages,
      max_completion_tokens: max,
      stream: false,
    };
  } else if (p.kind === "anthropic") {
    path = "/v1/messages";
    headers["x-api-key"] = p.key;
    headers["anthropic-version"] = "2023-06-01";
    body = { model: p.model, messages, max_tokens: max, stream: false };
  } else {
    path = "/v1beta/models/" + p.model + ":generateContent";
    headers["x-goog-api-key"] = p.key;
    body = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: max, candidateCount: 1 },
    };
  }
  const res = await transport(p.origin + path, {
    headers,
    method: "POST",
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(7000),
  });
  const reader = res.body?.getReader();
  ensure(reader, "模型服务无响应");
  try {
    ensure(
      res.status === 200 &&
        res.headers.get("content-type")?.split(";")[0].trim() ===
          "application/json",
      "模型响应无效",
    );
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      ensure(length <= 512 * 1024, "响应过大");
      chunks.push(value);
    }
    return parse(
      p.kind,
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      ),
    );
  } finally {
    await reader.cancel().catch(() => {});
  }
}
