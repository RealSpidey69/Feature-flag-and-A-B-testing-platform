async function bucket(domain, key, userId) {
  const input = new TextEncoder().encode(JSON.stringify([domain, key, userId]));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return (new DataView(digest).getUint32(0) / 2 ** 32) * 100;
}

export async function evaluateFlag(flag, userId, attributes = {}) {
  if (!flag?.enabled || typeof userId !== "string" || !userId) return false;
  const rule = flag.rules.find(({ conditions }) =>
    conditions.every(
      ({ attribute, values }) =>
        Object.hasOwn(attributes, attribute) &&
        values.includes(attributes[attribute]),
    ),
  );
  const rollout = rule?.rollout ?? flag.rollout;
  return (
    rollout === 100 ||
    (rollout > 0 && (await bucket("flag", flag.key, userId)) < rollout)
  );
}

export async function assignVariant(experiment, userId) {
  if (!experiment || typeof userId !== "string" || !userId) return null;
  return (await bucket("experiment", experiment.key, userId)) <
    experiment.treatmentPercent
    ? "treatment"
    : "control";
}

export class FlagClient {
  #config = { flags: [], experiments: [] };
  #timer;
  #pending;
  #running = false;
  #etag;
  constructor({ baseUrl, pollMs = 30000, storage, onError = () => {} }) {
    if (!Number.isFinite(pollMs) || pollMs < 1000)
      throw new RangeError("pollMs must be at least 1000");
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.pollMs = pollMs;
    this.storage = storage;
    this.onError = onError;
    this.cacheKey = "signal-config:" + this.baseUrl;
    try {
      const cached = JSON.parse(storage?.getItem(this.cacheKey));
      if (Array.isArray(cached?.flags) && Array.isArray(cached?.experiments))
        this.#config = cached;
    } catch {
      // Storage may be unavailable or contain a previous version's data.
    }
  }
  async refresh() {
    if (this.#pending) return this.#pending;
    this.#pending = this.#load().finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }
  async #load() {
    const response = await fetch(this.baseUrl + "/v1/config", {
      headers: this.#etag ? { "If-None-Match": this.#etag } : {},
      cache: "no-cache",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 304) return;
    if (!response.ok)
      throw new Error("Configuration request failed: " + response.status);
    const config = await response.json();
    if (!Array.isArray(config.flags) || !Array.isArray(config.experiments))
      throw new Error("Invalid configuration");
    this.#config = config;
    this.#etag = response.headers.get("etag");
    try {
      this.storage?.setItem(this.cacheKey, JSON.stringify(config));
    } catch {
      /* Memory cache is still usable. */
    }
  }
  start() {
    if (this.#running) return;
    this.#running = true;
    const schedule = () => {
      if (!this.#running) return;
      this.#timer = setTimeout(schedule, this.pollMs);
      this.refresh().catch(this.onError);
    };
    schedule();
  }
  stop() {
    this.#running = false;
    clearTimeout(this.#timer);
  }
  isEnabled(key, userId, attributes) {
    return evaluateFlag(
      this.#config.flags.find((flag) => flag.key === key),
      userId,
      attributes,
    );
  }
  variant(key, userId) {
    return assignVariant(
      this.#config.experiments.find((experiment) => experiment.key === key),
      userId,
    );
  }
  async track(key, userId, type) {
    const response = await fetch(this.baseUrl + "/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, userId, type }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Event rejected: " + response.status);
    return response.json();
  }
  expose(key, userId) {
    return this.track(key, userId, "exposure");
  }
  convert(key, userId) {
    return this.track(key, userId, "conversion");
  }
}
