/**
 * Calendar & News API
 *
 * These use TradingView hosts OTHER than the scanner (economic-calendar.* and
 * news-headlines.*). They are unofficial/undocumented endpoints and may change,
 * so every method is defensively parsed and degrades to a clear error rather
 * than throwing raw. Powers: economic_calendar, get_news.
 */

import fetch from "node-fetch";
import type { Cache } from "../utils/cache.js";
import type { RateLimiter } from "../utils/rateLimit.js";

const ECON_BASE = "https://economic-calendar.tradingview.com/events";
const NEWS_BASE = "https://news-headlines.tradingview.com/v2/headlines";
const TIMEOUT_MS = 10000;
const COMMON_HEADERS = {
  "User-Agent": "tradingview-mcp-server",
  Origin: "https://www.tradingview.com",
  Referer: "https://www.tradingview.com/",
  Accept: "application/json",
};

async function getJson(url: string): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: COMMON_HEADERS, signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`Upstream ${res.status} ${res.statusText}`);
    return await res.json();
  } catch (e) {
    clearTimeout(timeout);
    if ((e as Error).name === "AbortError") throw new Error("Request timeout");
    throw e;
  }
}

export class CalendarClient {
  constructor(private cache: Cache, private rateLimiter: RateLimiter) {}

  // ---- economic_calendar --------------------------------------------------
  async economicCalendar(input: {
    from?: string;            // ISO date; default today
    to?: string;              // ISO date; default +7d
    countries?: string[];     // e.g. ["US"]; default ["US"]
    min_importance?: -1 | 0 | 1; // -1 low .. 1 high; default 0
  }) {
    const today = new Date();
    const from = input.from ?? today.toISOString().slice(0, 10);
    const to = input.to ?? new Date(today.getTime() + 7 * 86400000).toISOString().slice(0, 10);
    const countries = (input.countries ?? ["US"]).join(",");
    const minImportance = input.min_importance ?? 0;

    const cacheKey = JSON.stringify({ t: "econ", from, to, countries, minImportance });
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;

    const url = `${ECON_BASE}?from=${encodeURIComponent(from + "T00:00:00.000Z")}` +
      `&to=${encodeURIComponent(to + "T23:59:59.000Z")}` +
      `&countries=${encodeURIComponent(countries)}&minImportance=${minImportance}`;

    await this.rateLimiter.acquire();
    let raw: any;
    try { raw = await getJson(url); }
    catch (e) {
      return { source: "tradingview-economic-calendar", from, to, countries, error: (e as Error).message,
        note: "Unofficial endpoint — may require different params/headers. Verify on your machine." };
    }

    const arr: any[] = Array.isArray(raw?.result) ? raw.result : Array.isArray(raw) ? raw : [];
    const events = arr.map((e) => ({
      title: e.title ?? e.indicator ?? null,
      country: e.country ?? null,
      importance: e.importance ?? null,
      date: e.date ?? null,
      actual: e.actual ?? null,
      forecast: e.forecast ?? null,
      previous: e.previous ?? null,
      currency: e.currency ?? null,
      period: e.period ?? null,
    }));
    const result = { source: "tradingview-economic-calendar", from, to, countries, count: events.length, events };
    this.cache.set(cacheKey, result);
    return result;
  }

  // ---- get_news -----------------------------------------------------------
  async getNews(input: { symbol?: string; limit?: number }) {
    const limit = Math.min(Math.max(input.limit ?? 15, 1), 50);
    const params = new URLSearchParams({ client: "overview", lang: "en" });
    if (input.symbol) params.set("symbol", input.symbol);

    const cacheKey = JSON.stringify({ t: "news", symbol: input.symbol ?? "market", limit });
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;

    const url = `${NEWS_BASE}?${params.toString()}`;
    await this.rateLimiter.acquire();
    let raw: any;
    try { raw = await getJson(url); }
    catch (e) {
      return { source: "tradingview-news", symbol: input.symbol ?? null, error: (e as Error).message,
        note: "Unofficial endpoint — may require different params/headers. Verify on your machine." };
    }

    const items: any[] = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
    const headlines = items.slice(0, limit).map((n) => ({
      title: n.title ?? null,
      published: n.published ? new Date(n.published * 1000).toISOString() : (n.published_at ?? null),
      source: n.source ?? n.provider ?? null,
      urgency: n.urgency ?? null,
      link: n.link ?? n.storyPath ?? n.url ?? null,
    }));
    const result = { source: "tradingview-news", symbol: input.symbol ?? null, count: headlines.length, headlines };
    this.cache.set(cacheKey, result);
    return result;
  }
}
