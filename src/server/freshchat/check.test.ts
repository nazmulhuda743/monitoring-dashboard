import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFreshchat } from "./check";

let server: Server;
let url = "";
const SIGNED = "https://bucket.s3.amazonaws.com/x.zip?X-Amz-Signature=secret";

beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "r1", status: "COMPLETED", links: [{ link: { rel: "extraction", href: SIGNED }, deeper: { a: { b: { c: SIGNED } } } }] }));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

describe("Freshchat setup check", () => {
  it("shows report status but never a download link, at any depth", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "fcc-")), "store.json");
    writeFileSync(file, JSON.stringify({ "freshchat:job": { startedAt: Date.now() - 60_000, ids: { "Conversation-Created": "r1" } } }));
    const r = await checkFreshchat({ FRESHCHAT_API_URL: url, FRESHCHAT_API_KEY: "k", STORE_FILE: file });
    const out = JSON.stringify(r);
    expect(out).toContain("COMPLETED");
    expect(out).not.toContain("amazonaws");
    expect(out).not.toContain("Signature");
  });
});
