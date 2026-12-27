import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

export const modelRevision = "75c43b069aac4d136ba6bc1122f995fedcfd2781";
export const modelDir = process.env.OMB_EMBEDDING_DIR ?? join(homedir(), ".cache", "openmausbot", "bge-small-zh-v1.5", modelRevision);
const weights = join(modelDir, "model_int8.onnx");
export const embeddingVersion = existsSync(weights) ? modelRevision + ":int8-cls-1" : "lexical";
export const dimension = 512;

// ONNX Runtime 1.22 on macOS can abort during process.exit when the native environment lives on the main thread.
let worker: Worker | undefined;
let sequence = 0;
const pending = new Map<number, { resolve: (vector: Float32Array) => void; reject: (error: unknown) => void }>();

function startWorker() {
  const source = new URL("./directory-embedding.worker.ts", import.meta.url);
  const thread = new Worker(existsSync(source) ? source : new URL("./directory-embedding.worker.js", import.meta.url), {
    workerData: { modelDir, weights, dimension }, execArgv: [],
  });
  thread.on("message", ({ id, vector }: { id: number; vector: Float32Array }) => {
    pending.get(id)!.resolve(vector);
    pending.delete(id);
    if (!pending.size) thread.unref();
  });
  thread.once("error", (error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker = undefined;
  });
  return thread;
}

export function embed(text: string) {
  return new Promise<Float32Array>((resolve, reject) => {
    worker ??= startWorker();
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    worker.ref();
    worker.postMessage({ id, text });
  });
}
