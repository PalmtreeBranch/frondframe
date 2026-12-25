import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { FrondFrameError } from "./errors.ts";
import { createServer, type ServerOptions } from "./mcp.ts";
import { Studio } from "./studio.ts";
import { VERSION } from "./version.ts";

export type HttpMcpOptions = ServerOptions & {
  /** Interface to bind. Defaults to "127.0.0.1". */
  host?: string;
  /** Port to listen on (0 picks a free ephemeral port). Defaults to 3847. */
  port?: number;
  /** Bearer token required for /mcp requests. Mandatory when binding a non-loopback host. */
  token?: string;
};

export type RunningHttpMcp = {
  server: Server;
  host: string;
  port: number;
  url: string;
  healthUrl: string;
  close: () => Promise<void>;
};

export const isLoopbackHost = (host: string): boolean => {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
};

const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

const tokenMatches = (expected: string, actual: string): boolean => timingSafeEqual(digest(expected), digest(actual));

const isAllowedOrigin = (originHeader: string | undefined): boolean => {
  if (!originHeader) return true;
  if (!URL.canParse(originHeader)) return false;
  const { hostname, protocol } = new URL(originHeader);
  return (protocol === "http:" || protocol === "https:") && isLoopbackHost(hostname);
};

const isAllowedHostHeader = (hostHeader: string | undefined): boolean => {
  if (!hostHeader) return true;
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end !== -1 && isLoopbackHost(value.slice(1, end));
  }
  return isLoopbackHost(value.split(":")[0] ?? "");
};

const sendJson = (res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void => {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
};

const readBearer = (req: IncomingMessage): string | null => {
  const header = req.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
};

const CORS_HEADERS = {
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id",
  "access-control-expose-headers": "WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id",
  "access-control-max-age": "86400",
};

const applyCors = (req: IncomingMessage, res: ServerResponse, token: string): boolean => {
  const origin = req.headers.origin;
  if (token) {
    res.setHeader("access-control-allow-origin", "*");
  } else {
    if (!isAllowedHostHeader(req.headers.host) || !isAllowedOrigin(origin)) return false;
    if (origin) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
    }
  }
  for (const [name, value] of Object.entries(CORS_HEADERS)) res.setHeader(name, value);
  return true;
};

/**
 * Starts a stateless Streamable HTTP MCP server exposing `/mcp` and `/health`.
 * Requires a Bearer token whenever binding a non-loopback interface.
 */
export const startMcpHttpServer = async (options: HttpMcpOptions = {}): Promise<RunningHttpMcp> => {
  const { host = "127.0.0.1", port = 3847, env = process.env, log = () => {} } = options;
  const token = (options.token ?? env.FRONDFRAME_MCP_TOKEN ?? "").trim();
  const loopback = isLoopbackHost(host);

  if (!loopback && !token) {
    throw new FrondFrameError(
      "token_required",
      `Refusing to bind ${host} without an authentication token.`,
      "Pass --token <secret> or set FRONDFRAME_MCP_TOKEN, or bind --host 127.0.0.1 for local-only use."
    );
  }

  const ownedStudio = options.studio ? null : new Studio({ env, log, idleMs: 5 * 60_000 });
  const studio = options.studio ?? ownedStudio!;

  const httpServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);

    if (url.pathname === "/health" && (req.method === "GET" || req.method === "HEAD")) {
      if (req.method === "HEAD") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end();
        return;
      }
      sendJson(res, 200, { ok: true, name: "frondframe", version: VERSION, transport: "streamable-http", auth: Boolean(token) });
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: "not_found", message: "Use /mcp for MCP requests or /health for status." });
      return;
    }

    if (!applyCors(req, res, token)) {
      sendJson(res, 403, { error: "forbidden_origin", message: "Cross-origin or non-loopback requests are blocked without a token." });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (token) {
      const provided = readBearer(req);
      if (!provided || !tokenMatches(token, provided)) {
        sendJson(res, 401, { error: "unauthorized", message: "Valid Bearer token required." }, { "www-authenticate": 'Bearer realm="frondframe"' });
        return;
      }
    }

    if (!["POST", "GET", "DELETE"].includes(req.method ?? "")) {
      sendJson(res, 405, { error: "method_not_allowed", message: "Use POST, GET, DELETE, or OPTIONS on /mcp." }, { allow: "POST, GET, DELETE, OPTIONS" });
      return;
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcpServer = createServer({ ...options, studio });
    res.once("close", () => {
      void transport.close().catch(() => {});
      void mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      log(error instanceof Error ? (error.stack ?? error.message) : String(error));
      sendJson(res, 500, { error: "internal_error", message: "Failed to handle MCP request." });
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const baseUrl = `http://${formattedHost}:${actualPort}`;

  return {
    server: httpServer,
    host,
    port: actualPort,
    url: `${baseUrl}/mcp`,
    healthUrl: `${baseUrl}/health`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
      await ownedStudio?.close();
    },
  };
};
