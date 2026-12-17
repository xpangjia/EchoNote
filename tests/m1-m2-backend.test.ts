import { parseMediaUrl } from "../shared/url-parser";
import { describe, expect, test, afterEach, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectLanguageFromText,
  mergeCompactSegments,
  parseVttOrSrtToSegments,
  resolveMediaMetadata,
  sanitizeShownotesHtml,
} from "../server/adapters/platforms/resolver";
import {
  cleanAndShiftWhisperUnits,
  RepetitiveTranscriptError,
  transcribeAudioInChunks,
} from "../server/adapters/asr/transcriber";
import {
  assembleAcceptedTranslations,
  buildSummaryTitle,
  buildTranslationMessages,
  parseTranslationBatchOutput,
  partitionTranslationBatch,
  translationMaxTokens,
  translationTextAccepted,
} from "../server/adapters/llm/client";
import { TARGET_LANGUAGE_REGISTRY, TARGET_LANGUAGES } from "../shared/domain";
import { DEFAULT_APP_SETTINGS, EchoNoteStore } from "../server/db/store";
import { createApp } from "../server/app";

describe("M1/M2 纯逻辑单元测试", () => {
  test("解析 WebVTT 字幕并合并自然段", () => {
    const vtt = `WEBVTT

00:00:00.000 --> 00:00:03.200
Hello everyone, welcome to the talk.

00:00:03.200 --> 00:00:03.500
Hello everyone, welcome to the talk.

00:00:03.500 --> 00:00:07.800
Today we discuss <b>AI Agents</b> &amp; hardware.
`;
    const segs = parseVttOrSrtToSegments(vtt);
    expect(segs.length).toBeGreaterThan(0);
    expect(segs[0]?.text).toContain("AI Agents & hardware.");
    expect(segs[0]?.startMs).toBe(0);
  });

  test("清洗 Whisper 静音幻觉并正确叠加切片偏移毫秒", () => {
    const shifted = cleanAndShiftWhisperUnits(
      [
        { startMs: 0, endMs: 1200, text: "请不吝点赞订阅转发打赏支持明镜" },
        { startMs: 1500, endMs: 4200, text: "今天聊聊 Agent 的生态增量。" },
        { startMs: 4300, endMs: 5000, text: "今天聊聊 Agent 的生态增量。" },
      ],
      300_000
    );
    expect(shifted.length).toBe(1);
    expect(shifted[0]?.startMs).toBe(301_500);
    expect(shifted[0]?.endMs).toBe(304_200);
  });

  test("Whisper 在连续的长时间窗里只重复一句时暂停转写，不生成伪文稿", () => {
    const repeated = Array.from({ length: 6 }, (_, i) => ({
      startMs: i * 30_000,
      endMs: i * 30_000 + 29_980,
      text: "So, let's get started.",
    }));
    expect(() => cleanAndShiftWhisperUnits(repeated, 0)).toThrow(/重复/);
    const tail = { ...repeated[0]!, startMs: 180_000, endMs: 185_000 };
    expect(() => cleanAndShiftWhisperUnits([...repeated, tail], 0)).toThrow(/重复/);
    expect(cleanAndShiftWhisperUnits([...repeated, { ...tail, text: "Good morning." }], 0).at(-1)?.text).toBe(
      "Good morning."
    );
    const spaced = repeated.filter((_, i) => i % 2 === 0);
    spaced[1] = { ...spaced[1]!, text: "  SO let's get started! " };
    expect(() => cleanAndShiftWhisperUnits(spaced, 300_000)).toThrow(/重复/);
  });

  test("Whisper 保留独立的短促口令和穿插在正文中的重复句", () => {
    const cues = [0, 900, 60_000, 120_000].map((startMs) => ({
      startMs,
      endMs: startMs + 800,
      text: "开始！",
    }));
    expect(cleanAndShiftWhisperUnits(cues, 0)).toEqual(cues);
    const lines = ["欢迎回来。", "这一期聊春天。", "欢迎回来。"].map((text, i) => ({
      startMs: i * 30_000,
      endMs: i * 30_000 + 29_980,
      text,
    }));
    expect(cleanAndShiftWhisperUnits(lines, 0)).toEqual(lines);
  });

  test("正常对话中夹杂成串的秒级循环也须拦截，保留短暂跟读和间隔较长的同句", () => {
    const loop = Array.from({ length: 18 }, (_, i) => ({
      startMs: (i + 1) * 1000,
      endMs: (i + 2) * 1000,
      text: i % 2 ? "湖边有光。" : "湖边有光！",
    }));
    const intro = { startMs: 0, endMs: 1000, text: "请听。" };
    const outro = { startMs: 19000, endMs: 20000, text: "晚安。" };
    expect(() => cleanAndShiftWhisperUnits([intro, ...loop, outro], 0)).toThrow(RepetitiveTranscriptError);
    expect(cleanAndShiftWhisperUnits(loop.slice(0, 4), 0)).toEqual(loop.slice(0, 4));
    const spaced = loop.map((u) => ({ ...u, startMs: u.startMs * 6, endMs: u.endMs * 6 }));
    expect(cleanAndShiftWhisperUnits(spaced, 0)).toEqual(spaced);
  });

  test("Whisper 多人轮读同一长句时保留独立时间轴，去掉零时长和失真的重复", () => {
    const text = "The waves rolled softly over the sand in the morning.";
    const timestamps = [0, 3500, 7000, 8000, 8000, 12_000];
    const rows = timestamps.slice(1).map((endMs, i) => ({ startMs: timestamps[i]!, endMs, text }));
    const shifted = cleanAndShiftWhisperUnits(rows, 300_000);
    expect(shifted.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [300_000, 303_500],
      [303_500, 307_000],
      [308_000, 312_000],
    ]);
    const merged = mergeCompactSegments(shifted, 24_000, 190, true);
    expect(merged.map((row) => row.text)).toEqual([text, text, text]);
    expect(mergeCompactSegments(shifted)).toHaveLength(1);
    const intro = { startMs: 299_000, endMs: 300_000, text: "请跟读。" };
    const outro = { startMs: 312_000, endMs: 313_000, text: "结束。" };
    const separated = mergeCompactSegments([intro, ...shifted, outro], 24_000, 190, true);
    expect(separated.map((row) => row.text)).toEqual([intro.text, text, text, text, outro.text]);
  });

  test("翻译输出解析同时兼容标准 JSON 与编号行格式", () => {
    const batch = [
      { seq: 1, startMs: 0, endMs: 2000, text: "第一句" },
      { seq: 2, startMs: 2000, endMs: 4000, text: "第二句" },
    ];
    const fromJson = parseTranslationBatchOutput(
      '```json\n[{"seq":1,"text":"First sentence."},{"seq":2,"text":"Second sentence."}]\n```',
      batch
    );
    expect(fromJson.get(1)).toBe("First sentence.");
    expect(fromJson.get(2)).toBe("Second sentence.");

    const fromLines = parseTranslationBatchOutput("1. Line one\n2: Line two", batch);
    expect(fromLines.get(1)).toBe("Line one");
    expect(fromLines.get(2)).toBe("Line two");
  });

  test("语种识别、总结标题生成与 Shownotes HTML XSS 清洗", () => {
    expect(detectLanguageFromText("这是一段关于 AI Agent 与硬件生态的中文播客内容。")).toBe("zh");
    expect(detectLanguageFromText("This podcast discusses AI Agents and hardware ecosystems.")).toBe("en");
    expect(buildSummaryTitle("action-list", "")).toBe("行动清单");
    expect(buildSummaryTitle("custom", "只提炼关于硬件与端侧AI的机会")).toBe(
      "定制 · 只提炼关于硬件与端侧AI的机会"
    );

    const dirty =
      '<p onclick="alert(1)">安全正文</p><script>alert(2)</script><a href="javascript:evil()">bad</a><a href="https://example.com">ok</a><img src="https://image.xyzcdn.net/a.jpg" onerror="x()" />';
    const safe = sanitizeShownotesHtml(dirty) ?? "";
    expect(safe).toContain("<p>安全正文</p>");
    expect(safe).not.toContain("<script");
    expect(safe).not.toContain("onclick");
    expect(safe).not.toContain("onerror");
    expect(safe).not.toContain("javascript:");
    expect(safe).toContain('href="https://example.com"');
    expect(safe).toContain("/api/proxy/image?url=");
  });
});

test("本机只重识别循环区间并保留前后对话，重识别失败时不写入进度", async () => {
  const dir = mkdtempSync(join(tmpdir(), "echonote-loop-"));
  const model = join(dir, "model.bin");
  writeFileSync(model, "test");
  const processes: { spawn(cmd: string[], opts: { stdout: "pipe"; stderr: "pipe" }): unknown } = Bun;
  const spawn = spyOn(processes, "spawn");
  const loop = Array.from({ length: 20 }, (_, i) => ({
    offsets: { from: i * 1000, to: (i + 1) * 1000 },
    text: i < 10 ? "河边的灯。" : "河畔的灯。",
  }));
  const initial = [
    { offsets: { from: 0, to: 30000 }, text: "日落。" },
    ...loop.map(({ offsets, text }, i) => ({
      offsets: { from: 30000 + offsets.from, to: 30000 + offsets.to },
      text: i === 8 ? "河畔的灯。" : text,
    })),
    { offsets: { from: 50000, to: 60000 }, text: "日出。" },
  ];
  let calls = 0;
  const cuts: number[][] = [];
  let recovered = [{ offsets: { from: 0, to: 20000 }, text: "月亮升起。" }];
  spawn.mockImplementation((cmd) => {
    if (cmd[0] === "ffmpeg") {
      cuts.push([Number(cmd[cmd.indexOf("-ss") + 1]), Number(cmd[cmd.indexOf("-t") + 1])]);
    }
    if (cmd[0] === "whisper-cli") {
      const transcription = ++calls === 1 ? initial : recovered;
      writeFileSync(cmd[cmd.indexOf("-of") + 1]! + ".json", JSON.stringify({ transcription }));
    }
    return {
      stdout: new Response(cmd[0] === "ffprobe" ? "360" : "").body!,
      stderr: new Response("").body!,
      exited: Promise.resolve(0),
    };
  });
  const saved: unknown[] = [];
  const run = () =>
    transcribeAudioInChunks({
      sourceAudioPath: join(dir, "source.m4a"),
      workDir: dir,
      titleHint: "山水",
      settings: { ...DEFAULT_APP_SETTINGS, asrProvider: "local_whisper", whisperModelPath: model },
      durationSecHint: 360,
      startFromSec: 300,
      onChunkDone: ({ endSec, segments }) => saved.push({ endSec, segments }),
    });
  try {
    await run();
    expect(cuts).toEqual([
      [300, 60],
      [30, 20],
    ]);
    expect(saved).toEqual([
      {
        endSec: 360,
        segments: [
          { startMs: 300000, endMs: 330000, text: "日落。" },
          { startMs: 330000, endMs: 350000, text: "月亮升起。" },
          { startMs: 350000, endMs: 360000, text: "日出。" },
        ],
      },
    ]);
    for (const failure of [loop, []]) {
      recovered = failure;
      calls = 0;
      await expect(run()).rejects.toBeInstanceOf(RepetitiveTranscriptError);
      expect(calls).toBe(2);
      expect(saved).toHaveLength(1);
    }

    calls = 0;
    cuts.length = 0;
    saved.length = 0;
    recovered = [{ offsets: { from: 0, to: 10000 }, text: "星光。" }];
    initial.splice(
      0,
      initial.length,
      ...loop.slice(0, 10),
      { offsets: { from: 10000, to: 50000 }, text: "保留原声中的对话。" },
      ...loop.slice(10).map(({ offsets, text }) => ({
        offsets: { from: 40000 + offsets.from, to: 40000 + offsets.to },
        text,
      }))
    );
    await run();
    expect(cuts).toEqual([
      [300, 60],
      [0, 10],
      [50, 10],
    ]);
    expect(saved).toEqual([
      {
        endSec: 360,
        segments: [
          { startMs: 300000, endMs: 310000, text: "星光。" },
          { startMs: 310000, endMs: 350000, text: "保留原声中的对话。" },
          { startMs: 350000, endMs: 360000, text: "星光。" },
        ],
      },
    ]);
  } finally {
    spawn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("翻译稿语言契约", () => {
  const reproBatch = [
    {
      seq: 1,
      startMs: 0,
      endMs: 4000,
      text: "The answer is, wow, there are a lot of problems with companies and a lot of problems with government.",
    },
    {
      seq: 2,
      startMs: 4000,
      endMs: 8000,
      text: "Dario Amodei, thank you for having us here at your headquarters in San Francisco.",
    },
  ];
  const englishPolish =
    "The answer is: Wow, there are a lot of problems with companies and a lot of problems with government.";

  test("四种目标语言都带输出约束，精校中文和中文都要求简体中文", () => {
    for (const lang of TARGET_LANGUAGES) {
      const cfg = TARGET_LANGUAGE_REGISTRY[lang];
      expect(cfg.outputRule.length).toBeGreaterThan(10);
      expect(["zh", "en", "ja"]).toContain(cfg.script);
    }
    expect(TARGET_LANGUAGE_REGISTRY.zh.script).toBe("zh");
    expect(TARGET_LANGUAGE_REGISTRY["zh-polish"].script).toBe("zh");
    expect(TARGET_LANGUAGE_REGISTRY.en.script).toBe("en");
    expect(TARGET_LANGUAGE_REGISTRY.ja.script).toBe("ja");
    expect(TARGET_LANGUAGE_REGISTRY.zh.outputRule).toContain("简体中文");
    expect(TARGET_LANGUAGE_REGISTRY["zh-polish"].outputRule).toContain("简体中文");
    expect(TARGET_LANGUAGE_REGISTRY["zh-polish"].outputRule).toContain("禁止");
    expect(TARGET_LANGUAGE_REGISTRY["zh-polish"].outputRule).toContain("英文");
  });

  test("发给模型的精校中文消息带上简体中文约束，重试时点明不要沿用源文语言", () => {
    const rule = TARGET_LANGUAGE_REGISTRY["zh-polish"].outputRule;
    const first = buildTranslationMessages("zh-polish", reproBatch);
    const blob = first.map((m) => m.content).join("\n");
    expect(blob).toContain(rule);
    expect(blob).toContain("简体中文");
    expect(first.every((m) => m.content.includes("精校润色为流畅书面简体中文：修正语音识别"))).toBe(false);

    const retry = buildTranslationMessages("zh-polish", reproBatch, 1);
    expect(retry.map((m) => m.content).join("\n")).toContain("不要沿用源文的语言");
  });

  test("英文润色句和缺段不能当成中文译文，短专名和真正的中文可以", () => {
    const script = TARGET_LANGUAGE_REGISTRY["zh-polish"].script;
    expect(translationTextAccepted(script, englishPolish)).toBe(false);
    expect(translationTextAccepted(script, "答案是：公司和政府都有很多问题。")).toBe(true);
    expect(translationTextAccepted(script, "请配置 API Key 之后再试。")).toBe(true);
    expect(translationTextAccepted(script, "API")).toBe(true);
    expect(translationTextAccepted(script, "OK")).toBe(true);
    expect(translationTextAccepted("en", "这是一整句中文，不能当成英文译文。")).toBe(false);
    expect(translationTextAccepted("en", englishPolish)).toBe(true);
    expect(translationTextAccepted("ja", englishPolish)).toBe(false);
    expect(translationTextAccepted("ja", "答えは、企業にも政府にも問題が多い。")).toBe(true);

    const parsed = new Map<number, string>([[1, englishPolish]]);
    const { accepted, rejected } = partitionTranslationBatch(script, reproBatch, parsed);
    expect(accepted.size).toBe(0);
    expect(rejected.map((s) => s.seq)).toEqual([1, 2]);

    const entries = assembleAcceptedTranslations(
      reproBatch,
      new Map([[1, "答案是：公司和政府都有很多问题。"]])
    );
    expect(entries.map((e) => e.seq)).toEqual([1]);
    expect(entries[0]?.translatedText).toContain("公司");
    expect(entries.some((e) => e.translatedText === e.sourceText)).toBe(false);
  });

  test("译文额度随批次变长，上限 8192", () => {
    expect(translationMaxTokens(reproBatch)).toBeGreaterThanOrEqual(2400);
    expect(translationMaxTokens(reproBatch)).toBeLessThanOrEqual(8192);
    const longBatch = Array.from({ length: 6 }, (_, i) => ({
      seq: i + 1,
      startMs: 0,
      endMs: 1000,
      text: "word ".repeat(800),
    }));
    expect(translationMaxTokens(longBatch)).toBe(8192);
  });
});

describe("M1/M2 HTTP 接口集成测试（随机本机端口）", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  test("健康检查、边界校验、条目读写、导出与脱敏设置全链路", async () => {
    const dir = mkdtempSync(join(tmpdir(), "echonote-api-"));
    const store = new EchoNoteStore(join(dir, "test.db"));
    const { app } = createApp({ store, autoStartPipeline: false });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });

    cleanups.push(() => {
      server.stop(true);
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const base = server.url.origin;

    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);
    expect(health.capabilities.ffmpegAvailable).toBe(Boolean(Bun.which("ffmpeg")));
    expect(health.capabilities.whisperCliAvailable).toBe(Boolean(Bun.which("whisper-cli")));

    const badRes = await fetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "https://unsupported.example.com/123" }),
    });
    expect(badRes.status).toBe(400);

    const createRes = await fetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: "https://www.xiaoyuzhoufm.com/episode/abcdef0123456789abcdef01",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { item: { id: string; platform: string } };
    expect(created.item.platform).toBe("xiaoyuzhou");

    const earlyTranslate = await fetch(`${base}/api/items/${created.item.id}/translations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetLang: "en", async: true }),
    });
    expect(earlyTranslate.status).toBe(409);

    store.updateMetadata(created.item.id, { title: "实测单集", author: "词元之外", durationSec: 120 });
    store.appendSegments(created.item.id, [{ startMs: 0, endMs: 5000, text: "测试原文段落。" }]);
    store.createSummaryVersion({
      itemId: created.item.id,
      preset: "deep-notes",
      title: "深度纪要",
      instruction: "默认",
      content: "## 结论\n- [00:00] 测试结论",
      model: "qwen2.5vl:7b",
    });

    const exportMd = await fetch(`${base}/api/items/${created.item.id}/export?type=summary`).then((r) =>
      r.text()
    );
    expect(exportMd).toContain("# 实测单集");
    expect(exportMd).toContain("测试结论");

    const proxyBlocked = await fetch(`${base}/api/proxy/image?url=http://127.0.0.1:22602/api/health`);
    expect(proxyBlocked.status).toBe(403);

    const evilSuffixBlocked = await fetch(`${base}/api/proxy/image?url=https://evilxyzcdn.net/a.jpg`);
    expect(evilSuffixBlocked.status).toBe(403);

    const csrfBlocked = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ llmBaseUrl: "https://evil.example.com" }),
    });
    expect(csrfBlocked.status).toBe(403);

    const setRes = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ llmApiKey: "sk-test-1234567890" }),
    }).then((r) => r.json());
    expect(setRes.settings.hasLlmApiKey).toBe(true);
    expect(setRes.settings.llmApiKeyMasked).toBe("sk-t****7890");
  });

  test("服务重启时自动将遗留活跃任务恢复为可重试失败态", () => {
    const dir = mkdtempSync(join(tmpdir(), "echonote-recover-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = join(dir, "recover.db");

    const store1 = new EchoNoteStore(dbPath);
    const created = store1.createItem({
      platform: "xiaoyuzhou",
      sourceUrl: "https://www.xiaoyuzhoufm.com/episode/abc123",
      externalId: "abc123",
    });
    store1.transitionStage(created.id, "resolving", 10, "解析中");
    store1.close();

    const store2 = new EchoNoteStore(dbPath);
    const recovered = store2.getItemDetail(created.id);
    expect(recovered?.stage).toBe("failed");
    expect(recovered?.errorCode).toBe("SERVER_RESTARTED");
    store2.close();
  });

  test.skipIf(process.env.ECHONOTE_LIVE_TESTS !== "1" || !process.env.ECHONOTE_SAMPLE_URL)(
    "真实解析授权样本元数据",
    async () => {
      const parsed = parseMediaUrl(process.env.ECHONOTE_SAMPLE_URL!);
      if (!parsed.ok || !["xiaoyuzhou", "youtube", "bilibili"].includes(parsed.value.platform))
        throw new Error("请提供受支持的样本链接");
      const dir = mkdtempSync(join(tmpdir(), "echonote-live-"));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
      const meta = await resolveMediaMetadata(parsed.value.platform, parsed.value.normalizedUrl, dir);
      expect(meta.title.length).toBeGreaterThan(0);
      expect(meta.platform).toBe(parsed.value.platform);
    }
  );
});
