import { findGroupModel, type AiConfig } from "@workbench/stores/use-config-store";
import { computeMediaSize, inferMediaRatio, inferMediaScale, inferVideoRatio } from "./media-size";

type MediaKind = "image" | "video";
type GenerationLimits = {
    resolutions?: string[];
    ratios?: string[];
    seconds?: number[];
    durations?: Record<string, number[]>;
    error?: string;
};
/** 只在面板与新请求中派生，不保存到偏好或任务。 */
export type GenerationConfig = AiConfig & { limits?: GenerationLimits };

export function resolveVideoMode(mode: string | undefined, images: number): "frames" | "reference" {
    return mode === "reference" || images > 2 ? "reference" : "frames";
}

export const modeDirective = /^\[mode=([^\]\r\n]+)\][ \t]*(?:\r?\n|$)/;

function choose(values: string[], current: string, preferred?: string) {
    if (values.includes(current)) return current;
    return preferred && values.includes(preferred) ? preferred : values[0];
}

/** model 和 size 使用实际请求字段（而非其他用途的默认模型与尺寸）。 */
export function generationConfig(config: GenerationConfig, kind: MediaKind, prompt: string, images: number, otherMedia = 0, fixedRatio?: string): GenerationConfig {
    const options = findGroupModel(config, config.model)?.model?.generationOptions;
    if (fixedRatio && kind === "image") {
        const scale = options?.type === kind && config.imageScale ? config.imageScale : inferMediaScale(config.size, config.imageScale);
        const imageScale = scale === "auto" ? "2k" : scale;
        config = { ...config, size: computeMediaSize(imageScale, fixedRatio), imageScale, count: "1" };
    }
    if (!options || options.type !== kind) return config.limits ? { ...config, limits: undefined } : config;
    const video = kind === "video";
    const hasMedia = images + otherMedia > 0;
    // 图片请求会前置系统提示词，但用户显式指定的首行模式优先。
    const text = !video && config.systemPrompt && !prompt.trim().startsWith("[mode=")
        ? `${config.systemPrompt}\n\n${prompt}`.trim() : prompt.trim();
    const header = text.match(modeDirective);
    const directive = header?.[1].trim();
    const frames = video && resolveVideoMode(config.videoMode, images) === "frames";
    const id = directive || (frames && images === 2 && !otherMedia ? "first_last_frame" : hasMedia || video && !frames ? "reference" : "text");
    const mode = options.modes.find((item) => item.id === id)
        ?? (video && id === "reference" ? options.modes.find((item) => item.id === "references") : undefined);
    const blocked = (error: string) => ({ ...config, limits: { error } });
    if (text.startsWith("[mode=") && (!header || !directive || text.slice(header[0].length).trim().startsWith("[mode="))) {
        return blocked("请将 mode 单独写在提示词首行，不能重复。");
    }
    if (!mode || id === "frames" || !video && id !== "text" && id !== "reference") return blocked(`该模型不支持 ${id} 模式，请更换模型、模式或参考素材。`);
    if (id === "text" && hasMedia) return blocked("文字模式不能使用参考素材，请移除素材或更换模式。");
    if (id !== "text" && !hasMedia) return blocked("当前模式需要参考素材，请添加素材或切换模式。");
    if (video && id === "first_frame" && (images !== 1 || otherMedia)) return blocked("首帧模式只能使用一张图片，请调整参考素材。");
    // 部分模型允许省略尾帧，是否必须有第二张由模型预检决定。
    if (video && id === "first_last_frame" && (images > 2 || otherMedia)) return blocked("首尾帧模式只能使用图片，最多两张，请调整参考素材。");
    const ratios = mode.aspect_ratios;
    if (fixedRatio && ratios && !ratios.includes(fixedRatio)) return blocked(`该模式不支持节点要求的 ${fixedRatio} 比例，请更换模型。`);
    const durations = video ? mode.durations : undefined;
    // 只有秒档表时，键就是可选分辨率。未声明的维度沿用原有设置。
    const resolutions = (mode.resolutions ?? (durations && Object.keys(durations)))
        ?.filter((value) => !durations || durations[value]?.length > 0);
    if (resolutions?.length === 0 || ratios?.length === 0) return blocked("当前模式没有可用的生成参数组合，请切换模式或重新拉取模型列表。");
    const current = video ? config.vquality : config.imageScale || inferMediaScale(config.size);
    const canonical = resolutions?.find((value) => value.toLowerCase() === current.toLowerCase() || video && /^\d+p?$/i.test(value) && value.replace(/p$/i, "") === current.replace(/p$/i, ""));
    const resolution = resolutions ? choose(resolutions, resolutions.includes(current) ? current : canonical ?? current, mode.default_resolution) : current;
    const ratio = fixedRatio ?? (ratios?.includes(config.size) ? config.size : video ? inferVideoRatio(config.size) : inferMediaRatio(config.size));
    const size = ratios ? choose(ratios, ratio, video ? "16:9" : undefined) : config.size;
    const seconds = durations?.[resolution];
    const limits = { resolutions, ratios, seconds, durations };
    if (!video) return { ...config, limits, size, imageScale: resolutions ? resolution : config.imageScale };
    return {
        ...config, limits, size, videoSize: size, vquality: resolution,
        videoSeconds: selectVideoSeconds(config.videoSeconds, seconds),
    };
}

export function selectVideoSeconds(current: string, seconds?: number[]) {
    return seconds ? String(seconds.includes(Number(current)) ? Number(current) : seconds[0]) : current;
}

export function requireGenerationConfig(...args: Parameters<typeof generationConfig>): GenerationConfig {
    const resolved = generationConfig(...args);
    if (resolved.limits?.error) throw new Error(resolved.limits.error);
    return resolved;
}

export function createGenerationConfig(config: AiConfig, kind: string, prompt: string, images: number): GenerationConfig {
    if (kind === "image") return generationConfig({ ...config, model: config.imageModel || config.model }, kind, prompt, images);
    if (kind === "video") return generationConfig({ ...config, model: config.videoModel || config.model, size: config.videoSize }, kind, prompt, images);
    return config;
}

/** 对实际传给调用脚本的值做最后一次校验，不用于任务续查。 */
export function checkGenerationOptions({ limits }: GenerationConfig, options: { resolution?: string; ratio?: string; seconds?: string }) {
    if (!limits) return;
    if (limits.error) throw new Error(limits.error);
    if (limits.resolutions && !limits.resolutions.includes(options.resolution ?? "") ||
        limits.ratios && !limits.ratios.includes(options.ratio ?? "") ||
        limits.seconds && !limits.seconds.includes(Number(options.seconds))) {
        throw new Error("当前模型不支持此分辨率、比例或时长组合，请重新选择生成参数。");
    }
}
