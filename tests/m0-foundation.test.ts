import { describe, expect, test, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMediaUrl } from "../shared/url-parser";
import { assertStageTransition, DomainStateError, formatTimestamp, maskApiKey } from "../shared/domain";
import { EchoNoteStore } from "../server/db/store";

describe("M0 四平台链接解析器", () => {
  test("解析小宇宙单集链接并剔除多余查询参数", () => {
    const res = parseMediaUrl(
      "https://www.xiaoyuzhoufm.com/episode/abcdef0123456789abcdef01?s=eyJ1IjoiMTIzIn0"
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.platform).toBe("xiaoyuzhou");
      expect(res.value.externalId).toBe("abcdef0123456789abcdef01");
      expect(res.value.normalizedUrl).toBe("https://www.xiaoyuzhoufm.com/episode/abcdef0123456789abcdef01");
    }
  });

  test("解析 YouTube 标准链接、短链与 Shorts", () => {
    const cases = [
      "https://www.youtube.com/watch?v=example1234&t=42s",
      "https://youtu.be/example1234?si=abc",
      "https://www.youtube.com/shorts/example1234",
    ];
    for (const url of cases) {
      const res = parseMediaUrl(url);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.platform).toBe("youtube");
        expect(res.value.externalId).toBe("example1234");
        expect(res.value.normalizedUrl).toBe("https://www.youtube.com/watch?v=example1234");
      }
    }
  });

  test("解析 B站 BV 链接、分 P 与 b23 短链", () => {
    const bv = parseMediaUrl("https://www.bilibili.com/video/BV1xx411c7mD/?p=2&spm_id_from=333");
    expect(bv.ok).toBe(true);
    if (bv.ok) {
      expect(bv.value.platform).toBe("bilibili");
      expect(bv.value.normalizedUrl).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=2");
    }

    const short = parseMediaUrl("【超赞视频】 https://b23.tv/abc1234 复制打开");
    expect(short.ok).toBe(true);
    if (short.ok) {
      expect(short.value.platform).toBe("bilibili");
      expect(short.value.normalizedUrl).toBe("https://b23.tv/abc1234");
    }
  });

  test("从抖音整段分享口令中精准抽取短链与长链", () => {
    const shareText =
      "4.89 复制打开抖音，看看【科技博主的作品】AI 手机评测 https://v.douyin.com/demo1234/ 06/28 q@example.invalid";
    const res = parseMediaUrl(shareText);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.platform).toBe("douyin");
      expect(res.value.normalizedUrl).toBe("https://v.douyin.com/demo1234/");
    }

    const modal = parseMediaUrl("https://www.douyin.com/discover?modal_id=7345678901234567890");
    expect(modal.ok).toBe(true);
    if (modal.ok) {
      expect(modal.value.platform).toBe("douyin");
      expect(modal.value.normalizedUrl).toBe("https://www.douyin.com/video/7345678901234567890");
    }
  });

  test("拒绝空文本、纯文字和不支持的域名", () => {
    expect(parseMediaUrl("   ").ok).toBe(false);
    expect(parseMediaUrl("这不是链接").ok).toBe(false);
    const bad = parseMediaUrl("https://example.com/video/123");
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe("UNSUPPORTED_PLATFORM");
    }
  });
});

describe("M0 状态机与工具函数", () => {
  test("拦截非法状态转移", () => {
    expect(() => assertStageTransition("queued", "resolving")).not.toThrow();
    expect(() => assertStageTransition("queued", "ready")).toThrow(DomainStateError);
    expect(() => assertStageTransition("downloading", "ready")).toThrow(DomainStateError);
  });

  test("时间戳格式化与密钥脱敏", () => {
    expect(formatTimestamp(0)).toBe("00:00");
    expect(formatTimestamp(65_000)).toBe("01:05");
    expect(formatTimestamp(3_661_000)).toBe("1:01:01");
    expect(maskApiKey("sk-1234567890abcd")).toBe("sk-1****abcd");
    expect(maskApiKey("")).toBe("");
  });
});

describe("M0 SQLite 存储层", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("完整条目生命周期、分段追加、多版本总结与脱敏设置", () => {
    const dir = mkdtempSync(join(tmpdir(), "echonote-m0-"));
    tempDirs.push(dir);
    const store = new EchoNoteStore(join(dir, "test.db"));

    const item = store.createItem({
      platform: "xiaoyuzhou",
      sourceUrl: "https://www.xiaoyuzhoufm.com/episode/abcdef0123456789abcdef01",
      externalId: "abcdef0123456789abcdef01",
    });

    store.transitionStage(item.id, "resolving", 10, "解析元数据");
    store.updateMetadata(item.id, {
      title: "测试单集",
      author: "词元之外",
      durationSec: 6627,
    });
    store.transitionStage(item.id, "transcribing", 40, "转写中");

    const appended1 = store.appendSegments(item.id, [
      { startMs: 0, endMs: 4000, text: "第一段话" },
      { startMs: 4000, endMs: 9000, text: "第二段话" },
    ]);
    const appended2 = store.appendSegments(item.id, [{ startMs: 9000, endMs: 14000, text: "第三段话" }]);
    expect(appended1.map((s) => s.seq)).toEqual([1, 2]);
    expect(appended2.map((s) => s.seq)).toEqual([3]);

    const v1 = store.createSummaryVersion({
      itemId: item.id,
      preset: "deep-notes",
      title: "深度纪要",
      instruction: "默认深度纪要",
      content: "## 核心结论\n- 第一条",
      model: "qwen2.5vl:7b",
    });
    const v2 = store.createSummaryVersion({
      itemId: item.id,
      preset: "custom",
      title: "自定义 · Agent 专题",
      instruction: "只关注 Agent",
      content: "## Agent 专题\n- 第二条",
      model: "qwen2.5vl:7b",
    });
    expect(v1.versionNumber).toBe(1);
    expect(v2.versionNumber).toBe(2);

    const trId = store.upsertTranslationStart({
      itemId: item.id,
      targetLang: "en",
      model: "qwen2.5vl:7b",
      totalBatches: 1,
    });
    store.saveTranslationBatch(
      trId,
      [{ seq: 1, startMs: 0, endMs: 4000, sourceText: "第一段话", translatedText: "First line." }],
      1
    );
    store.finishTranslation(trId, "ready");

    const detail = store.getItemDetail(item.id);
    expect(detail?.segments.length).toBe(3);
    expect(detail?.summaries.length).toBe(2);
    expect(detail?.summaries[0]?.versionNumber).toBe(2);
    expect(detail?.translations[0]?.entries[0]?.translatedText).toBe("First line.");

    const updatedSettings = store.updateSettings({ llmApiKey: "sk-secret-998877" });
    expect(updatedSettings.hasLlmApiKey).toBe(true);
    expect(updatedSettings.llmApiKeyMasked).toBe("sk-s****8877");
    expect(store.getSettings().llmApiKey).toBe("sk-secret-998877");

    store.updateSettings({ llmModel: "gpt-4.1-mini" });
    expect(store.getSettings().llmApiKey).toBe("sk-secret-998877");
    expect(store.getSettings().llmModel).toBe("gpt-4.1-mini");

    store.updateSettings({ llmApiKey: "" });
    expect(store.getSettings().llmApiKey).toBe("");

    expect(store.deleteItem(item.id)).toBe(true);
    expect(store.getItemDetail(item.id)).toBeNull();
    store.close();
  });
});
