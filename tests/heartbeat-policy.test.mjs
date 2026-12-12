import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  HEARTBEAT_TIMEOUT_MS,
  heartbeatExpired,
} from "../src/renderer/heartbeat-policy.js";

test("secondary window initialization does not dispose the active renderer", () => {
  const attachedAt = 100_000;
  assert.equal(heartbeatExpired(attachedAt + 17_000, attachedAt), false);
  assert.equal(heartbeatExpired(attachedAt + 36_000, attachedAt), false);
  assert.equal(heartbeatExpired(attachedAt + HEARTBEAT_TIMEOUT_MS, attachedAt), false);
  assert.equal(heartbeatExpired(attachedAt + HEARTBEAT_TIMEOUT_MS + 1, attachedAt), true);
  assert.equal(heartbeatExpired(attachedAt + 55_000, attachedAt + 30_000), false);
});

test("a silent host pauses motion first and is only treated as lost after a long silence", async () => {
  const { heartbeatState, HOST_LOST_MS } = await import("../src/renderer/heartbeat-policy.js");
  const last = 1_000;
  assert.equal(heartbeatState(last + 30_000, last), "alive");
  assert.equal(heartbeatState(last + HEARTBEAT_TIMEOUT_MS + 1, last), "silent");
  assert.equal(heartbeatState(last + HOST_LOST_MS - 1, last), "silent");
  assert.equal(heartbeatState(last + HOST_LOST_MS + 1, last), "lost");
});

test("a system sleep is not counted as host silence", async () => {
  const { discountSuspension, heartbeatState, HOST_LOST_MS } = await import("../src/renderer/heartbeat-policy.js");
  const lastHeartbeat = 1_000, lastTick = 3_000;
  const now = lastTick + HOST_LOST_MS + 60_000; // woke after a long sleep
  assert.equal(heartbeatState(now, lastHeartbeat), "lost");
  const adjusted = discountSuspension(lastHeartbeat, lastTick, now);
  assert.equal(heartbeatState(now, adjusted), "alive");
  // A regular tick changes nothing, so a host that really stopped is still found.
  assert.equal(discountSuspension(lastHeartbeat, now - 5_000, now), lastHeartbeat);
});
