import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ModelProbeResult } from "../shared/domain";
import { engineStatus, translationSettings } from "../shared/engines";
import { EchoNoteStore } from "../server/db/store";
import { createApp } from "../server/app";

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "echonote-credentials-"));
  const path = join(dir, "test.db");
  const store = new EchoNoteStore(path);
  const db = new Database(path);
  const { app } = createApp({ store });
  const entries = new Map<string, string>();
  const vault: typeof Bun.secrets = {
    async get({ name }) {
      return entries.get(name) ?? null;
    },
    async set({ name, value }) {
      entries.set(name, value);
    },
    async delete({ name }) {
      return entries.delete(name);
    },
  };
  return {
    store,
    vault,
    db,
    path,
    entries,
    app,
    contents: () => JSON.stringify(db.query("SELECT * FROM app_settings").all()),
    probe: async (body: unknown): Promise<ModelProbeResult> =>
      (
        await app.request("/api/settings/test", { method: "POST", body: JSON.stringify(body) })
      ).json() as Promise<ModelProbeResult>,
    [Symbol.dispose]() {
      db.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("新密钥只在当前服务会话有效，三个连接单独授权", () => {
  using ctx = sandbox();
  const { store } = ctx;
  const view = store.updateSettings({
    llmProvider: "openai_compatible",
    llmBaseUrl: "https://one.example",
    llmApiKey: "session-llm",
    asrProvider: "openai_compatible",
    asrApiKey: "session-asr",
    translationProvider: "openai_compatible",
    translationBaseUrl: "https://two.example",
    translationModel: "two",
    translationApiKey: "session-translation",
  });
  expect(view.credentials).toEqual({ llm: "session", asr: "session", translation: "session" });
  expect(JSON.stringify(view)).not.toContain("session-");
  expect(ctx.contents()).not.toContain("session-");
  expect(translationSettings(store.getSettings())).toMatchObject({
    llmApiKey: "session-translation",
    llmModel: "two",
  });
  expect(store.settingsWith({ translationProvider: "anthropic" }).translationApiKey).toBe("");
  expect(store.settingsWith({ translationBaseUrl: "https://one.example" }).translationApiKey).toBe("");
  expect(store.settingsWith({ llmBaseUrl: "https://one.example/" }).llmApiKey).toBe("session-llm");
  const restart = new EchoNoteStore(ctx.path);
  try {
    expect(restart.getPublicSettings().credentials).toEqual({
      llm: "none",
      asr: "none",
      translation: "none",
    });
    expect(restart.getSettings().translationModel).toBe("two");
  } finally {
    restart.close();
  }
});

test("旧明文绝不自动写回，迁移失败不丢密钥，系统凭据须显式解锁和删除", async () => {
  using ctx = sandbox();
  const { store, db, vault, entries } = ctx;
  db.exec(
    "INSERT OR REPLACE INTO app_settings (key,value) VALUES ('llmProvider','openai_compatible'),('llmApiKey','legacy-value')"
  );
  expect(store.getPublicSettings().credentials?.llm).toBe("legacy");
  expect(store.getSettings().translationProvider).toBe("inherit");
  expect(translationSettings(store.getSettings()).llmApiKey).toBe("legacy-value");
  await expect(
    store.changeCredential("llm", "remember", {
      ...vault,
      async set() {
        throw new Error("failed to store legacy-value");
      },
    })
  ).rejects.toThrow("系统凭据");
  expect(store.getSettings().llmApiKey).toBe("legacy-value");
  const remembering = store.changeCredential("llm", "remember", vault);
  expect(() => store.updateSettings({ llmModel: "conflicting" })).toThrow();
  expect((await remembering).credentials?.llm).toBe("system");
  expect(ctx.contents()).not.toContain("legacy-value");
  expect(entries.size).toBe(1);
  const restart = new EchoNoteStore(ctx.path);
  try {
    expect(restart.getPublicSettings().credentials?.llm).toBe("locked");
    expect(restart.getSettings().llmApiKey).toBe("");
    expect(() => restart.updateSettings({ llmBaseUrl: "https://another.example" })).toThrow("移除");
    expect((await restart.changeCredential("llm", "unlock", vault)).hasLlmApiKey).toBe(true);
    expect(restart.settingsWith({ llmProvider: "anthropic" }).llmApiKey).toBe("");
    expect(restart.settingsWith({ llmModel: "new-model" }).llmApiKey).toBe("legacy-value");
    expect((await restart.changeCredential("llm", "forget", vault)).hasLlmApiKey).toBe(false);
    expect(entries.size).toBe(0);
  } finally {
    restart.close();
  }
});

test("服务列表、双段翻译、文字测试只请求所选的模拟服务一次，拒绝沿用其他服务密钥", async () => {
  using ctx = sandbox();
  const calls: string[] = [];
  let translated = '[{"seq":2,"text":"请开门。"},{"seq":1,"text":"列车到站。"}]';
  function service(id: string) {
    return Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        calls.push([id, path, request.headers.get("authorization")].join(" "));
        if (path === "/v1/models") return Response.json({ data: [{ id, context_length: 8192 }] });
        if (path === "/v1/chat/completions")
          return Response.json({ choices: [{ message: { content: id === "one" ? "就绪" : translated } }] });
        return new Response("", { status: 404 });
      },
    });
  }
  const one = service("one");
  const two = service("two");
  try {
    const settings = ctx.store.updateSettings({
      llmProvider: "openai_compatible",
      llmBaseUrl: one.url.href + "v1",
      llmApiKey: "key-one",
      llmModel: "one",
      translationProvider: "openai_compatible",
      translationBaseUrl: two.url.href + "v1",
      translationApiKey: "key-two",
      translationModel: "two",
    });
    const caps = (await (await ctx.app.request("/api/settings")).json()).capabilities;
    expect(engineStatus("translation", { ...settings, hasTranslationApiKey: false }, caps).state).toBe(
      "missing"
    );
    expect(engineStatus("llm", settings, caps).state).toBe("configured");
    expect((await ctx.probe({ task: "translation", translationBaseUrl: one.url.href + "v1" })).ok).toBe(
      false
    );
    expect((await ctx.probe({ task: "llm", list: true, llmBaseUrl: two.url.href + "v1" })).ok).toBe(false);
    expect(calls).toEqual([]);
    expect((await ctx.probe({ task: "translation", list: true })).models).toEqual([
      { id: "two", context: 8192 },
    ]);
    expect((await ctx.probe({})).characters).toBe(2);
    expect((await ctx.probe({ task: "translation" })).count).toBe(2);
    const note = ctx.store.importSubtitles(
      "Sample",
      [
        { seq: 1, startMs: 0, endMs: 900, text: "Train is here." },
        { seq: 2, startMs: 1000, endMs: 2000, text: "Please open the door." },
      ],
      "en"
    );
    const actual = await ctx.app.request("/api/items/" + note.id + "/translations", {
      method: "POST",
      body: JSON.stringify({ targetLang: "zh" }),
    });
    expect(actual.status).toBe(201);
    expect(ctx.store.getItemDetail(note.id)?.translations[0]?.model).toBe("two");
    translated = '[{"seq":2,"text":"请开门。"},{"seq":3,"text":"列车到站。"}]';
    expect((await ctx.probe({ task: "translation" })).ok).toBe(false);
    expect(calls).toEqual([
      "two /v1/models Bearer key-two",
      "one /v1/chat/completions Bearer key-one",
      "two /v1/chat/completions Bearer key-two",
      "two /v1/chat/completions Bearer key-two",
      "two /v1/chat/completions Bearer key-two",
    ]);
    for (const bad of [
      "https://user:" + "secret@example.com",
      "https://example.com?token=fake",
      "file:" + "///tmp",
    ]) {
      const response = await ctx.app.request("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ llmBaseUrl: bad }),
      });
      expect(response.status).toBe(400);
    }
  } finally {
    one.stop(true);
    two.stop(true);
  }
});

function oneSecond() {
  const sample = Buffer.alloc(32044);
  sample.write("RIFF", 0);
  sample.writeUInt32LE(sample.length - 8, 4);
  sample.write("WAVEfmt ", 8);
  sample.writeUInt32LE(16, 16);
  sample.writeUInt16LE(1, 20);
  sample.writeUInt16LE(1, 22);
  sample.writeUInt32LE(16000, 24);
  sample.writeUInt32LE(32000, 28);
  sample.writeUInt16LE(2, 32);
  sample.writeUInt16LE(16, 34);
  sample.write("data", 36);
  sample.writeUInt32LE(32000, 40);
  return sample.toString("base64");
}

test("仅明确提交受控短 WAV 才能测试转写，不把合成时间当成原生时间戳", async () => {
  using ctx = sandbox();
  const calls: number[] = [];
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (
        new URL(req.url).pathname !== "/v1/audio/transcriptions" ||
        req.headers.get("authorization") !== "Bearer demo-asr"
      )
        return new Response("", { status: 401 });
      const form = await req.formData();
      const sample = form.get("file") as File;
      if (form.get("response_format") !== "verbose_json" || sample.name !== "sample.wav")
        return new Response("", { status: 400 });
      calls.push(sample.size);
      if (calls.length === 1) return Response.json({ text: "样例" });
      return Response.json({ segments: [{ text: "样例", start: 0, end: calls.length === 2 ? 0.8 : 100 }] });
    },
  });
  try {
    ctx.store.updateSettings({
      asrProvider: "openai_compatible",
      asrBaseUrl: fake.url.href + "v1",
      asrApiKey: "demo-asr",
      asrModel: "whisper-1",
    });
    expect((await ctx.probe({ task: "asr", sample: "invalid" })).ok).toBe(false);
    expect(calls).toEqual([]);
    const input = { task: "asr", sample: oneSecond() };
    expect(await ctx.probe(input)).toMatchObject({ ok: true, count: 1, timestamps: false });
    expect(await ctx.probe(input)).toMatchObject({ ok: true, count: 1, timestamps: true });
    expect(await ctx.probe(input)).toMatchObject({ ok: true, count: 1, timestamps: false });
    expect(calls).toEqual([32044, 32044, 32044]);
  } finally {
    fake.stop(true);
  }
});
