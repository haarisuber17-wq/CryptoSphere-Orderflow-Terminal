import { Router, type IRouter } from "express";
import { biasEngineService } from "../services/bias/service";
import type { BiasRow } from "../services/bias/types";

const router: IRouter = Router();

router.get("/bias", (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json(biasEngineService.getRows());
});

router.get("/bias/stream", (_request, response) => {
  response.status(200);
  response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders();
  let backpressured = !response.write(
    `event: snapshot\ndata: ${JSON.stringify(biasEngineService.getRows())}\n\n`,
  );
  const pendingRows = new Map<string, BiasRow>();
  const pendingRemovals = new Map<
    string,
    { contractType: "usdt-m" | "coin-m"; symbol: string }
  >();

  const flushPending = () => {
    if (response.destroyed) return;
    backpressured = false;
    if (pendingRows.size) {
      const batch = [...pendingRows.values()];
      pendingRows.clear();
      backpressured = !response.write(
        `event: update\ndata: ${JSON.stringify(batch)}\n\n`,
      );
      if (backpressured) return;
    }
    for (const [symbol, removal] of pendingRemovals) {
      pendingRemovals.delete(symbol);
      backpressured = !response.write(
        `event: remove\ndata: ${JSON.stringify(removal)}\n\n`,
      );
      if (backpressured) return;
    }
  };

  const unsubscribe = biasEngineService.subscribe((rows) => {
    if (backpressured) {
      for (const row of rows) {
        pendingRows.set(`${row.symbol}:${row.timeframe}`, row);
      }
      return;
    }
    backpressured = !response.write(
      `event: update\ndata: ${JSON.stringify(rows)}\n\n`,
    );
  });
  const unsubscribeRemovals = biasEngineService.subscribeRemovals(
    (contractType, symbol) => {
      const removal = { contractType, symbol };
      if (backpressured) {
        for (const key of pendingRows.keys()) {
          if (key.startsWith(`${symbol}:`)) pendingRows.delete(key);
        }
        pendingRemovals.set(symbol, removal);
        return;
      }
      backpressured = !response.write(
        `event: remove\ndata: ${JSON.stringify(removal)}\n\n`,
      );
    },
  );
  response.on("drain", flushPending);
  const heartbeat = setInterval(() => {
    if (!backpressured) backpressured = !response.write(": keepalive\n\n");
  }, 15_000);
  response.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    unsubscribeRemovals();
  });
});

export default router;
