import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createApp } from "../src/server.js";
import { FlagClient } from "../sdk/index.js";

test(
  "admin writes, polling, offline cache and experiment events",
  { timeout: 8000 },
  async (t) => {
    const adminToken = "test-token-with-24-characters";
    const { app, close } = createApp({ filename: ":memory:", adminToken });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      close();
    });
    const baseUrl = "http://127.0.0.1:" + server.address().port;
    const api = (path, method, data, authorized = true) =>
      fetch(baseUrl + path, {
        method,
        body: JSON.stringify(data),
        headers: {
          "content-type": "application/json",
          authorization: authorized ? "Bearer " + adminToken : "invalid",
        },
      });
    const raw = { key: "banner", enabled: true, rollout: 0, rules: [] };
    assert.equal(
      (await api("/admin/flags/banner", "PUT", raw, false)).status,
      401,
    );
    assert.equal((await api("/admin/flags/banner", "PUT", raw)).status, 200);
    const cache = new Map();
    const storage = {
      getItem: (k) => cache.get(k),
      setItem: (k, v) => cache.set(k, v),
    };
    const sdk = new FlagClient({
      baseUrl,
      storage,
      pollMs: 1000,
      onError: assert.fail,
    });
    t.after(() => sdk.stop());
    await sdk.refresh();
    assert.equal(await sdk.isEnabled("banner", "u"), false);
    const { headers } = await fetch(baseUrl + "/v1/config");
    assert.equal(
      (
        await fetch(baseUrl + "/v1/config", {
          headers: { "if-none-match": headers.get("etag") },
        })
      ).status,
      304,
    );
    sdk.start();
    assert.equal(
      (await api("/admin/flags/banner", "PUT", { ...raw, rollout: 100 }))
        .status,
      200,
    );
    const exp = { key: "checkout", treatmentPercent: 50 };
    assert.equal((await api("/admin/experiments", "POST", exp)).status, 201);
    assert.equal((await api("/admin/experiments", "POST", exp)).status, 409);
    for (let i = 0; i < 80 && !(await sdk.variant("checkout", "u")); i++)
      await sleep(30);
    sdk.stop();
    assert(await sdk.isEnabled("banner", "u"));
    const variant = await sdk.variant("checkout", "u");
    assert(variant);
    await assert.rejects(sdk.convert("checkout", "u"), /409/);
    for (let i = 0; i < 2; i++) {
      assert.equal((await sdk.expose("checkout", "u")).variant, variant);
      assert.equal((await sdk.convert("checkout", "u")).variant, variant);
    }
    assert.equal(
      (await api("/admin/results", "GET", undefined, false)).status,
      401,
    );
    const [result] = await (await api("/admin/results", "GET")).json();
    assert.deepEqual(result[variant], { exposed: 1, converted: 1 });
    assert.equal(result.pValue, null);
    await new Promise((resolve) => server.close(resolve));
    const restarted = new FlagClient({ baseUrl, storage });
    await assert.rejects(restarted.refresh());
    assert(await restarted.isEnabled("banner", "u"));
  },
);
