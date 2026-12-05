import { setTimeout, clearTimeout } from "node:timers";
const { fetch, WebSocket, AbortSignal } = globalThis;

// Local V8 sampling, not Cloudflare billing telemetry. The raw profiles can be
// inspected in DevTools; waiting samples are excluded from the CPU estimate.
export async function workerProfiler() {
  const targets = await (await fetch("http://127.0.0.1:9229/json/list", { signal: AbortSignal.timeout(2000) })).json();
  const target = targets.find((target) => target.id.endsWith("-boys-and-girlz"));
  if (!target) throw new Error("The local Worker inspector is unavailable.");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Inspector connection timed out.")), 3000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Inspector connection failed.")); }, { once: true });
  });
  const pending = new Map();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const reply = JSON.parse(event.data);
    const task = pending.get(reply.id);
    if (!task) return;
    pending.delete(reply.id); clearTimeout(task.timer);
    if (reply.error) task.reject(new Error(reply.error.message));
    else task.resolve(reply.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const current = ++id;
    const timer = setTimeout(() => { pending.delete(current); reject(new Error(`Inspector ${method} timed out.`)); }, 5000);
    pending.set(current, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: current, method, params }));
  });
  try {
    await call("Runtime.enable");
    await call("Profiler.enable");
    await call("Profiler.setSamplingInterval", { interval: 1000 });
  } catch (error) { socket.close(); throw error; }
  return {
    start: () => call("Profiler.start"),
    async stop() {
      const { profile } = await call("Profiler.stop");
      const names = new Map(profile.nodes.map((node) => [node.id, node.callFrame.functionName]));
      let activeMicroseconds = 0;
      for (let i = 0; i < (profile.samples || []).length; i++)
        if (!["(idle)", "(root)", "(program)"].includes(names.get(profile.samples[i]))) activeMicroseconds += profile.timeDeltas[i];
      return { profile, activeMs: activeMicroseconds / 1000 };
    },
    close: () => socket.close(),
  };
}
