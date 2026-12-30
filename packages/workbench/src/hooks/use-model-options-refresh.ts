import { useEffect, useState } from "react";
import { channels } from "@workbench/services/channels/runtime";
import { channelWrites, findGroupModel, updateChannels, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import type { ModelChannel, ModelGroup } from "@infinite-canvas/shared/channels";

const requests = new WeakMap<ModelGroup, Promise<void>>();

async function refresh(channel: ModelChannel, group: ModelGroup) {
    await channelWrites.flush();
    const current = () => useConfigStore.getState().config.channels;
    if (!current().includes(channel)) return;
    const rows = await channels.listModels(channel, group, "openai", AbortSignal.timeout(10000));
    // 保存、切换凭据或手动拉取都会替换渠道对象，迟到的响应不能覆盖新配置。
    if (!current().includes(channel)) return;
    const options = new Map(rows.map((row) => [row.name, row.generationOptions]));
    const models = group.models.map((model) => {
        const generationOptions = options.get(model.name);
        return !model.generationOptions && generationOptions && generationOptions.type === model.capability ? { ...model, generationOptions } : model;
    });
    if (models.every((model, i) => model === group.models[i])) return;
    const groups = channel.groups.map((item) => item === group ? { ...group, models } : item);
    await updateChannels(current().map((item) => item === channel ? { ...item, groups } : item));
}

/** 旧配置和手动添加的模型没有参数快照。仅在打开对应插件的设置时补拉，分组内共享请求。 */
export function useModelOptionsRefresh(config: AiConfig) {
    const target = findGroupModel(config, config.model);
    const model = target?.model;
    const channel = target?.channel;
    const group = target?.group;
    const missing = model && !model.generationOptions && model.scriptId === `xiaolongbao:${model.capability}`;
    const [result, setResult] = useState<{ group: ModelGroup; notice: string }>();
    useEffect(() => {
        if (!missing || !channel?.baseUrl || !group || !(group.apiKey || group.hasApiKey)) return;
        let active = true;
        setResult(undefined);
        const request = requests.get(group) ?? refresh(channel, group).finally(() => requests.delete(group));
        requests.set(group, request);
        request.then(() => {
            if (active) setResult({ group, notice: "网关未返回该模型的生成参数，当前使用通用选项。请确认上游模型同步已应用，再重新拉取模型列表。" });
        }, () => {
            if (active) setResult({ group, notice: "模型参数刷新失败，当前使用通用选项。请检查渠道连接并重新拉取模型列表。" });
        });
        return () => { active = false; };
    }, [missing, channel, group]);
    if (!missing || !channel?.baseUrl || !group || !(group.apiKey || group.hasApiKey)) return {};
    return result?.group === group ? { notice: result.notice } : { loading: true };
}
