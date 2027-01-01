import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { KUBE_SCREEN_PATH } from "@faws/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocket } from "ws";

import { attachVmScreens, closeVmScreens } from "./screen.routes.ts";

let server: Server;
let address: string;

beforeEach(async () => {
  server = createServer();
  attachVmScreens(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${KUBE_SCREEN_PATH}`;
});
afterEach(async () => {
  closeVmScreens();
  await new Promise((resolve) => server.close(resolve));
});

/** The first message, or the status that refused the connection. */
function ask(query: string, origin?: string): Promise<unknown> {
  return new Promise((resolve) => {
    const socket = new WebSocket(address + query, origin ? { origin } : {});
    socket.on("message", (data) => resolve(JSON.parse(String(data))));
    socket.on("unexpected-response", (request, response) => {
      request.destroy();
      resolve(response.statusCode);
    });
    socket.on("error", () => undefined);
  });
}

it("refuses pages that are not this app", async () => {
  expect(await ask("?context=a&namespace=b&vm=c", "https://evil.example")).toBe(403);
  expect(await ask("?context=a&namespace=b&vm=c", "http://localhost.evil.example")).toBe(403);
  expect(await ask("?context=a&namespace=b&vm=c")).toBe(403);
});

it("says what is wrong as its first message", async () => {
  expect(await ask("?context=a&namespace=b&vm=--flag", "http://127.0.0.1:5741")).toMatchObject({
    ok: false,
    message: expect.any(String),
  });
});
