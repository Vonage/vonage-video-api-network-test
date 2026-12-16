export interface TestTiming {
  durationMs: number;
  timeoutMs: number;
  timeoutExceededMs?: number;
}

export function getRemainingTime(startTime: number, timeoutMs: number): number {
  return Math.max(0, timeoutMs - Math.max(0, Date.now() - startTime));
}

export function getTestTiming(startTime: number, timeoutMs: number): TestTiming {
  const durationMs = Math.max(0, Date.now() - startTime);
  const timeoutExceededMs = timeoutMs > 0 && durationMs > timeoutMs ? durationMs - timeoutMs : 0;
  return {
    durationMs,
    timeoutMs,
    ...(timeoutExceededMs > 0 && { timeoutExceededMs }),
  };
}
