import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { stopServices } from "./stop-services.mjs";

function service(code, signal = null) {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    queueMicrotask(() => {
      child.exitCode = code;
      child.signalCode = signal;
      child.emit("exit", code, signal);
    });
    return true;
  };
  return child;
}

describe("端到端服务清理", () => {
  it("主动停止允许正常退出和预期的终止信号", async () => {
    await stopServices({ API: service(0), Web: service(null, "SIGTERM") });
  });

  it("只有主动停止 Vite 才接受它将 SIGTERM 转换成的 143", async () => {
    await stopServices({ Web: service(143) });
    await expect(stopServices({ API: service(143) })).rejects.toThrow(/API.*143/);
    const web = service(143);
    web.exitCode = 143;
    await expect(stopServices({ Web: web })).rejects.toThrow(/Web.*提前退出/);
  });

  it("API 关闭失败时仍停止前端并报告失败", async () => {
    const web = service(0);
    await expect(stopServices({ API: service(1), Web: web })).rejects.toThrow(/API.*1/);
    expect(web.exitCode).toBe(0);
  });

  it("提前退出即使状态码为零也要失败", async () => {
    const api = service(0);
    api.exitCode = 0;
    await expect(stopServices({ API: api })).rejects.toThrow(/API.*提前退出/);
  });

  it("意外信号不能当作正常关闭", async () => {
    await expect(stopServices({ Web: service(null, "SIGKILL") })).rejects.toThrow(/Web.*SIGKILL/);
  });
});
