import "server-only";

import http from "node:http";
import net from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { resolvePublicAddresses, type ResolvedAddress } from "@/lib/ai/website-guard";

type OpenUpstream = (address: string, port: number, family: 4 | 6) => Socket;

export type GuardedProxy = {
  url: string;
  close: () => Promise<void>;
};

type ProxyDependencies = {
  resolve?: typeof resolvePublicAddresses;
  openUpstream?: OpenUpstream;
};

/**
 * Loopback CONNECT proxy. Chromium is pointed at this listener and has no
 * direct route. Every new connection re-resolves through the website guard
 * and dials the pinned public address.
 */
export function startGuardedProxy(dependencies: ProxyDependencies = {}): Promise<GuardedProxy> {
  const resolve = dependencies.resolve ?? resolvePublicAddresses;
  const openUpstream = dependencies.openUpstream ?? defaultOpenUpstream;
  const sockets = new Set<Socket>();
  const server = http.createServer((request, response) => {
    void handleHttp(request, response, resolve, openUpstream, sockets);
  });

  server.on("connect", (request, socket, head) => {
    void handleConnect(request, socket as Socket, head, resolve, openUpstream, sockets);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Guarded proxy failed to bind."));
        return;
      }
      resolveListen({
        url: `http://127.0.0.1:${address.port}`,
        close: () => closeProxy(server, sockets),
      });
    });
  });
}

async function handleConnect(
  request: IncomingMessage,
  socket: Socket,
  head: Buffer,
  resolve: typeof resolvePublicAddresses,
  openUpstream: OpenUpstream,
  sockets: Set<Socket>,
) {
  const [host, portText] = (request.url ?? "").split(":");
  const port = Number(portText);
  if (!host || (port !== 80 && port !== 443)) {
    refuse(socket);
    return;
  }

  let pinned: ResolvedAddress;
  try {
    const addresses = await resolve(host);
    pinned = addresses[0];
  } catch {
    refuse(socket);
    return;
  }

  let upstream: Socket;
  try {
    upstream = openUpstream(pinned.address, port, pinned.family);
  } catch {
    refuse(socket);
    return;
  }
  sockets.add(upstream);
  upstream.on("close", () => sockets.delete(upstream));
  upstream.on("error", () => {
    if (!socket.destroyed) socket.destroy();
  });
  upstream.on("connect", () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
}

async function handleHttp(
  request: IncomingMessage,
  response: ServerResponse,
  resolve: typeof resolvePublicAddresses,
  openUpstream: OpenUpstream,
  sockets: Set<Socket>,
) {
  let target: URL;
  try {
    target = new URL(request.url ?? "");
  } catch {
    response.writeHead(403).end();
    return;
  }
  if (target.protocol !== "http:" || (target.port !== "" && target.port !== "80")) {
    response.writeHead(403).end();
    return;
  }

  let pinned: ResolvedAddress;
  try {
    const addresses = await resolve(target.hostname);
    pinned = addresses[0];
  } catch {
    response.writeHead(403).end();
    return;
  }

  let upstream: Socket;
  try {
    upstream = openUpstream(pinned.address, 80, pinned.family);
  } catch {
    response.writeHead(403).end();
    return;
  }
  sockets.add(upstream);

  const path = `${target.pathname}${target.search}` || "/";
  const headers: http.OutgoingHttpHeaders = { ...request.headers, host: target.host };
  delete headers["proxy-connection"];
  const upstreamRequest = http.request(
    {
      host: pinned.address,
      port: 80,
      family: pinned.family,
      method: request.method,
      path,
      headers,
      createConnection: () => upstream,
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstreamRequest.on("error", () => {
    if (!response.headersSent) response.writeHead(502).end();
    else response.end();
  });
  request.pipe(upstreamRequest);
}

function refuse(socket: Socket) {
  if (!socket.destroyed) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
  }
}

function defaultOpenUpstream(address: string, port: number, family: 4 | 6): Socket {
  return net.connect({ host: address, port, family });
}

function closeProxy(server: http.Server, sockets: Set<Socket>): Promise<void> {
  for (const socket of sockets) socket.destroy();
  return new Promise((resolveClose) => {
    server.close(() => resolveClose());
  });
}
