import { gt, valid } from "semver";
import { PluginError, pluginIdFromName, type InstalledPlugin } from "@infinite-canvas/shared/plugins";
import { plugins } from "@workbench/services/plugins/runtime";
import { storage } from "@workbench/services/storage/runtime";

export type PreinstalledPlugin = { name: string; title: string; version: string; archive: string };
export const preinstalledPlugins = typeof __PREINSTALLED_PLUGINS__ === "undefined" ? [] : __PREINSTALLED_PLUGINS__;

export function isPreinstalled(record: InstalledPlugin) {
    return !record.local && preinstalledPlugins.some((plugin) => plugin.name === record.package.name);
}

export async function installPreinstalledPlugin(plugin: PreinstalledPlugin, signal?: AbortSignal) {
    const bytes = Uint8Array.from(atob(plugin.archive), (char) => char.charCodeAt(0));
    const info = await plugins.inspectPackage(bytes);
    if (info.name !== plugin.name || info.id !== pluginIdFromName(plugin.name) || info.version !== plugin.version || !valid(info.version)) {
        throw new PluginError("PLUGIN_INVALID");
    }
    return plugins.installPackage(bytes, signal);
}

/** 只在首次启动时补装。已处理过但现在缺失，表示用户卸载过，即使随包版本变高也不再自动安装。 */
export async function syncPreinstalledPlugins(installed: readonly InstalledPlugin[], development: ReadonlyMap<string, InstalledPlugin>, catalog = preinstalledPlugins) {
    let changed = false;
    for (const plugin of catalog) {
        try {
            const id = pluginIdFromName(plugin.name);
            if (development.has(id)) continue;
            const current = installed.find((record) => record.package.infiniteCanvas.id === id);
            if (current && (current.local || current.package.name !== plugin.name || (!current.uploaded && !current.registry))) continue;
            const preferences = storage.pluginData("plugin-manager");
            const key = `preinstalled-${id}`;
            const seen = await preferences.getItem<boolean>(key);
            if (!current && seen) continue;
            if (!current || (valid(current.package.version) && gt(plugin.version, current.package.version))) {
                await installPreinstalledPlugin(plugin);
                changed = true;
            }
            if (!seen) await preferences.setItem(key, true);
        } catch (error) { console.error(`[plugins] ${plugin.name} preinstall failed`, error); }
    }
    return changed;
}
