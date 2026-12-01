import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { fetchPage, validateUrl } from "../../core/fetchPage.js";
import { getCacheEntry, setCached, makeCacheKey, withCacheMetadata } from "../../core/cache.js";
import { logCacheEvent } from "../../core/log.js";

export function registerFetchPageTool(server: McpServer): void {
  const cacheTtlMs = 24 * 60 * 60 * 1000;
  server.registerTool(
    "fetch_page",
    {
      title: "Fetch web page content",
      description:
        "Fetch a web page via Jina Reader and return its cleaned text content. " +
        "Use public URLs without credentials, query parameters or fragments. " +
        "The path is sent to the reader and must be safe to share.",
      inputSchema: {
        url: z.string().describe("Full URL including protocol, e.g. https://example.com/page"),
        force_refresh: z
          .boolean()
          .default(false)
          .describe("Bypass the cache and re-fetch, even if a cached result exists"),
      },
    },
    async ({ url, force_refresh }) => {
      const cacheKey = makeCacheKey("fetch_page", { url });

      if (!force_refresh) {
        const readStart = performance.now();
        const cached = getCacheEntry(cacheKey, cacheTtlMs);
        if (cached && !cached.expired) {
          logCacheEvent({
            tool: "fetch_page",
            cache: "hit",
            ms: Math.round(performance.now() - readStart),
            ok: true,
          });
          return { content: [{ type: "text", text: withCacheMetadata(cached.value, cached, true) }] };
        }
      }

      const callStart = performance.now();
      try {
        const result = await fetchPage(url);
        const payload = JSON.stringify(
          {
            url: result.url,
            title: result.title,
            content: result.content,
            content_length: result.contentLength,
            truncated: result.truncated,
          },
          null,
          2,
        );

        const fetchedAt = new Date().toISOString();
        setCached(cacheKey, payload);
        logCacheEvent({
          tool: "fetch_page",
          cache: force_refresh ? "refresh" : "miss",
          ms: Math.round(performance.now() - callStart),
          ok: true,
        });

        return { content: [{ type: "text", text: withCacheMetadata(payload, { fetchedAt }, false) }] };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logCacheEvent({
          tool: "fetch_page",
          cache: force_refresh ? "refresh" : "miss",
          ms: Math.round(performance.now() - callStart),
          ok: false,
          err: message,
        });
        throw err;
      }
    },
  );
}
