/** Only Hana runtimes advertising our service id may be stopped here. */
export function createBridgeSupervisor(runtime, { serviceId = "sp-bridge", transitionWaitMs = 16000, stopTimeoutMs = 16000 } = {}) {
  const terminal = (item) => ["stopped", "failed", "exited"].includes(item?.state);
  const active = (item) => ["starting", "ready", "stopping"].includes(item?.state);
  const unconfirmed = () => Object.assign(new Error("桥接停止未确认。"), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  let blockedId = null;
  function bounded(work, deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(unconfirmed());
    let timer;
    return Promise.race([Promise.resolve().then(work), new Promise((_, reject) => {
      timer = setTimeout(() => reject(unconfirmed()), remaining);
    })]).finally(() => clearTimeout(timer));
  }
  async function checkStopped(id, deadline) {
    const [observed, listed] = await Promise.all([bounded(() => runtime.get(id), deadline), bounded(() => runtime.list(), deadline)]);
    if (observed != null && (observed.runtimeId !== id || !terminal(observed) && !active(observed)) || !Array.isArray(listed)) throw unconfirmed();
    const matches = listed.filter((item) => item?.runtimeId === id);
    if (matches.some((item) => !terminal(item) && !active(item))) throw unconfirmed();
    return (observed == null || terminal(observed)) && matches.every(terminal);
  }
  async function confirmStopped(deadline = Date.now() + stopTimeoutMs) {
    if (blockedId === null) return;
    const id = blockedId;
    try { if (!await checkStopped(id, deadline)) throw unconfirmed(); } catch { throw unconfirmed(); }
    if (blockedId === id) blockedId = null;
  }
  async function stopOwned(current) {
    if (!current?.runtimeId || current.service?.id !== serviceId) {
      throw Object.assign(new Error("不是本应用桥接运行时。"), { code: "SP_BRIDGE_RUNTIME_CONFLICT" });
    }
    const deadline = Date.now() + stopTimeoutMs;
    if (blockedId !== null && blockedId !== current.runtimeId) await confirmStopped(deadline);
    const id = current.runtimeId;
    blockedId = id;
    try {
      await bounded(() => runtime.stop(id), deadline);
      // The host acknowledges stop while the child is still "stopping"; only
      // its later exit event makes get/list terminal. Wait within one budget.
      while (!await checkStopped(id, deadline)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw unconfirmed();
        await new Promise((resolve) => setTimeout(resolve, Math.min(80, remaining)));
      }
      if (blockedId === id) blockedId = null;
    } catch { throw unconfirmed(); }
  }
  let mutation = Promise.resolve(), pendingTransitions = 0, inFlight = 0, revision = 0;
  const idleWaiters = new Set();
  function exclusive(work) {
    const task = mutation.then(work, work);
    mutation = task.catch(() => {});
    return task;
  }
  function waitForIdle() {
    if (!inFlight) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer;
      const wake = () => { clearTimeout(timer); idleWaiters.delete(wake); resolve(); };
      idleWaiters.add(wake);
      timer = setTimeout(() => {
        idleWaiters.delete(wake);
        reject(Object.assign(new Error("等待进行中的命令超时。"), { code: "SP_BRIDGE_TRANSITIONING" }));
      }, transitionWaitMs);
    });
  }
  function transition(work) {
    pendingTransitions++; revision++;
    return exclusive(async () => {
      try { await waitForIdle(); return await work(); }
      finally { pendingTransitions--; }
    });
  }
  async function operation(work) {
    if (blockedId !== null) throw unconfirmed();
    if (pendingTransitions) throw Object.assign(new Error("桥接正在切换。"), { code: "SP_BRIDGE_TRANSITIONING" });
    inFlight++;
    try { return await work(); }
    finally {
      inFlight--;
      if (!inFlight) { for (const wake of idleWaiters) wake(); idleWaiters.clear(); }
    }
  }
  return { stopOwned, confirmStopped, isBlocked: () => blockedId !== null, exclusive, transition, operation,
    isTransitioning: () => pendingTransitions > 0, generation: () => revision };
}
