import { once } from "node:events";

async function stop(name, child) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(`${name} 提前退出（${child.exitCode ?? child.signalCode}）`);
  }
  const exited = once(child, "exit");
  const sent = child.kill("SIGTERM");
  const [code, signal] = await exited;
  // Vite preview 主动关闭后会以 128 + SIGTERM 的状态码退出。
  const viteStopped = name === "Web" && code === 143;
  if (!sent || (code !== 0 && signal !== "SIGTERM" && !viteStopped)) {
    throw new Error(`${name} 关闭异常（${code ?? signal}）`);
  }
}

export async function stopServices(services) {
  const results = await Promise.allSettled(Object.entries(services).map(([name, child]) => stop(name, child)));
  const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join("，"));
}
