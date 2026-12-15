import express from "express";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { assignVariant } from "../sdk/index.js";
import { compare } from "./stats.js";

const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const percentage = z.number().min(0).max(100);
const flag = z.strictObject({
  key,
  enabled: z.boolean(),
  rollout: percentage,
  rules: z
    .array(
      z.strictObject({
        rollout: percentage,
        conditions: z
          .array(
            z.strictObject({
              attribute: z.string().min(1).max(64),
              values: z.array(z.string().min(1).max(128)).min(1).max(20),
            }),
          )
          .min(1)
          .max(10),
      }),
    )
    .max(20),
});
const experiment = z.strictObject({
  key,
  treatmentPercent: percentage.gt(0).lt(100),
});
const event = z.strictObject({
  key,
  userId: z.string().min(1).max(256),
  type: z.enum(["exposure", "conversion"]),
});
const digest = (input) => createHash("sha256").update(input).digest();

export function createApp({ filename, adminToken, allowedOrigins = [] }) {
  if (!adminToken || adminToken.length < 24)
    throw new Error("Set ADMIN_TOKEN to at least 24 characters");
  const secret = digest("Bearer " + adminToken);
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS flags (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS experiments (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS participants (
      experiment TEXT NOT NULL REFERENCES experiments(key),
      user_hash TEXT NOT NULL,
      variant TEXT NOT NULL CHECK (variant IN ('control','treatment')),
      exposed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      converted_at TEXT,
      PRIMARY KEY (experiment,user_hash)
    );
  `);
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(new URL("../public", import.meta.url).pathname));
  app.get("/sdk.js", (_, res) =>
    res.sendFile(new URL("../sdk/index.js", import.meta.url).pathname),
  );
  const parse = (schema, handler) => (req, res) => {
    const result = schema.safeParse(req.body);
    if (!result.success)
      return res
        .status(400)
        .json({
          error: result.error.issues
            .map((issue) => issue.path.join(".") + " " + issue.message)
            .join("; "),
        });
    return handler(req, res, result.data);
  };
  const allFlags = db.prepare("SELECT json FROM flags ORDER BY key");
  const allExperiments = db.prepare(
    "SELECT json FROM experiments ORDER BY key",
  );
  const decode = (statement) =>
    statement.all().map((row) => JSON.parse(row.json));
  const findExperiment = db.prepare("SELECT json FROM experiments WHERE key=?");
  const expose = db.prepare(
    "INSERT OR IGNORE INTO participants(experiment,user_hash,variant) VALUES (?,?,?)",
  );
  const convert = db.prepare(
    "UPDATE participants SET converted_at=COALESCE(converted_at,CURRENT_TIMESTAMP) WHERE experiment=? AND user_hash=?",
  );
  const counts = db.prepare(
    "SELECT variant,COUNT(*) AS exposed,COUNT(converted_at) AS converted FROM participants WHERE experiment=? GROUP BY variant",
  );
  app.use("/v1", (req, res, next) => {
    const origin = req.get("origin");
    res.vary("Origin");
    if (allowedOrigins.includes(origin)) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Access-Control-Allow-Headers", "Content-Type, If-None-Match");
      res.set("Access-Control-Expose-Headers", "ETag");
      res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  app.get("/v1/config", (req, res) => {
    const body = JSON.stringify({
      flags: decode(allFlags),
      experiments: decode(allExperiments),
    });
    const etag = '"' + digest(body).toString("hex") + '"';
    res.set({ "Cache-Control": "no-cache", ETag: etag });
    if (req.get("if-none-match") === etag) return res.status(304).end();
    res.type("json").send(body);
  });
  app.post(
    "/v1/events",
    parse(event, async (_, res, data) => {
      const row = findExperiment.get(data.key);
      if (!row) return res.status(404).json({ error: "Experiment not found" });
      // Recompute assignment here. Clients never choose the recorded variant.
      const variant = await assignVariant(JSON.parse(row.json), data.userId);
      const userHash = digest(JSON.stringify([data.key, data.userId])).toString(
        "hex",
      );
      if (data.type === "exposure") expose.run(data.key, userHash, variant);
      else if (!convert.run(data.key, userHash).changes)
        return res
          .status(409)
          .json({ error: "Record an exposure before converting" });
      res.json({ variant });
    }),
  );
  app.use("/admin", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!timingSafeEqual(digest(req.get("authorization") ?? ""), secret))
      return res.status(401).json({ error: "Invalid admin token" });
    next();
  });
  const upsert = db.prepare(
    "INSERT INTO flags VALUES (?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json",
  );
  const insertExperiment = db.prepare(
    "INSERT OR IGNORE INTO experiments VALUES (?,?)",
  );
  app.put(
    "/admin/flags/:key",
    parse(flag, (req, res, data) => {
      if (req.params.key !== data.key)
        return res.status(400).json({ error: "Flag keys must match" });
      upsert.run(data.key, JSON.stringify(data));
      res.json(data);
    }),
  );
  app.post(
    "/admin/experiments",
    parse(experiment, (_, res, data) => {
      if (!insertExperiment.run(data.key, JSON.stringify(data)).changes)
        return res.status(409).json({ error: "Experiment key already exists" });
      res.status(201).json(data);
    }),
  );
  app.get("/admin/results", (_, res) => {
    res.json(
      decode(allExperiments).map((config) => {
        const arms = {
          control: { exposed: 0, converted: 0 },
          treatment: { exposed: 0, converted: 0 },
        };
        for (const { variant, exposed, converted } of counts.all(config.key))
          arms[variant] = { exposed, converted };
        return { ...config, ...arms, ...compare(arms.control, arms.treatment) };
      }),
    );
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (!error.status || error.status >= 500) console.error(error);
    res
      .status(error.status || 500)
      .json({
        error:
          error.status === 400
            ? "Malformed JSON"
            : error.status === 413
              ? "Request too large"
              : "Request failed",
      });
  });
  return { app, close: () => db.close() };
}

if (import.meta.main) {
  const filename = process.env.DB_PATH || "data/signal.sqlite";
  mkdirSync(dirname(filename), { recursive: true });
  const { app } = createApp({
    filename,
    adminToken: process.env.ADMIN_TOKEN,
    allowedOrigins: (process.env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  });
  const port = Number(process.env.PORT || 3200);
  app.listen(port, process.env.HOST || "127.0.0.1", () =>
    console.log("Signal listening on port", port),
  );
}
