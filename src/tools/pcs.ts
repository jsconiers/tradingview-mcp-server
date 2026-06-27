/**
 * PCS tool — thin MCP wrapper around PcsClient.
 * On-demand Step-2 entry confirmation for the ASD 0DTE put-credit-spread strategy.
 */
import { PcsClient } from "../api/pcs.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export class PcsTool {
  private api: PcsClient;
  constructor(client: any, rateLimiter: RateLimiter) {
    this.api = new PcsClient(client, rateLimiter);
  }
  confirm(i: { symbol?: string; fast_ema?: number; slow_ema?: number; ema_timeframe?: string }) {
    return this.api.confirm(i);
  }
}
