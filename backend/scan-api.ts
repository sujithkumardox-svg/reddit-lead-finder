import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { handleScanApiRequest, scanApiInternalError } from "@/backend/scan-api-handler";

function readPort(): number {
  const raw = process.env.PORT ?? process.env.SCAN_API_PORT ?? "3001";
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 ? port : 3001;
}

async function readRequest(request: IncomingMessage): Promise<{
  method: string;
  url: string;
  origin: string | null;
  authorization: string | null;
}> {
  return {
    method: request.method ?? "GET",
    url: request.url ?? "/",
    origin: typeof request.headers.origin === "string" ? request.headers.origin : null,
    authorization:
      typeof request.headers.authorization === "string" ? request.headers.authorization : null,
  };
}

function writeResponse(response: ServerResponse, result: Awaited<ReturnType<typeof handleScanApiRequest>>) {
  response.writeHead(result.status, result.headers);
  if (result.body == null) {
    response.end();
    return;
  }
  response.end(JSON.stringify(result.body));
}

const server = createServer((request, response) => {
  void readRequest(request)
    .then(async (input) => {
      try {
        const result = await handleScanApiRequest(input);
        writeResponse(response, result);
      } catch {
        writeResponse(response, scanApiInternalError(input.origin));
      }
    })
    .catch(() => {
      writeResponse(response, scanApiInternalError(null));
    });
});

const port = readPort();
server.listen(port, () => {
  console.info("LeadFinder scan API started.", { port });
});
