import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const modelRevision = "75c43b069aac4d136ba6bc1122f995fedcfd2781";
export const modelDir = process.env.OMB_EMBEDDING_DIR ?? join(homedir(), ".cache", "openmausbot", "bge-small-zh-v1.5", modelRevision);
const weights = join(modelDir, "model_int8.onnx");
export const embeddingVersion = existsSync(weights) ? modelRevision + ":int8-cls-1" : "lexical";
export const dimension = 512;

async function load() {
  const [{ Tokenizer }, ort] = await Promise.all([import("@huggingface/tokenizers"), import("onnxruntime-node")]);
  const tokenizer = new Tokenizer(JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")),
    JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")));
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["cpu"], intraOpNumThreads: 2 });
  return async (text: string) => {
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
    return cls.map(v => v / norm);
  };
}

let model: ReturnType<typeof load> | undefined;
export async function embed(text: string) {
  model ??= load();
  return (await model)(text);
}
