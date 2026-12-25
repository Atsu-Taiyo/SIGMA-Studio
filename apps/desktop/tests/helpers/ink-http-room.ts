import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { InkRoom, type RoomSocketEnd } from "./ink-room";

/** 共有サーバーの役を HTTP と WebSocket でつなぐ。端末は Authorization の Bearer に入れた `actors` の 1 つで名乗る。 */
export class HttpInkRoom extends InkRoom<WebSocket & RoomSocketEnd> {
  /** What a request is on its way for before the service takes it. */
  way?: (index: number, action: string) => Promise<unknown> | undefined;
  /** What a new connection of a device waits for before the service's first word on it. What others write reaches it meanwhile. */
  greeting?: (index: number) => Promise<unknown> | undefined;
  endpoint = "";
  private readonly ws = new WebSocketServer({ noServer: true });
  private readonly from = (header: string | undefined) => this.actors.findIndex(id => header === "Bearer " + id);
  private readonly http = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const index = this.from(request.headers.authorization), route = request.url ?? "";
    await this.way?.(index, route.slice(("/documents/" + this.id + "/").length));
    const answer = this.answer(index, route, parts.length ? JSON.parse(Buffer.concat(parts).toString()) : undefined);
    if (answer) response.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });

  async listen() {
    this.http.on("upgrade", (request, socket, head) => {
      const index = this.from(request.headers.authorization);
      if (index < 0 || this.offline.has(index)) return socket.destroy();
      this.ws.handleUpgrade(request, socket, head, async client => {
        const end = Object.assign(client, { end: (code: number) => { if (code === 1006) client.terminate(); else client.close(code); } });
        client.on("message", data => this.hear(end, String(data)));
        client.on("close", () => this.leave(end));
        const ready = { type: "ready", clientId: this.join(end, index), role: this.viewers.has(index) ? "viewer" : "editor", epoch: this.remote.epoch, protocol: 1 };
        await this.greeting?.(index);
        if (client.readyState === 1) client.send(JSON.stringify(ready));
      });
    });
    await new Promise<void>(resolve => this.http.listen(0, "127.0.0.1", resolve));
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("FIXTURE_PORT_REQUIRED");
    this.endpoint = "http://127.0.0.1:" + address.port;
  }

  async close() {
    for (const socket of this.sockets.keys()) socket.end(1006);
    this.ws.close();
    this.http.closeAllConnections();
    await new Promise<void>(resolve => this.http.close(() => resolve()));
    this.remote.body.destroy();
    for (const unit of this.remote.units.values()) unit.doc.destroy();
  }
}
