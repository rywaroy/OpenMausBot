import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { directoryEntry, type DirectoryEntry } from "../shared/company-directory.ts";
import { dimension, embed, embeddingVersion } from "./directory-embedding.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const packedRow = z.object({
  key: z.string(), entry: directoryEntry,
  vectors: z.array(z.string().base64().transform(s => Buffer.from(s, "base64")).refine(b => b.length === dimension * 4)),
});
const manifest = z.object({ version: z.string(), model: z.string(), keys: z.array(z.string()).optional() });
export const batchQuery = z.object({ keys: z.array(z.string().length(64)).max(256) });

export function companyIndex(dir: string) {
  let db: DatabaseSync | undefined;
  const pending = new Map<string, Promise<string>>();
  async function vector(text: string) {
    const key = hash([embeddingVersion, text]);
    if (!db) {
      db = new DatabaseSync(join(dir, "company-vectors.sqlite"));
      db.exec("CREATE TABLE IF NOT EXISTS vectors (key TEXT PRIMARY KEY, data TEXT NOT NULL)");
    }
    const cached = db.prepare("SELECT data FROM vectors WHERE key=?").get(key);
    if (cached) return cached.data as string;
    const job = pending.get(key);
    if (job) return job;
    const work = embed(text).then(v => {
      const data = Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
      db!.prepare("INSERT INTO vectors VALUES (?,?)").run(key, data);
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  }

  return async (entries: DirectoryEntry[], previous: string, requested?: string[]) => {
    const rows = new Map(entries.map(entry => [hash([embeddingVersion, entry]), entry]));
    const keys = [...rows.keys()];
    const version = hash(keys);
    if (!requested) return { version, model: embeddingVersion, keys: previous === version ? undefined : keys };
    const batch = [];
    for (const key of requested) {
      const entry = rows.get(key);
      if (!entry) continue;
      const vectors: string[] = [];
      if (embeddingVersion !== "lexical" && entry.kind !== "person") {
        for (const ability of entry.capabilities) vectors.push(await vector(entry.name + " " + ability));
      }
      batch.push({ key, entry, vectors });
    }
    return batch;
  };
}

export function localIndex(dir: string | undefined, link: { origin: string; cookie: string }, fetchIndex: (version: string, keys?: string[]) => Promise<unknown>) {
  const db = new DatabaseSync(dir ? join(dir, "directory-" + hash([link.origin, link.cookie]).slice(0, 20) + ".sqlite") : ":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, metadata TEXT NOT NULL, vectors BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS saved (target TEXT PRIMARY KEY);
  `);
  const saved = new Set(db.prepare("SELECT target FROM saved").all().map(row => row.target as string));
  const rows = new Map<string, { entry: DirectoryEntry; vectors: Float32Array }>();
  for (const row of db.prepare("SELECT * FROM entries").all()) {
    const bytes = row.vectors as Uint8Array;
    rows.set(row.key as string, { entry: JSON.parse(row.metadata as string), vectors: new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)) });
  }
  let version = "";
  let model = "";
  let syncing: Promise<void> | undefined;

  async function sync() {
    const info = manifest.parse(await fetchIndex(version));
    if (!info.keys) return;
    const current = new Set(info.keys);
    const changed = info.keys.filter(k => !rows.has(k));
    const added = [];
    for (let start = 0; start < changed.length; start += 256) {
      const batch = await fetchIndex(info.version, changed.slice(start, start + 256));
      added.push(...packedRow.array().parse(batch));
    }
    const remove = db.prepare("DELETE FROM entries WHERE key=?");
    const insert = db.prepare("INSERT INTO entries VALUES (?,?,?)");
    db.exec("BEGIN");
    for (const key of rows.keys()) {
      if (!current.has(key)) { remove.run(key); rows.delete(key); }
    }
    for (const { key, entry, vectors } of added) {
      const bytes = Buffer.concat(vectors);
      insert.run(key, JSON.stringify(entry), bytes);
      rows.set(key, { entry, vectors: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4) });
    }
    db.exec("COMMIT");
    model = info.model;
    version = added.length === changed.length ? info.version : "";
  }

  return {
    refresh() {
      syncing ??= sync().finally(() => { syncing = undefined; });
      return syncing;
    },
    get ready() { return !!version; },
    get semantic() { return model !== "lexical" && model === embeddingVersion; },
    rows, saved,
    pin(target: string, value: boolean) {
      if (value) {
        db.prepare("INSERT OR IGNORE INTO saved VALUES (?)").run(target);
        saved.add(target);
      } else {
        db.prepare("DELETE FROM saved WHERE target=?").run(target);
        saved.delete(target);
      }
    },
  };
}
