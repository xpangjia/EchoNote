import type { ParsedSourceUrl, Platform } from "./domain";

export type UrlParseResult =
  | { ok: true; value: ParsedSourceUrl }
  | {
      ok: false;
      code: "EMPTY_INPUT" | "NO_URL_FOUND" | "UNSUPPORTED_PLATFORM" | "INVALID_URL";
      message: string;
    };

interface PlatformMatcher {
  platform: Platform;
  match: (url: URL) => { normalizedUrl: string; externalId: string | null } | null;
}

const MATCHERS: readonly PlatformMatcher[] = [
  {
    platform: "wechat",
    match(url) {
      const code = url.hostname === "weixin.qq.com"
        ? url.pathname.match(/^\/sph\/([A-Za-z0-9_-]+)\/?$/)?.[1]
        : url.hostname === "channels.weixin.qq.com" && url.pathname === "/finder-preview/pages/sph"
          ? url.searchParams.get("id")
          : null;
      if (!code || !/^[A-Za-z0-9_-]{1,128}$/.test(code)) return null;
      return { normalizedUrl: "https://weixin.qq.com/sph/" + code, externalId: code };
    },
  },
  {
    platform: "xiaoyuzhou",
    match: (url) => {
      const host = url.hostname.toLowerCase();
      if (!(host === "xiaoyuzhoufm.com" || host.endsWith(".xiaoyuzhoufm.com"))) return null;
      const epMatch = url.pathname.match(/\/episode\/([a-zA-Z0-9]+)/);
      if (epMatch?.[1]) {
        return {
          normalizedUrl: `https://www.xiaoyuzhoufm.com/episode/${epMatch[1]}`,
          externalId: epMatch[1],
        };
      }
      return null;
    },
  },
  {
    platform: "youtube",
    match: (url) => {
      const host = url.hostname.toLowerCase();
      if (host === "youtu.be") {
        const id = url.pathname.replace(/^\/+/, "").split("/")[0];
        if (!id) return null;
        return {
          normalizedUrl: `https://www.youtube.com/watch?v=${id}`,
          externalId: id,
        };
      }
      if (
        host === "youtube.com" ||
        host.endsWith(".youtube.com") ||
        host === "youtube-nocookie.com" ||
        host.endsWith(".youtube-nocookie.com")
      ) {
        const v = url.searchParams.get("v");
        if (v) {
          return {
            normalizedUrl: `https://www.youtube.com/watch?v=${v}`,
            externalId: v,
          };
        }
        const pathMatch = url.pathname.match(/^\/(shorts|embed|live)\/([a-zA-Z0-9_-]+)/);
        if (pathMatch?.[2]) {
          return {
            normalizedUrl: `https://www.youtube.com/watch?v=${pathMatch[2]}`,
            externalId: pathMatch[2],
          };
        }
      }
      return null;
    },
  },
  {
    platform: "bilibili",
    match: (url) => {
      const host = url.hostname.toLowerCase();
      if (host === "b23.tv" || host.endsWith(".b23.tv")) {
        const cleanPath = url.pathname.replace(/\/+$/, "");
        if (!cleanPath || cleanPath === "/") return null;
        return {
          normalizedUrl: `https://b23.tv${cleanPath}`,
          externalId: cleanPath.slice(1),
        };
      }
      if (host === "bilibili.com" || host.endsWith(".bilibili.com")) {
        const bvMatch = url.pathname.match(/\/video\/(BV[a-zA-Z0-9]+|av\d+)/i);
        if (bvMatch?.[1]) {
          const p = url.searchParams.get("p");
          const suffix = p ? `?p=${encodeURIComponent(p)}` : "";
          return {
            normalizedUrl: `https://www.bilibili.com/video/${bvMatch[1]}${suffix}`,
            externalId: bvMatch[1],
          };
        }
      }
      return null;
    },
  },
  {
    platform: "douyin",
    match: (url) => {
      const host = url.hostname.toLowerCase();
      if (host === "v.douyin.com") {
        const cleanPath = url.pathname.replace(/\/+$/, "");
        if (!cleanPath || cleanPath === "/") return null;
        return {
          normalizedUrl: `https://v.douyin.com${cleanPath}/`,
          externalId: cleanPath.slice(1),
        };
      }
      if (
        host === "douyin.com" ||
        host.endsWith(".douyin.com") ||
        host === "iesdouyin.com" ||
        host.endsWith(".iesdouyin.com")
      ) {
        const videoMatch = url.pathname.match(/\/(?:video|note|share\/video)\/(\d+)/);
        if (videoMatch?.[1]) {
          return {
            normalizedUrl: `https://www.douyin.com/video/${videoMatch[1]}`,
            externalId: videoMatch[1],
          };
        }
        const modalId = url.searchParams.get("modal_id");
        if (modalId && /^\d+$/.test(modalId)) {
          return {
            normalizedUrl: `https://www.douyin.com/video/${modalId}`,
            externalId: modalId,
          };
        }
      }
      return null;
    },
  },
  {
    platform: "weibo",
    match: (url) => {
      const host = url.hostname.toLowerCase();
      if (host === "t.cn" || host === "www.t.cn") {
        const code = url.pathname.replace(/^\/+|\/+$/g, "");
        if (!code || code.includes("/")) return null;
        return {
          normalizedUrl: `https://t.cn/${code}`,
          externalId: code,
        };
      }
      if (host === "video.weibo.com" || host === "h5.video.weibo.com") {
        const fid = url.searchParams.get("fid");
        if (fid && /^\d+:\d+$/.test(fid)) {
          return {
            normalizedUrl: `https://video.weibo.com/show?fid=${fid}`,
            externalId: fid,
          };
        }
        const showMatch = url.pathname.match(/\/show\/(\d+:\d+)/);
        if (showMatch?.[1]) {
          return {
            normalizedUrl: `https://video.weibo.com/show?fid=${showMatch[1]}`,
            externalId: showMatch[1],
          };
        }
      }
      if (
        host === "weibo.com" ||
        host.endsWith(".weibo.com") ||
        host === "m.weibo.cn" ||
        host === "weibo.cn"
      ) {
        const tvMatch = url.pathname.match(/\/tv\/show\/(\d+:\d+)/);
        if (tvMatch?.[1]) {
          return {
            normalizedUrl: `https://weibo.com/tv/show/${tvMatch[1]}`,
            externalId: tvMatch[1],
          };
        }
        const mobileDetail = url.pathname.match(/^\/(?:detail|status)\/([a-zA-Z0-9]+)/);
        if (mobileDetail?.[1]) {
          return {
            normalizedUrl: `https://m.weibo.cn/detail/${mobileDetail[1]}`,
            externalId: mobileDetail[1],
          };
        }
        const pcPost = url.pathname.match(/^\/(\d+)\/([a-zA-Z0-9]+)/);
        if (pcPost?.[1] && pcPost[2]) {
          return {
            normalizedUrl: `https://weibo.com/${pcPost[1]}/${pcPost[2]}`,
            externalId: pcPost[2],
          };
        }
      }
      return null;
    },
  },
];

function extractFirstUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s"'<>，。；！？、）】》]+/i);
  if (!match) return null;
  return match[0].replace(/[.,;:!?)\]}]+$/, "");
}

export function parseMediaUrl(rawInput: string): UrlParseResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: "EMPTY_INPUT",
      message: "请粘贴小宇宙、YouTube、B 站或微信视频号链接。",
    };
  }

  const candidate = extractFirstUrl(trimmed);
  if (!candidate) {
    return {
      ok: false,
      code: "NO_URL_FOUND",
      message: "未检测到有效网址，请粘贴包含 http:// 或 https:// 的完整链接。",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      code: "INVALID_URL",
      message: "链接格式不正确，请核对后重新粘贴。",
    };
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.port ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return {
      ok: false,
      code: "INVALID_URL",
      message: "仅支持 http 或 https 协议的网页链接。",
    };
  }

  for (const matcher of MATCHERS) {
    const matched = matcher.match(parsed);
    if (matched) {
      return {
        ok: true,
        value: {
          platform: matcher.platform,
          normalizedUrl: matched.normalizedUrl,
          rawInput: trimmed,
          externalId: matched.externalId,
        },
      };
    }
  }

  return {
    ok: false,
    code: "UNSUPPORTED_PLATFORM",
    message: "暂不支持该链接。请粘贴小宇宙单集、YouTube、B 站或微信视频号分享链接。",
  };
}

export function detectPlatformHint(rawInput: string): Platform | null {
  const res = parseMediaUrl(rawInput);
  return res.ok ? res.value.platform : null;
}
