// Small JSON persistence for the Solana side of LOCKEY: atomic writes, one folder (LOCKEY_SOL_DATA_DIR).
import fs from "node:fs";
import path from "node:path";

// one folder per cluster: devnet test configs/coins never mix with mainnet ones
export const DATA_DIR = process.env.LOCKEY_SOL_DATA_DIR
  || path.join(process.cwd(), "data", "solana", process.env.SOLANA_CLUSTER === "mainnet" ? "mainnet" : "devnet");
fs.mkdirSync(path.join(DATA_DIR, "tokens"), { recursive: true });

export const file = (...p) => path.join(DATA_DIR, ...p);

export function readJson(f, fallback) {
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fallback; }
}

export function writeJson(f, value) {
  const tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, f);
}

// A JSON document kept in memory and saved shortly after each change (atomic tmp + rename).
// New keys in `fallback` are filled in when an older file is loaded.
export function store(name, fallback) {
  const f = file(name);
  const data = readJson(f, structuredClone(fallback));
  for (const [k, v] of Object.entries(fallback)) if (data[k] === undefined) data[k] = structuredClone(v);
  let timer = null;
  const flushNow = () => { clearTimeout(timer); timer = null; writeJson(f, data); };
  return { data, save() { if (!timer) timer = setTimeout(flushNow, 300); }, flushNow };
}

export async function readBody(req, max = 32_000) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error("Request too large."), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}
