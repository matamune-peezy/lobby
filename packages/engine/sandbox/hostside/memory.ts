// The gate measures the process from outside, even while a program is stuck in a loop.
// Only the trusted worker needs FFI. No native calls or flags are given to the program.
import { readFileSync } from 'node:fs';

type Measure = (pid: number) => number | null;

export async function memoryReader(proc: string): Promise<Measure> {
  // Tests can name a missing process table to exercise a host without a memory monitor.
  if (process.platform === 'linux' || proc !== '/proc') {
    return (pid) => {
      try {
        const line = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`${proc}/${pid}/status`, 'utf8'));
        return line ? Number(line[1]) * 1024 : null;
      } catch {
        return null;
      }
    };
  }
  if (process.arch !== 'arm64' && process.arch !== 'x64') return () => null;
  if (process.platform === 'darwin') {
    const { dlopen } = await import('node:ffi');
    const { functions } = dlopen('/usr/lib/libproc.dylib', {
      proc_pidinfo: { arguments: ['i32', 'i32', 'u64', 'buffer', 'i32'], return: 'i32' },
    });
    // sys/proc_info.h, PROC_PIDTASKINFO. The second uint64_t is pti_resident_size.
    const info = Buffer.alloc(96);
    return (pid) => functions.proc_pidinfo(pid, 4, 0n, info, info.length) === info.length
      ? Number(info.readBigUInt64LE(8)) : null;
  }
  if (process.platform === 'win32') {
    const { dlopen } = await import('node:ffi');
    const { functions } = dlopen('kernel32.dll', {
      OpenProcess: { arguments: ['u32', 'i32', 'u32'], return: 'pointer' },
      K32GetProcessMemoryInfo: { arguments: ['pointer', 'buffer', 'u32'], return: 'i32' },
      CloseHandle: { arguments: ['pointer'], return: 'i32' },
    });
    // psapi.h, PROCESS_MEMORY_COUNTERS on 64-bit Windows. WorkingSetSize follows
    // two DWORDs and one SIZE_T. Open a non-inheritable handle for each sample.
    const info = Buffer.alloc(72);
    info.writeUInt32LE(info.length);
    return (pid) => {
      const handle = functions.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
      if (!handle) return null;
      try {
        return functions.K32GetProcessMemoryInfo(handle, info, info.length)
          ? Number(info.readBigUInt64LE(16)) : null;
      } finally {
        functions.CloseHandle(handle);
      }
    };
  }
  return () => null;
}
