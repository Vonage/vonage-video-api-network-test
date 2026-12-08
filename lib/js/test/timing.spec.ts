import { getRemainingTime, getTestTiming } from '../src/types/timing';

describe('test timing', () => {
  it('reports remaining time from one absolute deadline', () => {
    spyOn(Date, 'now').and.returnValue(1300);

    expect(getRemainingTime(1000, 500)).toBe(200);
    expect(getRemainingTime(1000, 200)).toBe(0);
  });

  it('reports target overruns without reporting an overrun within the target', () => {
    spyOn(Date, 'now').and.returnValue(1200);

    expect(getTestTiming(1000, 500)).toEqual({
      durationMs: 200,
      timeoutMs: 500,
    });
    expect(getTestTiming(1000, 100)).toEqual({
      durationMs: 200,
      timeoutMs: 100,
      timeoutExceededMs: 100,
    });
  });
});
