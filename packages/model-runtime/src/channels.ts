import axios from "axios";
import { generationOptionsSchema, type ListedModel, type ModelListFormat } from "@infinite-canvas/shared/channels";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { buildModelApiUrl } from "./script.js";

export async function fetchChannelModels(baseUrl: string, apiKey: string, format: ModelListFormat, mapUrl: (url: string) => string, signal?: AbortSignal): Promise<ListedModel[]> {
    const base = baseUrl.replace(/\/+$/, "");
    const root = /\/v1(?:beta)?$/i.test(base) ? base : `${base}/v1beta`;
    const endpoint = format === "gemini" ? `${root}/models` : buildModelApiUrl(baseUrl, "/models");
    const url = mapUrl(endpoint);
    try {
        const response = await axios.get(url, {
            headers: format === "gemini" ? { "x-goog-api-key": apiKey, "Content-Type": "application/json" } : { Authorization: `Bearer ${apiKey}` },
            signal,
        });
        if (response.data.error) throw new axios.AxiosError("Model list failed", undefined, response.config, response.request, response);
        const rows = format === "gemini" ? response.data.models : response.data.data;
        if (!Array.isArray(rows)) throw new ModelExecutionError("MODEL_LIST_FAILED");
        const models = new Map<string, ListedModel>();
        for (const row of rows) {
            const id = typeof row === "string" ? row : format === "gemini" ? row?.name : row?.id;
            if (typeof id !== "string" || !id.trim()) continue;
            const name = format === "gemini" ? id.replace(/^models\//, "") : id;
            const options = format === "openai" && generationOptionsSchema.safeParse(row?.generation_options);
            models.set(name, options && options.success ? { name, generationOptions: options.data } : { name });
        }
        return [...models.values()].sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
        signal?.throwIfAborted();
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) {
            const status = error.response?.status;
            console.warn("[channels] model list request failed", { status, code: error.code });
            if (status === 401 || status === 403 || error.response?.data?.error?.code === "invalid_api_key") throw new ModelExecutionError("MODEL_LIST_AUTH");
            if (status === 429) throw new ModelExecutionError("MODEL_LIST_LIMITED");
            if (!error.response) throw new ModelExecutionError(url !== endpoint ? "MODEL_PROXY" : "MODEL_LIST_CONNECTION");
        }
        throw new ModelExecutionError("MODEL_LIST_FAILED");
    }
}
