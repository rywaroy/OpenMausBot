import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { Tokenizer } from "@huggingface/tokenizers";
import { nativeRequire } from "./native-modules.ts";

const ort = nativeRequire()("onnxruntime-node") as typeof import("onnxruntime-node");
const { modelDir, weights, dimension }: { modelDir: string; weights: string; dimension: number } = workerData;
const tokenizer = new Tokenizer(JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")),
  JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")));
const session = await ort.InferenceSession.create(weights, { executionProviders: ["cpu"], intraOpNumThreads: 2 });

parentPort!.on("message", async ({ id, text }: { id: number; text: string }) => {
  const tokens = tokenizer.encode(text).ids;
  const ids = tokens.length > 512 ? [...tokens.slice(0, 511), tokens.at(-1)!] : tokens;
  const tensor = (values: bigint[]) => new ort.Tensor("int64", BigInt64Array.from(values), [1, ids.length]);
  const output = await session.run({
    input_ids: tensor(ids.map(BigInt)),
    attention_mask: tensor(ids.map(() => 1n)),
    token_type_ids: tensor(ids.map(() => 0n)),
  });
  const cls = (output.last_hidden_state!.data as Float32Array).slice(0, dimension);
  const norm = Math.hypot(...cls);
  parentPort!.postMessage({ id, vector: cls.map(v => v / norm) });
});
