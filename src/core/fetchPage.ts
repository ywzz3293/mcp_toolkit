import { retry, RetryableError } from "./retry.js";
import { readResponseText } from "./responseBody.js";

const JINA_READER_BASE = process.env.JINA_READER_BASE_URL ?? "https://r.jina.ai";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_CONTENT_LENGTH = 25_000;
const DEFAULT_MAX_RESPONSE_BYTES = 256_000;
const RETRY_OPTIONS = { attempts: 3, delays: [500, 1500] };

export interface FetchPageResult {
  url: string;
  title: string | null;
  content: string;
  contentLength: number;
  truncated: boolean;
}

export interface FetchPageOptions {
  timeoutMs?: number;
  maxContentLength?: number;
  maxResponseBytes?: number;
}

export function validateUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "Invalid URL. Include an HTTP or HTTPS protocol.",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      "Unsupported protocol. Use http or https.",
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Provide a public page URL without credentials, query parameters or fragments.");
  }
}

function parseJinaResponse(raw: string): { title: string | null; content: string } {
  const titleMatch = raw.match(/^Title:\s*(.*)$/m);
  const title = titleMatch ? titleMatch[1].trim() : null;

  const marker = "Markdown Content:";
  const markerIndex = raw.indexOf(marker);
  const content = markerIndex === -1 ? raw.trim() : raw.slice(markerIndex + marker.length).trim();

  return { title, content };
}

async function attemptFetch(readerUrl: string, timeoutMs: number, maxResponseBytes: number): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(readerUrl, {
      headers: {
        "User-Agent": "mcp-scout",
        Accept: "text/plain",
      },
      signal: controller.signal,
    });
    if (response.status === 429 || response.status === 403 || response.status >= 500) {
      throw new RetryableError(`Failed to fetch page (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch page (HTTP ${response.status})`);
    }
    return (await readResponseText(response, maxResponseBytes)).trim();
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new RetryableError(`Page request timed out after ${timeoutMs}ms.`);
    }
    if (err instanceof RetryableError || (err instanceof Error && err.message.includes("Response body exceeded"))) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith("Failed to fetch page")) throw err;
    throw new RetryableError("Network error while fetching the page");
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchPage(
  url: string,
  options: FetchPageOptions = {},
): Promise<FetchPageResult> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxContentLength = DEFAULT_MAX_CONTENT_LENGTH,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  } = options;

  validateUrl(url);

  const readerUrl = `${JINA_READER_BASE}/${url}`;

  const raw = await retry(() => attemptFetch(readerUrl, timeoutMs, maxResponseBytes), RETRY_OPTIONS);

  const upstreamError = raw.match(/^Warning: Target URL returned error (\d+):\s*(.*)$/m);
  if (upstreamError) {
    throw new Error(`Failed to fetch page (HTTP ${upstreamError[1]})`);
  }

  const { title, content } = parseJinaResponse(raw);

  const truncated = content.length > maxContentLength;
  const finalContent = truncated ? content.slice(0, maxContentLength) : content;

  return { url, title, content: finalContent, contentLength: finalContent.length, truncated };
}
