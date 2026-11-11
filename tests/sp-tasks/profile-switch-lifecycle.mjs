// The real profile route and bridge client; host stop acknowledges before child exit.
import assert from "node:assert/strict";
import test from "node:test";
import { backend, deferred, drain } from "./expanded-settings-helper.mjs";

const switchProfile = (b, isolated) => b.fetch("/bridge/profile", {
  method: "POST", body: JSON.stringify({ isolated }),
});

for (const initial of [false, true]) {
  test(`the first switch from ${initial ? "local-machine" : "native"} succeeds after asynchronous host exit`, { timeout: 5000 }, async () => {
    const stopping = deferred();
    const b = await backend({ enabled: true, config: { bridgeIsolated: initial },
      deferRuntimeStop: (control) => stopping.resolve(control),
    });
    let completed = false;
    const pending = switchProfile(b, !initial).then((result) => { completed = true; return result; });
    const control = await stopping.promise;
    await drain();
    assert.equal(completed, false, "A normal stopping state should wait within the first request");
    assert.equal(b.current().state, "stopping");
    assert.equal(b.config.bridgeIsolated, initial, "Do not save a replacement before exit confirmation");
    assert.deepEqual(b.profiles, []);
    control.finish();
    const reply = await pending;
    assert.equal(reply.status, 200);
    const body = await reply.json();
    assert.equal(body.ok, true);
    const expected = initial ? "native" : "local-machine";
    const observed = await (await b.fetch("/bridge/connection")).json();
    assert.equal(observed.bridge.observedProfile, expected);
    assert.equal(body.running, true);
    assert.equal(b.config.bridgeIsolated, !initial);
    assert.equal(b.current().profile, expected);
    assert.deepEqual(b.profiles, [expected]);
    assert.deepEqual(b.runtimeEvents.map(({ type }) => type), ["stop", "exit", "start"]);
    assert.equal(b.posts.filter(({ path }) => path === "/bridge/profile").length, 1, "No second click or automatic resubmission");
    assert.deepEqual(b.commands, []);
  });
}

test("queued opposite profile switches each wait for their own old runtime to exit", { timeout: 5000 }, async () => {
  const firstStop = deferred(), secondStop = deferred();
  let count = 0;
  const b = await backend({ enabled: true, deferRuntimeStop: (control) => {
    (++count === 1 ? firstStop : secondStop).resolve(control);
  } });
  const first = switchProfile(b, true);
  const oldNative = await firstStop.promise;
  const second = switchProfile(b, false);
  await drain();
  assert.equal(count, 1, "The queued request cannot stop anything during the first transition");
  assert.deepEqual(b.profiles, []);
  oldNative.finish();
  const firstResult = await first;
  assert.equal((await firstResult.json()).ok, true);
  const oldLocal = await secondStop.promise;
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(b.current().state, "stopping");
  oldLocal.finish();
  const secondResult = await second;
  assert.equal((await secondResult.json()).ok, true);
  assert.deepEqual(b.profiles, ["local-machine", "native"]);
  assert.deepEqual(b.runtimeEvents.map(({ type }) => type), ["stop", "exit", "start", "stop", "exit", "start"]);
  assert.equal(b.config.bridgeIsolated, false);
  assert.equal(b.current().profile, "native");
});
