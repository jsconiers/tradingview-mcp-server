/**
 * Calendar & News tools — thin MCP wrappers around CalendarClient.
 */
import { CalendarClient } from "../api/calendar.js";
import type { Cache } from "../utils/cache.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export class CalendarTool {
  private api: CalendarClient;
  constructor(cache: Cache, rateLimiter: RateLimiter) {
    this.api = new CalendarClient(cache, rateLimiter);
  }
  economicCalendar(i: { from?: string; to?: string; countries?: string[]; min_importance?: -1 | 0 | 1 }) { return this.api.economicCalendar(i); }
  getNews(i: { symbol?: string; limit?: number }) { return this.api.getNews(i); }
}
