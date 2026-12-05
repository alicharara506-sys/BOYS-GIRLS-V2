import { execFile } from "node:child_process";
import { promisify } from "node:util";
import process from "node:process";
const execute = promisify(execFile);

// Measure only the workerd child belonging to this test's Vite server. This is
// process CPU (including runtime overhead), not wall latency or billing telemetry.
export async function workerProcessCpu(parentPid) {
  if (process.platform !== "win32") return null;
  if (!Number.isSafeInteger(parentPid) || parentPid < 1) throw new Error("Invalid fixture process ID.");
  const options = { windowsHide: true, encoding: "utf8", timeout: 10000 };
  const { stdout } = await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${parentPid} AND Name = 'workerd.exe'" | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`], options);
  const ids = JSON.parse(stdout);
  const pid = Array.isArray(ids) ? ids[0] : ids;
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("The fixture workerd child was not found.");
  return {
    async read() {
      const result = await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        `[System.Diagnostics.Process]::GetProcessById(${pid}).TotalProcessorTime.TotalMilliseconds | ConvertTo-Json -Compress`], options);
      return JSON.parse(result.stdout);
    },
  };
}
