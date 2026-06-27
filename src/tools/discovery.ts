/**
 * Discovery tools — thin MCP wrappers around DiscoveryClient.
 */
import { DiscoveryClient, type Timeframe } from "../api/discovery.js";
import type { RateLimiter } from "../utils/rateLimit.js";

export class DiscoveryTool {
  private api: DiscoveryClient;
  constructor(client: any, rateLimiter: RateLimiter) {
    this.api = new DiscoveryClient(client, rateLimiter);
  }
  premarketMovers(i: { market?: string; direction?: "up" | "down"; min_change?: number; min_price?: number; min_avg_volume?: number; limit?: number }) { return this.api.premarketMovers(i); }
  volumeSurge(i: { market?: string; min_rel_volume?: number; min_price?: number; min_avg_volume?: number; limit?: number }) { return this.api.volumeSurge(i); }
  nearExtremes(i: { market?: string; direction?: "high" | "low"; basis?: "52w" | "all"; within_pct?: number; universe?: number; limit?: number }) { return this.api.nearExtremes(i); }
  dividendCalendar(i: { symbols?: string[]; market?: string; within_days?: number }) { return this.api.dividendCalendar(i); }
  scanConditions(i: { symbols: string[]; conditions: Array<{ field: string; operator: any; value: number; timeframe?: Timeframe }> }) { return this.api.scanConditions(i); }
  sectorDeepDive(i: { sector: string; market?: string; sort_by?: string; sort_order?: "asc" | "desc"; min_price?: number; min_avg_volume?: number; limit?: number }) { return this.api.sectorDeepDive(i); }
  marketPulse(i: { symbols?: string[] }) { return this.api.marketPulse(i); }
}
