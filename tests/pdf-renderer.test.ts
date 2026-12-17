import { expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderPdf } from "../server/services/pdf-renderer";

test("PDF 渲染拒绝并发，取消或浏览器不可用后可以重新发起，错误中不含本机路径", async () => {
  const previous = process.env.CHROME_PATH;
  process.env.CHROME_PATH = join(tmpdir(), crypto.randomUUID(), "private-browser");
  try {
    const signal = new AbortController().signal;
    const first = renderPdf("<p>第一份</p>", signal);
    await expect(renderPdf("<p>第二份</p>", signal)).rejects.toMatchObject({ status: 409 });
    await expect(first).rejects.toMatchObject({
      status: 503,
      message: expect.not.stringContaining("private-browser"),
    });
    await expect(renderPdf("<p>取消</p>", AbortSignal.abort())).rejects.toMatchObject({ status: 409 });
    await expect(renderPdf("<p>重试</p>", signal)).rejects.toMatchObject({ status: 503 });
  } finally {
    if (previous === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = previous;
  }
});
