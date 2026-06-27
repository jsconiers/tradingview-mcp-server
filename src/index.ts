#!/usr/bin/env node

/**
 * TradingView MCP Server
 * Unofficial MCP server for TradingView stock screener API
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { TradingViewClient } from "./api/client.js";
import { SearchClient } from "./api/search.js";
import { MetainfoClient } from "./api/metainfo.js";
import { ScreenTool } from "./tools/screen.js";
import { SearchTool } from "./tools/search.js";
import { MetainfoTool } from "./tools/metainfo.js";
import { TATool } from "./tools/ta.js";
import { FieldsTool } from "./tools/fields.js";
import { AnalyticsTool } from "./tools/analytics.js";
import { CalendarTool } from "./tools/calendar.js";
import { DiscoveryTool } from "./tools/discovery.js";
import { CandleTool } from "./tools/candles.js";
import { PcsTool } from "./tools/pcs.js";
import { PresetsTool, PRESETS } from "./resources/presets.js";
import { Cache } from "./utils/cache.js";
import { RateLimiter } from "./utils/rateLimit.js";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

// Configuration from environment
const CACHE_TTL = parseInt(process.env.CACHE_TTL_SECONDS || "300");
const RATE_LIMIT_RPM = parseInt(process.env.RATE_LIMIT_RPM || "10");

// Initialize components
const client = new TradingViewClient();
const searchClient = new SearchClient();
const metainfoClient = new MetainfoClient();
const cache = new Cache(CACHE_TTL);
const rateLimiter = new RateLimiter(RATE_LIMIT_RPM);
const screenTool = new ScreenTool(client, cache, rateLimiter);
const searchTool = new SearchTool(searchClient, cache, rateLimiter);
const metainfoTool = new MetainfoTool(metainfoClient, cache, rateLimiter);
const taTool = new TATool(client, cache, rateLimiter);
const fieldsTool = new FieldsTool();
const presetsTool = new PresetsTool();
const analyticsTool = new AnalyticsTool(client, cache, rateLimiter);
const calendarTool = new CalendarTool(cache, rateLimiter);
const discoveryTool = new DiscoveryTool(client, rateLimiter);
const candleTool = new CandleTool(client, rateLimiter);
const pcsTool = new PcsTool(client, rateLimiter);

// Start cache cleanup
cache.startCleanup();

// Create MCP server
const server = new Server(
  {
    name: "tradingview-mcp-server",
    version: pkg.version,
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "screen_stocks",
        description:
          "Screen stocks based on fundamental and technical criteria. Returns stocks matching the specified filters.",
        inputSchema: {
          type: "object",
          properties: {
            filters: {
              type: "array",
              description: "Array of filter conditions to apply",
              items: {
                type: "object",
                properties: {
                  field: {
                    type: "string",
                    description:
                      "Field name to filter on. String fields (sector, exchange, industry, market) support 'equal' and 'in_range' operators. Cross-field comparison: use another field name as value (e.g., SMA50 crosses_above SMA200 for golden cross).",
                  },
                  operator: {
                    type: "string",
                    description: "Comparison operator",
                    enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal", "in_range", "not_in_range", "crosses", "crosses_above", "crosses_below", "match", "above_percent", "below_percent", "has", "has_none_of", "empty", "not_empty"],
                  },
                  value: {
                    description:
                      "Value to compare against. Not required for 'empty' and 'not_empty' operators. Use number, string, or [min, max] array for in_range. For above_percent/below_percent, use [field_name, percent_number] e.g. ['SMA200', 10] means 10% above/below SMA200. For has/has_none_of, use an array of strings for set-type fields like typespecs.",
                  },
                },
                required: ["field", "operator"],
                examples: [
                  {"field": "return_on_equity", "operator": "greater", "value": 15},
                  {"field": "RSI", "operator": "in_range", "value": [40, 60]},
                  {"field": "SMA50", "operator": "crosses_above", "value": "SMA200"},
                  {"field": "sector", "operator": "equal", "value": "Technology"},
                  {"field": "exchange", "operator": "in_range", "value": ["NASDAQ", "NYSE"]},
                  {"field": "close", "operator": "above_percent", "value": ["SMA200", 10]},
                  {"field": "typespecs", "operator": "has", "value": ["common"]},
                  {"field": "dividends_yield_current", "operator": "empty"}
                ],
              },
            },
            markets: {
              type: "array",
              items: { type: "string" },
              description: "Markets to scan. Valid values: america, uk, germany, france, italy, spain, sweden, norway, denmark, finland, brazil, india, japan, hongkong, china, australia, canada, turkey, uae, and 30+ more. Default: ['america']",
            },
            sort_by: {
              type: "string",
              description: "Field to sort results by. Default: 'market_cap_basic'",
            },
            sort_order: {
              type: "string",
              enum: ["asc", "desc"],
              description: "Sort order. Default: 'desc'",
            },
            limit: {
              type: "number",
              description: "Number of results to return (1-200). Default: 20",
              minimum: 1,
              maximum: 200,
            },
            columns: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific columns to include in results. If not provided, uses minimal default columns. Presets may define extended column sets.",
            },
          },
          required: [],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "list_fields",
        description:
          "List available fields for filtering and display. Use this to discover what fields you can filter and sort by.",
        inputSchema: {
          type: "object",
          properties: {
            asset_type: {
              type: "string",
              enum: ["stock", "forex", "crypto", "etf"],
              description: "Type of asset. Default: 'stock'",
            },
            category: {
              type: "string",
              enum: ["fundamental", "technical", "performance"],
              description: "Filter fields by category. If omitted, returns all categories",
            },
          },
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "get_preset",
        description:
          "Get a pre-configured screening strategy. Returns filter configuration for the strategy.\n\nAvailable presets:\n- quality_stocks: High-quality low-volatility stocks (conservative)\n- value_stocks: Undervalued stocks with low P/E and P/B\n- dividend_stocks: High dividend yield with consistent payout\n- momentum_stocks: Strong recent performance and technical momentum\n- growth_stocks: High-growth companies with expanding revenue/earnings\n- quality_growth_screener: Comprehensive quality+growth screen with technical filters\n- market_indexes: Global market indexes for regime analysis (use lookup_symbols)",
        inputSchema: {
          type: "object",
          properties: {
            preset_name: {
              type: "string",
              description:
                "Key of preset to retrieve. See tool description for available keys.",
            },
          },
          required: ["preset_name"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "list_presets",
        description: "List all available preset screening strategies. Returns key, name, and description for each preset. Use the key with get_preset.",
        inputSchema: {
          type: "object",
          properties: {},
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "screen_forex",
        description:
          "Screen forex pairs based on technical criteria. Returns forex pairs matching the specified filters.",
        inputSchema: {
          type: "object",
          properties: {
            filters: {
              type: "array",
              description: "Array of filter conditions to apply",
              items: {
                type: "object",
                properties: {
                  field: {
                    type: "string",
                    description:
                      "Field name to filter on. Common fields: RSI, ATR, ADX, close, change, volume, SMA50, SMA200, Perf.W, Perf.1M, Perf.3M. Cross-field comparison: use another field name as value (e.g., SMA50 crosses_above SMA200).",
                  },
                  operator: {
                    type: "string",
                    description: "Comparison operator",
                    enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal", "in_range", "not_in_range", "crosses", "crosses_above", "crosses_below", "match", "above_percent", "below_percent", "has", "has_none_of", "empty", "not_empty"],
                  },
                  value: {
                    description:
                      "Value to compare against. Not required for 'empty' and 'not_empty' operators. Use number, string, or [min, max] array for in_range. For above_percent/below_percent, use [field_name, percent_number] e.g. ['SMA200', 10].",
                  },
                },
                required: ["field", "operator"],
                examples: [
                  {"field": "RSI", "operator": "in_range", "value": [40, 60]},
                  {"field": "change", "operator": "greater", "value": 0.5},
                  {"field": "ATR", "operator": "greater", "value": 0.001},
                  {"field": "SMA50", "operator": "crosses_above", "value": "SMA200"},
                  {"field": "volume", "operator": "greater", "value": 1000},
                  {"field": "close", "operator": "above_percent", "value": ["SMA200", 5]}
                ],
              },
            },
            sort_by: {
              type: "string",
              description: "Field to sort results by. Default: 'volume'",
            },
            sort_order: {
              type: "string",
              enum: ["asc", "desc"],
              description: "Sort order. Default: 'desc'",
            },
            limit: {
              type: "number",
              description: "Number of results to return (1-200). Default: 20",
              minimum: 1,
              maximum: 200,
            },
            columns: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific columns to include in results. If not provided, uses default columns.",
            },
          },
          required: [],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "screen_crypto",
        description:
          "Screen cryptocurrencies based on technical and market criteria. Returns cryptocurrencies matching the specified filters.",
        inputSchema: {
          type: "object",
          properties: {
            filters: {
              type: "array",
              description: "Array of filter conditions to apply",
              items: {
                type: "object",
                properties: {
                  field: {
                    type: "string",
                    description:
                      "Field name to filter on. Common fields: market_cap_basic, RSI, close, change, volume, Perf.1M, Perf.3M, Volatility.M. Cross-field comparison: use another field name as value.",
                  },
                  operator: {
                    type: "string",
                    description: "Comparison operator",
                    enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal", "in_range", "not_in_range", "crosses", "crosses_above", "crosses_below", "match", "above_percent", "below_percent", "has", "has_none_of", "empty", "not_empty"],
                  },
                  value: {
                    description:
                      "Value to compare against. Not required for 'empty' and 'not_empty' operators. Use number, string, or [min, max] array for in_range. For above_percent/below_percent, use [field_name, percent_number] e.g. ['SMA200', 10].",
                  },
                },
                required: ["field", "operator"],
                examples: [
                  {"field": "RSI", "operator": "in_range", "value": [40, 70]},
                  {"field": "market_cap_basic", "operator": "greater", "value": 1000000000},
                  {"field": "change", "operator": "greater", "value": 2},
                  {"field": "volume", "operator": "greater", "value": 10000000},
                  {"field": "Perf.1M", "operator": "greater", "value": 10},
                  {"field": "close", "operator": "above_percent", "value": ["SMA200", 10]}
                ],
              },
            },
            sort_by: {
              type: "string",
              description: "Field to sort results by. Default: 'market_cap_basic'",
            },
            sort_order: {
              type: "string",
              enum: ["asc", "desc"],
              description: "Sort order. Default: 'desc'",
            },
            limit: {
              type: "number",
              description: "Number of results to return (1-200). Default: 20",
              minimum: 1,
              maximum: 200,
            },
            columns: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific columns to include in results. If not provided, uses default columns.",
            },
          },
          required: [],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "screen_etf",
        description:
          "Screen ETFs (Exchange-Traded Funds) based on performance and technical criteria. Returns ETFs matching the specified filters.",
        inputSchema: {
          type: "object",
          properties: {
            filters: {
              type: "array",
              description: "Array of filter conditions to apply",
              items: {
                type: "object",
                properties: {
                  field: {
                    type: "string",
                    description:
                      "Field name to filter on. String fields (sector, exchange, industry, market) support 'equal' and 'in_range' operators. Cross-field comparison: use another field name as value (e.g., SMA50 crosses_above SMA200 for golden cross).",
                  },
                  operator: {
                    type: "string",
                    description: "Comparison operator",
                    enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal", "in_range", "not_in_range", "crosses", "crosses_above", "crosses_below", "match", "above_percent", "below_percent", "has", "has_none_of", "empty", "not_empty"],
                  },
                  value: {
                    description:
                      "Value to compare against. Not required for 'empty' and 'not_empty' operators. Use number, string, or [min, max] array for in_range. For above_percent/below_percent, use [field_name, percent_number] e.g. ['SMA200', 10].",
                  },
                },
                required: ["field", "operator"],
                examples: [
                  {"field": "return_on_equity", "operator": "greater", "value": 15},
                  {"field": "RSI", "operator": "in_range", "value": [40, 60]},
                  {"field": "SMA50", "operator": "crosses_above", "value": "SMA200"},
                  {"field": "sector", "operator": "equal", "value": "Technology"},
                  {"field": "exchange", "operator": "in_range", "value": ["NASDAQ", "NYSE"]},
                  {"field": "close", "operator": "above_percent", "value": ["SMA200", 5]}
                ],
              },
            },
            markets: {
              type: "array",
              items: { type: "string" },
              description: "Markets to scan. Valid values: america, uk, germany, france, italy, spain, sweden, norway, denmark, finland, brazil, india, japan, hongkong, china, australia, canada, turkey, uae, and 30+ more. Default: ['america']",
            },
            sort_by: {
              type: "string",
              description: "Field to sort results by. Default: 'market_cap_basic'",
            },
            sort_order: {
              type: "string",
              enum: ["asc", "desc"],
              description: "Sort order. Default: 'desc'",
            },
            limit: {
              type: "number",
              description: "Number of results to return (1-200). Default: 20",
              minimum: 1,
              maximum: 200,
            },
            columns: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific columns to include in results. If not provided, uses minimal default columns.",
            },
          },
          required: [],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "lookup_symbols",
        description:
          "Look up specific symbols (stocks, indexes, ETFs) by ticker. Use this for direct symbol lookup including market indexes like TVC:SPX, TVC:DJI, OMXSTO:OMXS30 that cannot be found via screening. Returns comprehensive data including ATH, 52-week highs/lows.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: {
              type: "array",
              items: { type: "string" },
              description: "Array of ticker symbols (e.g., ['TVC:SPX', 'NASDAQ:AAPL', 'OMXSTO:OMXS30']). Maximum 100 symbols.",
            },
            columns: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific columns to include. Default: name, close, change, volume, market_cap_basic, all_time_high, all_time_low, price_52_week_high, price_52_week_low.",
            },
          },
          required: ["symbols"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "search_symbols",
        description:
          "Search for TradingView symbols by name, ticker, or description. Discover exact symbol identifiers for stocks, forex, crypto, and more. Use this before screening when you need to find the correct symbol format.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search query (e.g., 'apple', 'bitcoin', ' ethereum')",
            },
            exchange: {
              type: "string",
              description: "Filter by exchange (e.g., 'NASDAQ', 'NYSE')",
            },
            asset_type: {
              type: "string",
              enum: ["stock", "forex", "crypto", "cfd", "futures", "index", "economic"],
              description: "Filter by asset type",
            },
            limit: {
              type: "number",
              description: "Maximum results to return (1-50, default: 20)",
              minimum: 1,
              maximum: 50,
            },
            start: {
              type: "number",
              description: "Offset for pagination (default: 0)",
            },
          },
          required: ["query"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "get_market_metainfo",
        description:
          "Get metadata about a TradingView market screener, including available fields and their types. Useful for discovering what fields can be used in screening queries.",
        inputSchema: {
          type: "object",
          properties: {
            market: {
              type: "string",
              description: "Market to get metainfo for (e.g., 'america', 'uk', 'germany', 'france')",
            },
            fields: {
              type: "array",
              items: { type: "string" },
              description: "Optional: specific field names to look up. If omitted, returns all available fields.",
            },
            mode: {
              type: "string",
              enum: ["summary", "raw"],
              description: "Output mode: 'summary' for normalized output (default), 'raw' for passthrough.",
            },
          },
          required: ["market"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "get_ta_summary",
        description:
          "Get TradingView-style technical analysis summary for one or more symbols across multiple timeframes. Returns buy/sell/neutral labels and recommendation scores based on oscillators and moving averages.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: {
              type: "array",
              items: { type: "string" },
              description: "Array of ticker symbols (e.g., ['NASDAQ:AAPL', 'NASDAQ:NVDA']). Maximum 50 symbols.",
            },
            timeframes: {
              type: "array",
              items: { type: "string" },
              description: "Timeframes for TA analysis. Valid: '1', '3', '5', '15', '30', '45', '60', '120', '180', '240', '1D', '1W', '1M'. Default: ['60', '240', '1D', '1W']",
            },
            include_components: {
              type: "boolean",
              description: "Include oscillator and moving average scores breakdown (default: true)",
            },
          },
          required: ["symbols"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "rank_by_ta",
        description:
          "Rank symbols by weighted technical analysis scores across timeframes. Useful for comparing which symbols have the strongest overall TA signals.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: {
              type: "array",
              items: { type: "string" },
              description: "Array of ticker symbols to rank (e.g., ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NASDAQ:NVDA']). Maximum 50.",
            },
            timeframes: {
              type: "array",
              items: { type: "string" },
              description: "Timeframes for TA analysis (default: ['60', '240', '1D', '1W'])",
            },
            weights: {
              type: "object",
              description: "Per-timeframe weights for ranking. Unspecified timeframes default to weight 1. Example: {\"1D\": 3, \"1W\": 2}",
            },
          },
          required: ["symbols"],
        },
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      {
        name: "get_indicators",
        description:
          "Get numeric technical indicator values for one or more symbols at a chosen timeframe. Returns raw readings (RSI, MACD, ATR, VWAP, EMA/SMA stack, Stochastics, ADX, CCI, Bollinger) rather than buy/sell labels. Use indicator set names (price, oscillators, moving_averages, volatility, all) and/or explicit TradingView column names.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers, e.g. ['NYSE:ICE','NASDAQ:AAPL']. Max 50." },
            indicators: { type: "array", items: { type: "string" }, description: "Set names (price, oscillators, moving_averages, volatility, all) and/or raw columns (RSI, ATR, VWAP, MACD.macd, EMA20...). Default: ['price','oscillators']." },
            timeframe: { type: "string", description: "1,3,5,15,30,45,60,120,180,240,1D,1W,1M. Default: 1D." },
          },
          required: ["symbols"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "ta_confluence",
        description:
          "Multi-timeframe confluence: summarises whether the TradingView signal agrees across timeframes and flags counter-trend setups (shortest timeframe disagreeing with the longest). Returns per-timeframe labels, an agreement ratio, an overall bias, and a counter_trend flag.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers. Max 50." },
            timeframes: { type: "array", items: { type: "string" }, description: "Ordered short to long. Default: ['5','15','60','240','1D']." },
          },
          required: ["symbols"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "scan_watchlist",
        description:
          "Scan a fixed set of symbols in one call and return a compact per-symbol row of price, key indicators (RSI/ATR/VWAP/SMA50/SMA200 by default), and a TA signal at the chosen timeframe. Ideal for a recurring watchlist sweep.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers. Max 100." },
            columns: { type: "array", items: { type: "string" }, description: "Optional override of the per-row columns." },
            ta_timeframe: { type: "string", description: "Timeframe for the TA signal column. Default: 1D." },
          },
          required: ["symbols"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "market_breadth",
        description:
          "Market breadth and sector rotation snapshot for a market. Samples the largest primary listings and reports advancers/decliners, advance-decline ratio, % above SMA50/SMA200, average change, and per-sector average change ranked best to worst.",
        inputSchema: {
          type: "object",
          properties: {
            market: { type: "string", description: "Market, e.g. 'america' (default), 'uk', 'germany'..." },
            universe: { type: "number", description: "How many top-cap names to sample (50-2000). Default: 500." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "relative_strength",
        description:
          "Relative strength of symbols versus a benchmark (default SP:SPX) across Perf.W/1M/3M/6M/Y/YTD. Returns the performance spread per horizon plus a blended rs_score, ranked strongest to weakest. (Performance spread, not statistical correlation.)",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers to rank. Max 50." },
            benchmark: { type: "string", description: "Benchmark ticker. Default: 'SP:SPX'." },
          },
          required: ["symbols"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "check_condition",
        description:
          "Evaluate a numeric threshold on a single symbol's field at a timeframe, on demand (pollable). Returns the actual value and whether the condition is currently true. For crossovers or set membership use screen_stocks filters.",
        inputSchema: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "Ticker, e.g. 'NYSE:ICE'." },
            field: { type: "string", description: "Column, e.g. 'RSI', 'close', 'ATR'." },
            operator: { type: "string", enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal"] },
            value: { type: "number", description: "Threshold to compare against." },
            timeframe: { type: "string", description: "Default: 1D." },
          },
          required: ["symbol", "field", "operator", "value"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "earnings_calendar",
        description:
          "Upcoming earnings. Either pass `symbols` to get each one's next earnings date and days-until, or omit symbols and pass `within_days` to screen a market for companies reporting in that window. Uses the scanner's earnings date fields.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers (max 100). If provided, screen mode is ignored." },
            market: { type: "string", description: "Screen-mode market. Default: 'america'." },
            within_days: { type: "number", description: "Screen-mode window in days (1-90). Default: 7." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "economic_calendar",
        description:
          "Economic events (CPI, FOMC, NFP, etc.) for a date range and country set. NOTE: uses an unofficial TradingView endpoint separate from the scanner; best-effort and may need header/param tweaks.",
        inputSchema: {
          type: "object",
          properties: {
            from: { type: "string", description: "ISO date (YYYY-MM-DD). Default: today." },
            to: { type: "string", description: "ISO date. Default: +7 days." },
            countries: { type: "array", items: { type: "string" }, description: "ISO country codes, e.g. ['US']. Default: ['US']." },
            min_importance: { type: "number", enum: [-1, 0, 1], description: "-1 low, 0 medium+, 1 high. Default: 0." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      },
      {
        name: "get_news",
        description:
          "Recent news headlines, market-wide or for a specific symbol. NOTE: uses an unofficial TradingView news endpoint separate from the scanner; best-effort and may need header/param tweaks.",
        inputSchema: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "Optional ticker, e.g. 'NASDAQ:AAPL'. Omit for general market news." },
            limit: { type: "number", description: "Max headlines (1-50). Default: 15." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      },
      {
        name: "premarket_movers",
        description:
          "Premarket gainers/losers for a market. Returns symbols with the largest premarket move plus gap and relative volume. NOTE: premarket fields only populate 4:00-9:30 ET; outside that window results will be empty.",
        inputSchema: {
          type: "object",
          properties: {
            market: { type: "string", description: "Market. Default: 'america'." },
            direction: { type: "string", enum: ["up", "down"], description: "Gainers ('up', default) or losers ('down')." },
            min_change: { type: "number", description: "Minimum absolute premarket % move. Default: 2." },
            min_price: { type: "number", description: "Liquidity floor: minimum share price. Default: 5. Set 0 to disable." },
            min_avg_volume: { type: "number", description: "Liquidity floor: minimum 10-day average volume. Default: 500000. Set 0 to disable." },
            limit: { type: "number", description: "Max rows (1-100). Default: 25." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "volume_surge",
        description:
          "Stocks trading on unusually high volume right now, ranked by relative volume (today vs its 10-day average). Surfaces names 'in play' before they show up on price screens.",
        inputSchema: {
          type: "object",
          properties: {
            market: { type: "string", description: "Market. Default: 'america'." },
            min_rel_volume: { type: "number", description: "Minimum relative volume (e.g. 2 = twice normal). Default: 2." },
            min_price: { type: "number", description: "Liquidity floor: minimum share price. Default: 5. Set 0 to disable." },
            min_avg_volume: { type: "number", description: "Liquidity floor: minimum 10-day average volume. Default: 500000. Set 0 to disable." },
            limit: { type: "number", description: "Max rows (1-100). Default: 25." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "near_extremes",
        description:
          "Stocks trading within a given percentage of their 52-week or all-time high or low. Use for breakout watch (near highs) or bounce/falling-knife watch (near lows). Computes distance client-side over a market sample.",
        inputSchema: {
          type: "object",
          properties: {
            market: { type: "string", description: "Market. Default: 'america'." },
            direction: { type: "string", enum: ["high", "low"], description: "Proximity to the high (default) or the low." },
            basis: { type: "string", enum: ["52w", "all"], description: "52-week (default) or all-time extreme." },
            within_pct: { type: "number", description: "Max distance from the extreme, in %. Default: 2." },
            universe: { type: "number", description: "How many top-cap names to sample (100-3000). Default: 1000." },
            limit: { type: "number", description: "Max rows (1-100). Default: 25." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "dividend_calendar",
        description:
          "Upcoming ex-dividend dates. Pass `symbols` for a specific set (returns next & last ex-date, yield, and payout-streak years), or omit symbols and pass `within_days` to screen a market for stocks going ex-dividend in that window.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers (max 100). If provided, screen mode is ignored." },
            market: { type: "string", description: "Screen-mode market. Default: 'america'." },
            within_days: { type: "number", description: "Screen-mode window in days (1-90). Default: 14." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "scan_conditions",
        description:
          "Evaluate many numeric threshold conditions across many symbols in one call. Each condition is {field, operator, value, timeframe?}. Returns, per symbol, which conditions are met plus all/any flags. A pollable multi-symbol alert panel.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers (max 50)." },
            conditions: {
              type: "array",
              description: "Up to 12 conditions.",
              items: {
                type: "object",
                properties: {
                  field: { type: "string", description: "Column, e.g. 'RSI', 'close', 'ATR'." },
                  operator: { type: "string", enum: ["greater", "less", "greater_or_equal", "less_or_equal", "equal", "not_equal"] },
                  value: { type: "number", description: "Threshold." },
                  timeframe: { type: "string", description: "Optional, e.g. '60','240','1D'. Default: 1D." },
                },
                required: ["field", "operator", "value"],
              },
            },
          },
          required: ["symbols", "conditions"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "sector_deep_dive",
        description:
          "Constituents of one sector ranked by performance/momentum, with a breadth summary (avg change, % above SMA50). Use after market_breadth flags a hot or cold sector. Sector names follow TradingView's taxonomy (e.g. 'Finance', 'Electronic Technology', 'Technology Services').",
        inputSchema: {
          type: "object",
          properties: {
            sector: { type: "string", description: "TradingView sector name (required)." },
            market: { type: "string", description: "Market. Default: 'america'." },
            sort_by: { type: "string", description: "Sort field. Default: 'Perf.1M'." },
            sort_order: { type: "string", enum: ["asc", "desc"], description: "Default: 'desc'." },
            min_price: { type: "number", description: "Liquidity floor: minimum share price. Default: 5. Set 0 to disable." },
            min_avg_volume: { type: "number", description: "Liquidity floor: minimum 10-day average volume. Default: 500000. Set 0 to disable." },
            limit: { type: "number", description: "Max rows (1-100). Default: 25." },
          },
          required: ["sector"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "market_pulse",
        description:
          "One-call macro regime snapshot: indices (SPX/NDX/DJI/RUT), VIX, DXY, US10Y, gold, oil, and BTC with price, change, and trailing performance. Override the basket via `symbols`.",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Optional basket override (tickers)." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "candle_patterns",
        description:
          "Detect TradingView-native candlestick patterns for specific symbols at a timeframe, classified bullish/bearish/indecision and reversal/continuation. Each fired reversal is gated by trend context: a bullish reversal is tagged a BUY setup only when it prints into a pullback/oversold, a bearish reversal a SELL setup only into strength, with a 0-100 strength score and confirmation status. Covers 11 of the classic patterns natively (hammer, inverted hammer, engulfing, morning/evening star, shooting star, hanging man, doji, spinning top, three white soldiers/black crows) plus harami, abandoned baby, kicking, tri-star and more. Not covered: piercing line, dark cloud cover, rising/falling three methods (need raw OHLC bars).",
        inputSchema: {
          type: "object",
          properties: {
            symbols: { type: "array", items: { type: "string" }, description: "Tickers (max 50)." },
            timeframe: { type: "string", description: "1,3,5,15,30,45,60,120,180,240,1D,1W,1M. Default: 1D." },
            include: { type: "string", enum: ["all", "bullish", "bearish", "reversal"], description: "Which patterns to report. Default: 'all'." },
          },
          required: ["symbols"],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "scan_reversals",
        description:
          "The alert: scan a watchlist (`symbols`) or a whole market for actionable candlestick reversal setups, ranked by strength. Bullish mode finds reversal candles printing in a pullback/oversold (buy-the-dip setups where selling pressure is subsiding); bearish mode finds reversal candles printing into strength. In market mode it first narrows to pullbacks (RSI<50 & below SMA20) or rallies, then checks for candle triggers.",
        inputSchema: {
          type: "object",
          properties: {
            direction: { type: "string", enum: ["bullish", "bearish"], description: "Buy-the-dip reversals ('bullish', default) or sell-the-rip ('bearish')." },
            timeframe: { type: "string", description: "1,3,5,15,30,45,60,120,180,240,1D,1W,1M. Default: 1D." },
            symbols: { type: "array", items: { type: "string" }, description: "Watchlist mode (max 100). Omit to scan a market." },
            market: { type: "string", description: "Market-mode market. Default: 'america'." },
            universe: { type: "number", description: "Market-mode sample size (100-3000). Default: 800." },
            min_strength: { type: "number", description: "Only return setups at/above this strength (0-100). Default: 0." },
            min_price: { type: "number", description: "Liquidity floor (market mode): minimum share price. Default: 5. Set 0 to disable." },
            min_avg_volume: { type: "number", description: "Liquidity floor (market mode): minimum 10-day average volume. Default: 500000. Set 0 to disable." },
            limit: { type: "number", description: "Max rows (1-100). Default: 25." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      {
        name: "pcs_confirm",
        description:
          "On-demand entry confirmation for the ASD 0DTE put-credit-spread strategy (Step 2 technicals only). Checks (a) SPX up on the day — equivalent to price above the daily 2-period SMA — and (b) the fast EMA above the slow EMA on the intraday timeframe (default EMA20 > EMA40 on the 1-minute). Returns a GO/SKIP verdict with both readings. Does NOT evaluate ASD (Step 1, a manual gate) or the >=$1.80 ATM 5-wide credit (Step 3, which needs the live SPX 0DTE option chain).",
        inputSchema: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "Index/symbol. Default: 'SP:SPX'." },
            fast_ema: { type: "number", description: "Fast EMA length. Default: 20." },
            slow_ema: { type: "number", description: "Slow EMA length. Default: 40." },
            ema_timeframe: { type: "string", description: "Timeframe for the EMA momentum check. Default: '1' (1-minute)." },
          },
          required: [],
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },

    ],
  };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args } = request.params;

    switch (name) {
      case "screen_stocks": {
        const result = await screenTool.screenStocks(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "list_fields": {
        const result = fieldsTool.listFields(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_preset": {
        const preset = presetsTool.getPreset((args as any).preset_name);
        if (!preset) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ error: "Preset not found" }, null, 2),
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(preset, null, 2),
            },
          ],
        };
      }

      case "list_presets": {
        const presets = presetsTool.listPresets();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(presets, null, 2),
            },
          ],
        };
      }

      case "screen_forex": {
        const result = await screenTool.screenForex(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "screen_crypto": {
        const result = await screenTool.screenCrypto(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "screen_etf": {
        const result = await screenTool.screenETF(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "lookup_symbols": {
        const result = await screenTool.lookupSymbols(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "search_symbols": {
        const result = await searchTool.searchSymbols(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_market_metainfo": {
        const result = await metainfoTool.getMetainfo(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_ta_summary": {
        const result = await taTool.getTASummary(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "rank_by_ta": {
        const result = await taTool.rankByTA(args as any);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_indicators": {
        const result = await analyticsTool.getIndicators(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "ta_confluence": {
        const result = await taTool.getConfluence(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "scan_watchlist": {
        const result = await analyticsTool.scanWatchlist(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "market_breadth": {
        const result = await analyticsTool.marketBreadth(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "relative_strength": {
        const result = await analyticsTool.relativeStrength(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "check_condition": {
        const result = await analyticsTool.checkCondition(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "earnings_calendar": {
        const result = await analyticsTool.earningsCalendar(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "economic_calendar": {
        const result = await calendarTool.economicCalendar(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "get_news": {
        const result = await calendarTool.getNews(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "premarket_movers": {
        const result = await discoveryTool.premarketMovers(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "volume_surge": {
        const result = await discoveryTool.volumeSurge(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "near_extremes": {
        const result = await discoveryTool.nearExtremes(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "dividend_calendar": {
        const result = await discoveryTool.dividendCalendar(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "scan_conditions": {
        const result = await discoveryTool.scanConditions(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "sector_deep_dive": {
        const result = await discoveryTool.sectorDeepDive(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "market_pulse": {
        const result = await discoveryTool.marketPulse(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "candle_patterns": {
        const result = await candleTool.candlePatterns(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "scan_reversals": {
        const result = await candleTool.scanReversals(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      case "pcs_confirm": {
        const result = await pcsTool.confirm(args as any);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      default:
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: `Unknown tool: ${name}` }),
            },
          ],
          isError: true,
        };
    }
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              error: error instanceof Error ? error.message : String(error),
            },
            null,
            2
          ),
        },
      ],
      isError: true,
    };
  }
});

// List resources
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: Object.keys(PRESETS).map((key) => ({
      uri: `preset://${key}`,
      name: PRESETS[key].name,
      description: PRESETS[key].description,
      mimeType: "application/json",
    })),
  };
});

// Read resource
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;

  if (!uri.startsWith("preset://")) {
    throw new Error("Invalid resource URI");
  }

  const presetName = uri.replace("preset://", "");
  const preset = PRESETS[presetName];

  if (!preset) {
    throw new Error(`Preset not found: ${presetName}`);
  }

  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(preset, null, 2),
      },
    ],
  };
});

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error("TradingView MCP Server running on stdio");
  console.error(`Cache TTL: ${CACHE_TTL}s | Rate Limit: ${RATE_LIMIT_RPM} req/min`);
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
