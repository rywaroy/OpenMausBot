import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeFileAtomic } from "../server/atomic.ts";
import { modelDir, modelRevision } from "../server/directory-embedding.ts";

const files = {
  "tokenizer.json": "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26",
  "tokenizer_config.json": "e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a",
  "onnx/model_int8.onnx": "b9837c19ce154ff0726d398ee77abbc03a7faf0476c6f93016c84e531be7ebb5",
};
mkdirSync(modelDir, { recursive: true });
for (const [path, digest] of Object.entries(files)) {
  const name = basename(path);
  const data = process.argv[2] ? readFileSync(join(process.argv[2], name))
    : Buffer.from(await (await fetch("https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/" + modelRevision + "/" + path)).arrayBuffer());
  if (createHash("sha256").update(data).digest("hex") !== digest) throw new Error("Model file failed verification: " + name);
  writeFileAtomic(join(modelDir, name), data);
}
console.log("Local directory model installed at " + modelDir);
