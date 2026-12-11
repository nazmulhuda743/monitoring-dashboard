import "server-only";

import { inflateRawSync } from "node:zlib";

/**
 * Minimal read-only Freshchat (Conversations) API v2 client. Server-only.
 *
 * Freshchat has no "list all conversations" endpoint, so the dashboard uses
 * the raw-report ("extract") API: POST /v2/reports/raw starts a CSV export
 * for one event type and a time window (≤ 1 month), GET /v2/reports/raw/{id}
 * says when it is ready and where to download it.
 * Docs: https://developers.freshchat.com/api/ (Reports) and the Freshworks
 * "Freshchat Reports API" PDF (event names and CSV columns).
 */

export type ReportEvent = "Conversation-Created" | "First-Response-Time" | "Conversation-Resolved" | "Conversation-Agent-Assigned";

export interface FcAgent {
  id: string;
  first_name?: string;
  last_name?: string;
  email?: string;
}

export interface FreshchatClientOptions {
  baseUrl: string; // https://<account>.freshchat.com (no /v2)
  apiKey: string;
  /** Wait between "is the report ready?" checks. */
  pollMs?: number;
  /** Give up on a report after this long. */
  timeoutMs?: number;
}

export class FreshchatError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** All http(s) URLs anywhere in a JSON value (the report's download link). */
export function findUrls(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") {
    if (/^https?:\/\//.test(v)) out.push(v);
  } else if (Array.isArray(v)) v.forEach((x) => findUrls(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => findUrls(x, out));
  return out;
}

/** First file of a .zip (stored or deflated). Reports may come zipped. */
export function unzipFirst(buf: Buffer): Buffer {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new FreshchatError("not a zip file");
  const method = buf.readUInt16LE(8);
  const flags = buf.readUInt16LE(6);
  let size = buf.readUInt32LE(18);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  if (flags & 0x08 || size === 0) {
    // Sizes are in the central directory: find it via the end record.
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new FreshchatError("broken zip file");
    const cd = buf.readUInt32LE(eocd + 16);
    size = buf.readUInt32LE(cd + 20);
  }
  const data = buf.subarray(start, start + size);
  if (method === 0) return data;
  if (method === 8) return inflateRawSync(data);
  throw new FreshchatError(`unsupported zip method ${method}`);
}

/** Small RFC 4180 CSV parser → objects keyed by the (lower-cased) header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      endCell();
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell || row.length) {
    endCell();
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim() !== ""));
  if (!head) return [];
  const keys = head.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

export function createFreshchatClient({ baseUrl, apiKey, pollMs = 2000, timeoutMs = 45_000 }: FreshchatClientOptions) {
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" };

  async function call(path: string, init?: RequestInit): Promise<unknown> {
    const res = await fetch(`${baseUrl}/v2${path}`, { ...init, headers, cache: "no-store" });
    if (!res.ok) throw new FreshchatError(`Freshchat ${path.split("?")[0]} → HTTP ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }

  async function download(url: string): Promise<Record<string, string>[]> {
    // Signed storage links must not get the API key.
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new FreshchatError(`Freshchat report download → HTTP ${res.status}`);
    let buf: Buffer = Buffer.from(await res.arrayBuffer());
    if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) buf = unzipFirst(buf);
    return parseCsv(buf.toString("utf8"));
  }

  return {
    /** Start a raw report (CSV) for [start, end]; returns its id. */
    async startReport(event: ReportEvent, start: Date, end: Date): Promise<string> {
      const created = (await call("/reports/raw", {
        method: "POST",
        body: JSON.stringify({ start: start.toISOString(), end: end.toISOString(), event, format: "csv" }),
      })) as { id?: string };
      if (!created.id) throw new FreshchatError(`Freshchat report ${event}: no id returned`);
      return created.id;
    },
    /** The report's rows once it is ready, else null (still being prepared). */
    async reportRows(id: string): Promise<Record<string, string>[] | null> {
      const r = (await call(`/reports/raw/${encodeURIComponent(id)}`)) as Record<string, unknown>;
      const status = String(r.status ?? "").toUpperCase();
      const urls = findUrls(r);
      if (status === "FAILED" || status === "ERROR") throw new FreshchatError(`Freshchat report ${id} failed`);
      if (!urls.length || !(status === "" || status === "COMPLETED" || status === "COMPLETE" || status === "SUCCESS")) return null;
      const all: Record<string, string>[] = [];
      for (const u of urls) all.push(...(await download(u)));
      return all;
    },
    /** Start a report and wait for it (up to timeoutMs). */
    async report(event: ReportEvent, start: Date, end: Date): Promise<Record<string, string>[]> {
      const id = await this.startReport(event, start, end);
      const until = Date.now() + timeoutMs;
      for (;;) {
        const rows = await this.reportRows(id);
        if (rows) return rows;
        if (Date.now() > until) throw new FreshchatError(`Freshchat report ${event} not ready after ${Math.round(timeoutMs / 1000)}s`);
        await sleep(pollMs);
      }
    },
    async agents(): Promise<FcAgent[]> {
      const out: FcAgent[] = [];
      for (let page = 1; page <= 5; page++) {
        const r = (await call(`/agents?items_per_page=100&page=${page}`)) as { agents?: FcAgent[] };
        const batch = r.agents ?? [];
        out.push(...batch);
        if (batch.length < 100) break;
      }
      return out;
    },
  };
}
