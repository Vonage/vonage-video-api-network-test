import OTKLogger from '@opentok/opentok-solutions-logging';
import type { NetworkTestOptions } from './index';
import { SessionCredentials } from './types/session';
import { TestTiming, getRemainingTime, getTestTiming } from './types/timing';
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
import { PermissionDeniedError, WorkflowTestTimeoutError } from './errors';

const DEFAULT_WORKFLOW_TIMEOUT_MS = 30000;
const WORKFLOW_SAFETY_MARGIN_MS = 5000;

type AcquiredMedia = {
  audio?: MediaStreamTrack;
  video?: MediaStreamTrack;
};

async function acquireMedia(options?: NetworkTestOptions): Promise<AcquiredMedia> {
  const audio = options?.audioSource ? { deviceId: { exact: options.audioSource } } : true;
  const video = options?.audioOnly ? false :
    options?.videoSource ? { deviceId: { exact: options.videoSource } } : true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    const media: AcquiredMedia = {
      audio: stream.getAudioTracks()[0],
      video: stream.getVideoTracks()[0],
    };
    if (!media.audio || (!options?.audioOnly && !media.video)) {
      releaseMedia(media);
      throw new PermissionDeniedError();
    }
    return media;
  } catch (error) {
    if (error instanceof PermissionDeniedError) {
      throw error;
    }
    throw new PermissionDeniedError();
  }
}

function cloneMedia(media: AcquiredMedia): AcquiredMedia {
  return {
    audio: media.audio?.clone(),
    video: media.video?.clone(),
  };
}

function releaseMedia(media: AcquiredMedia) {
  media.audio?.stop();
  media.video?.stop();
}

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
  const effectiveTimeoutMs = timeoutMs > 0 ? timeoutMs : DEFAULT_WORKFLOW_TIMEOUT_MS;
  const deadline = startTime + effectiveTimeoutMs;
  let safetyTimeoutId: ReturnType<typeof setTimeout>;
  let settled = false;
  let cancelled = false;
  let acquiredMedia: AcquiredMedia | undefined;

  const stop = () => {
    stopConnectivityTest();
    stopQualityTest();
  };

  const remainingTime = () => getRemainingTime(startTime, effectiveTimeoutMs);

  const workflow = acquireMedia(options)
    .then((media) => {
      if (cancelled) {
        releaseMedia(media);
        return Promise.reject(new WorkflowTestTimeoutError());
      }
      acquiredMedia = media;
      const connectivityMedia = cloneMedia(media);
      const connectivityOptions = {
        ...options,
        timeout: remainingTime(),
        audioSource: connectivityMedia.audio ?? null,
        videoSource: connectivityMedia.video ?? null,
      } as unknown as NetworkTestOptions;
      return testConnectivity(OTInstance, credentials, otLogging, connectivityOptions)
        .finally(() => releaseMedia(connectivityMedia))
        .then((connectivity) => {
          const remaining = remainingTime();
          if (cancelled || remaining <= 0) {
            return Promise.reject(new WorkflowTestTimeoutError());
          }
          const qualityMedia = cloneMedia(media);
          const qualityOptions = {
            ...options,
            timeout: undefined,
            audioSource: qualityMedia.audio ?? null,
            videoSource: qualityMedia.video ?? null,
          } as unknown as NetworkTestOptions;
          return testQuality(
            OTInstance,
            credentials,
            otLogging,
            qualityOptions,
            onUpdate,
            remaining,
            deadline,
          )
            .finally(() => releaseMedia(qualityMedia))
            .then((quality) => ({
              ...getTestTiming(startTime, timeoutMs),
              connectivity,
              quality,
            }));
        });
    })
    .finally(() => {
      if (acquiredMedia) {
        releaseMedia(acquiredMedia);
      }
    });

  const safetyTimeout = new Promise<NetworkTestWorkflowResults>((_, reject) => {
    safetyTimeoutId = setTimeout(() => {
      if (settled) {
        return;
      }
      cancelled = true;
      stop();
      reject(new WorkflowTestTimeoutError());
    }, Math.max(0, deadline - Date.now()) + WORKFLOW_SAFETY_MARGIN_MS);
  });

  return Promise.race([workflow, safetyTimeout]).finally(() => {
    settled = true;
    clearTimeout(safetyTimeoutId);
  });
}
