import { MediaResolveError, type ResolvedMedia } from "./resolver";
function disabled(): never {
  throw new MediaResolveError("PLATFORM_DISABLED","此版本未开放此平台的链接解析，请使用本地文件。");
}

export const WEIBO_PC_UA="EchoNote";
export async function resolveWeiboNative(_url:string, _signal?: AbortSignal): Promise<ResolvedMedia> {return disabled();}
