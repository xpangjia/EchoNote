import { MediaResolveError, type ResolvedMedia } from "./resolver";
function disabled(): never {
  throw new MediaResolveError("PLATFORM_DISABLED","此版本未开放此平台的链接解析，请使用本地文件。");
}

export const DOUYIN_APP_UA="EchoNote";
export function throwIfDouyinDenied(_r:Response,_s:string){disabled();}
export async function resolveDouyinNative(_url:string, _signal?: AbortSignal): Promise<ResolvedMedia> {return disabled();}
