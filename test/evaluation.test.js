import test from "node:test";
import assert from "node:assert/strict";
import { evaluateFlag, assignVariant } from "../sdk/index.js";
import { compare } from "../src/stats.js";

test("disabled flags override targeting and the first matching rule wins", async () => {
  const flag = {
    key: "beta",
    enabled: true,
    rollout: 0,
    rules: [
      {
        conditions: [
          { attribute: "tier", values: ["pro"] },
          { attribute: "region", values: ["eu"] },
        ],
        rollout: 100,
      },
      { conditions: [{ attribute: "tier", values: ["pro"] }], rollout: 0 },
    ],
  };
  assert(await evaluateFlag(flag, "u", { tier: "pro", region: "eu" }));
  assert.equal(await evaluateFlag(flag, "u", { tier: "pro" }), false);
  assert.equal(
    await evaluateFlag({ ...flag, enabled: false }, "u", {
      tier: "pro",
      region: "eu",
    }),
    false,
  );
});

test("stable experiment assignments and monotonic rollout", async () => {
  const experiment = { key: "checkout", treatmentPercent: 50 };
  const flag = { key: "checkout", enabled: true, rules: [] };
  const users = Array.from({ length: 200 }, (_, i) => "customer-" + i);
  const assignments = await Promise.all(
    users.map((user) => assignVariant(experiment, user)),
  );
  assert.deepEqual(
    assignments,
    await Promise.all(users.map((user) => assignVariant(experiment, user))),
  );
  const count = assignments.filter((arm) => arm === "treatment").length;
  assert(count > 65 && count < 135);
  for (const user of users)
    if (await evaluateFlag({ ...flag, rollout: 25 }, user))
      assert(await evaluateFlag({ ...flag, rollout: 75 }, user));
});

test("pooled significance test handles large and insufficient samples", () => {
  assert.equal(
    compare({ exposed: 10, converted: 1 }, { exposed: 10, converted: 2 })
      .pValue,
    null,
  );
  assert.equal(
    compare({ exposed: 100, converted: 30 }, { exposed: 100, converted: 30 })
      .pValue,
    1,
  );
  const result = compare(
    { exposed: 100, converted: 20 },
    { exposed: 100, converted: 40 },
  );
  assert(result.significant);
  assert(Math.abs(result.pValue - 0.002026) < 0.00001);
});
