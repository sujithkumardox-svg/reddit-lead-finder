import net from "node:net";

import { describe, expect, it } from "vitest";

import { startGuardedProxy } from "@/lib/ai/guarded-browser-proxy";

describe("guarded browser proxy", () => {
  it("refuses a loopback CONNECT and does not dial it", async () => {
    const opened: string[] = [];
    const proxy = await startGuardedProxy({
      openUpstream: (address) => {
        opened.push(address);
        throw new Error("should not dial");
      },
    });

    try {
      const response = await sendConnect(proxy.url, "127.0.0.1:443");
      expect(response.startsWith("HTTP/1.1 403")).toBe(true);
      expect(opened).toEqual([]);
    } finally {
      await proxy.close();
    }
  });

  it("dials the pinned public address for a hostname", async () => {
    const opened: string[] = [];
    const proxy = await startGuardedProxy({
      resolve: async () => [{ address: "8.8.8.8", family: 4 }],
      openUpstream: (address, port) => {
        opened.push(`${address}:${port}`);
        throw new Error("stop");
      },
    });

    try {
      await sendConnect(proxy.url, "customer.example:443");
      expect(opened).toEqual(["8.8.8.8:443"]);
    } finally {
      await proxy.close();
    }
  });

  it("refuses a redirect-style CONNECT to a metadata address", async () => {
    const opened: string[] = [];
    const proxy = await startGuardedProxy({
      openUpstream: (address) => {
        opened.push(address);
        throw new Error("should not dial");
      },
    });

    try {
      const response = await sendConnect(proxy.url, "169.254.169.254:80");
      expect(response.startsWith("HTTP/1.1 403")).toBe(true);
      expect(opened).toEqual([]);
    } finally {
      await proxy.close();
    }
  });
});

function sendConnect(proxyUrl: string, target: string): Promise<string> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      socket.end();
    });
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
  });
}
