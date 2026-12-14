// IPFS through Pinata: coin images and metadata JSON. Images are served back through /img/<cid> with a disk cache.
import fs from "node:fs";
import { file } from "./store.js";

// Auth: a JWT (long, starts with eyJ) or an API key + secret pair.
const JWT = () => (process.env.PINATA_JWT || "").trim();
const KEY = () => (process.env.PINATA_API_KEY || "").trim();
const SECRET = () => (process.env.PINATA_SECRET || "").trim();
const auth = () => JWT().split(".").length === 3 ? { Authorization: `Bearer ${JWT()}` } : (KEY() && SECRET() ? { pinata_api_key: KEY(), pinata_secret_api_key: SECRET() } : null);
export const hasPinata = () => Boolean(auth());
const GATEWAY = (process.env.PINATA_GATEWAY || "https://gateway.pinata.cloud").replace(/\/$/, "");
export const publicUrl = (cid) => `https://ipfs.io/ipfs/${cid}`; // what goes on-chain and into metadata (standard, gateway-neutral)

async function pinata(path, body, headers = {}) {
  if (!hasPinata()) throw Object.assign(new Error("Uploads are not set up yet (Pinata key missing)."), { status: 503 });
  const r = await fetch("https://api.pinata.cloud" + path, { method: "POST", headers: { ...auth(), ...headers }, body, signal: AbortSignal.timeout(30_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.IpfsHash) throw Object.assign(new Error("Upload failed: " + (j.error?.details || j.error || r.status)), { status: 502 });
  return j.IpfsHash;
}

export async function pinImage(buf, mime) {
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type: mime }), "logo." + (mime.split("/")[1] || "png").replace("jpeg", "jpg").replace("svg+xml", "svg"));
  fd.append("pinataOptions", JSON.stringify({ cidVersion: 1 }));
  const cid = await pinata("/pinning/pinFileToIPFS", fd);
  fs.mkdirSync(file("img"), { recursive: true });
  fs.writeFileSync(file("img", cid), buf); // warm the cache
  return cid;
}

export async function pinJson(obj, name) {
  return pinata("/pinning/pinJSONToIPFS", JSON.stringify({ pinataContent: obj, pinataMetadata: { name }, pinataOptions: { cidVersion: 1 } }), { "Content-Type": "application/json" });
}

// cid from "ipfs://cid", ".../ipfs/cid" or a bare cid
export const cidOf = (u) => (String(u || "").match(/(?:ipfs:\/\/|\/ipfs\/)?\b((?:Qm[1-9A-HJ-NP-Za-km-z]{44})|(?:b[a-z2-7]{50,}))/) || [])[1] || "";

// read an IPFS file (metadata or image), cached on disk
const inflight = new Map();
export async function readIpfs(cid, max = 4_000_000) {
  const f = file("img", cid);
  if (fs.existsSync(f)) return fs.readFileSync(f);
  if (inflight.has(cid)) return inflight.get(cid);
  const p = (async () => {
    // several public gateways at once: each one rate-limits (429) on its own; the first good answer wins
    const ctrl = new AbortController();
    const one = async (base) => {
      const r = await fetch(`${base}/ipfs/${cid}`, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(20_000)]) });
      if (!r.ok) throw new Error(String(r.status));
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > max) throw new Error("too large");
      return buf;
    };
    try {
      const buf = await Promise.any([GATEWAY, "https://dweb.link", "https://ipfs.io", "https://w3s.link", "https://4everland.io"].map(one));
      ctrl.abort(); // stop the slower gateways
      fs.mkdirSync(file("img"), { recursive: true });
      fs.writeFileSync(f, buf);
      return buf;
    } catch {
      return null; // every gateway failed or the file is too large
    }
  })();
  inflight.set(cid, p);
  try { return await p; } finally { inflight.delete(cid); }
}

// what kind of image is this (by magic bytes) — anything else is refused
export function imageType(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.subarray(0, 4).toString() === "GIF8") return "image/gif";
  if (buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return "";
}
