// Same-origin IPFS image proxy for token logos. Public gateways rate-limit (429) and Pinata's refuses to be
// embedded on other sites, so the server fetches the image once (trying several gateways) and caches it on disk.
import { NextRequest, NextResponse } from "next/server";
import { readIpfs, imageType } from "@/server/solana/ipfs.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;
const SVG = (buf: Buffer) => /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(buf.subarray(0, 300).toString("utf8"));

export async function GET(_req: NextRequest, ctx: { params: { cid: string } }) {
  const cid = ctx.params.cid;
  if (!CID.test(cid)) return new NextResponse("bad cid", { status: 400 });
  const buf: Buffer | null = await readIpfs(cid, 5_000_000).catch(() => null);
  if (!buf) return new NextResponse("not found on IPFS right now", { status: 504, headers: { "Cache-Control": "no-store" } });
  const type = imageType(buf) || (SVG(buf) ? "image/svg+xml" : "");
  if (!type) return new NextResponse("not an image", { status: 415 });
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // an SVG opened directly can't run scripts
      ...(type === "image/svg+xml" && { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" }),
    },
  });
}
