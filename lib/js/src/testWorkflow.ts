import OTKLogger from '@opentok/opentok-solutions-logging';
import type { NetworkTestOptions } from './index';
import { SessionCredentials } from './types/session';
import { TestTiming, getTestTiming } from './types/timing';
import { UpdateCallback } from './types/callbacks';
import {
  testConnectivity,
  stopConnectivityTest,
  ConnectivityTestResults,
} from './testConnectivity';
import {
  testQuality,
  stopQualityTest,
  QualityTestResults,
} from './testQuality';
import { WorkflowTestTimeoutError } from './errors';

const DEFAULT_WORKFLOW_TIMEOUT_MS = 30000;
const WORKFLOW_SAFETY_MARGIN_MS = 30000;

export type NetworkTestWorkflowResults = TestTiming & {
  connectivity: ConnectivityTestResults;
  quality: QualityTestResults;
};

export function testConnectivityAndQuality(
  OTInstance: typeof OT,
  credentials: SessionCredentials,
  otLogging: OTKLogger,
  options?: NetworkTestOptions,
  onUpdate?: UpdateCallback,
): Promise<NetworkTestWorkflowResults> {
  const startTime = Date.now();
  const timeoutMs = options?.timeout ?? DEFAULT_WORKFLOW_TIMEOUT_MS;
  const workflowTimeoutMs = timeoutMs > 0 ? timeoutMs : DEFAULT_WORKFLOW_TIMEOUT_MS;
  const safetyTimeoutMs = Math.max(workflowTimeoutMs + WORKFLOW_SAFETY_MARGIN_MS, 60000);
  const testOptions = { ...options, timeout: undefined };
  let safetyTimeoutId: ReturnType<typeof setTimeout>;
  let settled = false;
  let cancelled = false;

  const stop = () => {
    stopConnectivityTest();
    stopQualityTest();
  };

  const workflow = testConnectivity(OTInstance, credentials, otLogging, testOptions)
    .then((connectivity) => {
      if (cancelled) {
        return Promise.reject(new WorkflowTestTimeoutError());
      }
      return testQuality(
        OTInstance,
        credentials,
        otLogging,
        testOptions,
        onUpdate,
        workflowTimeoutMs,
      ).then((quality) => ({
        ...getTestTiming(startTime, timeoutMs),
        connectivity,
        quality,
      }));
    });

  const safetyTimeout = new Promise<NetworkTestWorkflowResults>((_, reject) => {
    safetyTimeoutId = setTimeout(() => {
      if (settled) {
        return;
      }
      cancelled = true;
      stop();
      reject(new WorkflowTestTimeoutError());
    }, safetyTimeoutMs);
  });

  return Promise.race([workflow, safetyTimeout]).finally(() => {
    settled = true;
    clearTimeout(safetyTimeoutId);
  });
}
