// Pins a token's metadata JSON (name, ticker, image, links) to IPFS and returns ipfs://<cid>.
// Used by Elysium launches: the LOCKEY contract stores one metadataURI per token.
import { NextRequest, NextResponse } from "next/server";
import { pinJson, hasPinata } from "@/server/solana/ipfs.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const clean = (s: unknown, n: number) => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);
const link = (u: unknown) => {
  const s = String(u || "").trim();
  if (!s) return "";
  try { const x = new URL(s); return x.protocol === "https:" ? x.href.slice(0, 200) : ""; } catch { return ""; }
};

export async function POST(req: NextRequest) {
  if (!hasPinata()) return NextResponse.json({ error: "Uploads are not set up yet (PINATA_JWT missing)." }, { status: 503 });
  const text = await req.text();
  if (text.length > 8000) return NextResponse.json({ error: "Request too large." }, { status: 413 });
  let b: Record<string, unknown>;
  try { b = JSON.parse(text || "{}"); } catch { return NextResponse.json({ error: "Bad JSON." }, { status: 400 }); }

  const name = clean(b.name, 32);
  const symbol = clean(b.symbol, 10).replace(/^\$/, "").toUpperCase();
  const image = String(b.image || "").trim();
  if (name.length < 2) return NextResponse.json({ error: "Name: 2 to 32 characters." }, { status: 400 });
  if (!/^[A-Z0-9]{2,10}$/.test(symbol)) return NextResponse.json({ error: "Ticker: 2 to 10 letters or numbers." }, { status: 400 });
  if (!/^ipfs:\/\/[A-Za-z0-9]{40,80}$/.test(image) && !link(image)) {
    return NextResponse.json({ error: "Logo must be an ipfs:// or https:// image." }, { status: 400 });
  }

  const meta = {
    name, symbol, description: clean(b.description, 500), image,
    ...(link(b.website) && { website: link(b.website) }),
    ...(link(b.twitter) && { twitter: link(b.twitter) }),
    ...(link(b.telegram) && { telegram: link(b.telegram) }),
    ...(link(b.discord) && { discord: link(b.discord) }),
    createdOn: "LOCKEY",
  };
  try {
    const cid = await pinJson(meta, `${symbol}-metadata`);
    return NextResponse.json({ uri: `ipfs://${cid}`, metadata: meta });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
