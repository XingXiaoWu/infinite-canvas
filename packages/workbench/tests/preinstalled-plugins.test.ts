import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { packTar } from "modern-tar";
import { callScripts } from "@infinite-canvas/plugin-sdk/builtin";
import { createMemoryStorage, createMemoryWorkspaceConfig } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import { initializeWorkspaceConfig } from "../src/services/workspace-config/runtime";
import { createBrowserPlugins } from "../src/services/plugins/browser";
import { initializePlugins } from "../src/services/plugins/runtime";
import catalog from "../preinstalled-plugins/index.json" with { type: "json" };

const storage = createMemoryStorage();
initializeStorage(storage);
initializeWorkspaceConfig(createMemoryWorkspaceConfig());
const adapter = createBrowserPlugins();
initializePlugins(adapter);
const { file, ...meta } = catalog.find((item) => item.name === "canvas-plugin-xiaolongbao")!;
const plugin = { ...meta, archive: readFileSync(new URL(`../preinstalled-plugins/${file}`, import.meta.url)).toString("base64") };
Object.assign(globalThis, { __PREINSTALLED_PLUGINS__: [plugin], __APP_VERSION__: "1.0.0" });
const { syncPreinstalledPlugins } = await import("../src/lib/plugins/preinstalled");
const sync = async () => syncPreinstalledPlugins(await adapter.list(), new Map());

test.beforeEach(() => storage.pluginData("plugin-manager").clear());

test("预装歪比巴卜只写入一次，卸载后不重装，恢复时注册真实图片和视频脚本", async (t) => {
    const { restorePreinstalledPlugin, uninstallPlugin } = await import("../src/lib/plugins/manager");
    const { pluginRegistry, workspaceBinding } = await import("../src/lib/plugins/registry");
    assert.equal(await sync(), true);
    const [first] = await adapter.list();
    assert.equal(first.enabled, true);
    assert.equal(first.package.version, plugin.version);
    assert.equal(plugin.title, "歪比巴卜");
    assert.equal(first.package.infiniteCanvas.name, "歪比巴卜 · New API · 图片与视频");
    assert.equal(await sync(), false);
    assert.equal((await adapter.list())[0].clientFiles?.generation, first.clientFiles?.generation);
    const source = await adapter.source("xiaolongbao", plugin.version);
    t.mock.method(URL, "createObjectURL", () => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
    await uninstallPlugin("xiaolongbao");
    assert.equal(await sync(), false);
    assert.deepEqual(await adapter.list(), []);
    await restorePreinstalledPlugin(plugin);
    const scripts = () => pluginRegistry.query(callScripts, workspaceBinding).filter((entry) => entry.pluginId === "xiaolongbao");
    assert.deepEqual(scripts().map((entry) => entry.value.capability).sort(), ["image", "video"]);
    await uninstallPlugin("xiaolongbao");
    assert.equal(scripts().length, 0);
});

test("预装只向上升级并保留停用状态，不覆盖手动安装的新版或开发插件", async () => {
    const upload = async (version: string) => adapter.installPackage(gzipSync(await packTar(Object.entries({
        "package/package.json": JSON.stringify({ name: plugin.name, version }),
        "package/dist/client.js": "export default {};",
    }).map(([name, body]) => ({ header: { name, size: Buffer.byteLength(body), type: "file" as const }, body })))));
    const old = await upload("0.1.0");
    assert.equal(await syncPreinstalledPlugins([], new Map([["xiaolongbao", old]])), false);
    await adapter.enable("xiaolongbao", false);
    assert.equal(await sync(), true);
    const [updated] = await adapter.list();
    assert.equal(updated.package.version, plugin.version);
    assert.equal(updated.enabled, false);
    await upload("99.0.0");
    assert.equal(await sync(), false);
    assert.equal((await adapter.list())[0].package.version, "99.0.0");
});

test("预装包与清单版本不符不安装，不阻断下次重试", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    assert.equal(await syncPreinstalledPlugins([], new Map(), [{ ...plugin, version: "0.0.0" }]), false);
    assert.equal(log.mock.callCount(), 1);
    assert.deepEqual(await adapter.list(), []);
    assert.equal(await sync(), true);
});
