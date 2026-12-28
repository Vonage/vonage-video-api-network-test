/**
 * @module Test/Publishing
 * @preferred
 *
 * Defines the methods required for the Publishing Test Flow
 */

/**
 * Publishing Test Flow
 */

/* tslint:disable */
import OTKLogger from '@opentok/opentok-solutions-logging';
import addSessionInfo from '../logging';
import {
  NetworkTestOptions,
} from '../index';
import { AverageStats, AV, Bandwidth, HasAudioVideo } from './types/stats';
import { UpdateCallback } from '../types/callbacks';
import { pick } from '../util';
import * as e from './errors';
import { OTErrorType, errorHasName } from '../errors/types';
import subscriberMOS from './helpers/subscriberMOS';
import MOSState from './helpers/MOSState';
import config from './helpers/config';
import isSupportedBrowser from './helpers/isSupportedBrowser';
import getUpdateCallbackStats from './helpers/getUpdateCallbackStats';
import { PermissionDeniedError, UnsupportedResolutionError } from '../errors';
import { InitSessionOptions, SessionCredentials } from '../types/session';
import { PublisherStats } from '../types/publisher';
import { TestTiming, getTestTiming } from '../types/timing';

const FULL_HD_WIDTH = 1920;
const FULL_HD_HEIGHT = 1080;
const FULL_HD_RESOLUTION = '1920x1080';
const HD_RESOUTION = '1280x720';

interface QualityTestResultsBuilder {
  state: MOSState;
  subscriber: OT.Subscriber;
  credentials: SessionCredentials;
  mosScore?: number;
  bandwidth?: Bandwidth;
  startTime: number;
  timeoutMs: number;
}

// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface QualityTestResults extends HasAudioVideo<AverageStats>, TestTiming {
  networkCondition?: OT.NetworkCondition;
  networkDegradationSource?: OT.NetworkDegradationSource;
}

type MOSResultsCallback = (state: MOSState) => void;
type DeviceMap = { [deviceId: string]: OT.Device };
type AvailableDevices = { audio: DeviceMap; video: DeviceMap };
type PublisherSubscriber = { publisher: OT.Publisher; subscriber: OT.Subscriber };
type QualityTestContext = {
  OTInstance: typeof OT;
  session: OT.Session;
  credentials: SessionCredentials;
  otLogging: OTKLogger;
  options?: NetworkTestOptions;
  onUpdate?: UpdateCallback;
  audioOnlyFallback?: boolean;
  isTimedOut?: () => boolean;
  enforceDuration?: boolean;
  startTime: number;
  timeoutMs: number;
  deadline?: number;
};

let audioOnly = false; // By default, the initial test is audio-video
let testTimeout: number;
let stopTest: Function | undefined;
let stopTestTimeoutId: number;
let stopTestCalled = false;
let activeQualitySession: OT.Session | undefined;
let activeMOSState: MOSState | undefined;
/**
 * If not already connected, connect to the Vonage Video API Session
 */
async function connectToSession(session: OT.Session, token: string): Promise<OT.Session> {
  if (session.connection) {
    return session;
  }
  try {
    await session.connect.promise(token);
    return session;
  } catch (error) {
    const otError = error as OT.OTError;
    if (errorHasName(otError, OTErrorType.OT_AUTHENTICATION_ERROR)) {
      throw new e.ConnectToSessionTokenError();
    }
    if (errorHasName(otError, OTErrorType.OT_INVALID_SESSION_ID)) {
      throw new e.ConnectToSessionSessionIdError();
    }
    if (errorHasName(otError, OTErrorType.OT_CONNECT_FAILED)) {
      throw new e.ConnectToSessionNetworkError();
    }
    throw new e.ConnectToSessionError();
  }
}
/**
 * Checks for camera support for a given resolution.
 *
 * See the "API reference" section of the README.md file in the root of the
 * @vonage/video-client-network-test project for details.
 */
async function checkCameraSupport(width: number, height: number): Promise<void> {
  try {
    await navigator.mediaDevices.getUserMedia({
      video: {
        width: { exact: width },
        height: { exact: height },
      },
      audio: false,
    });
  } catch (error) {
    const mediaError = error as Error;
    switch (mediaError.name) {
    case 'OverconstrainedError':
      throw new UnsupportedResolutionError();
    case 'NotAllowedError':
      throw new PermissionDeniedError();
    default:
      throw error;
    }
  }
}
/**
 * Ensure that audio and video devices are available
 */
function validateDevices(OTInstance: typeof OT, options?: NetworkTestOptions): Promise<AvailableDevices> {
  return new Promise((resolve, reject) => {
    OTInstance.getDevices((error?: OT.OTError, devices: OT.Device[] = []) => {
      if (error) {
        reject(new e.FailedToObtainMediaDevices());
        return;
      }

      const availableDevices: AvailableDevices = devices.reduce(
        (acc: AvailableDevices, device: OT.Device) => {
          const type: AV = device.kind === 'audioInput' ? 'audio' : 'video';
          return { ...acc, [type]: { ...acc[type], [device.deviceId]: device } };
        },
        { audio: {}, video: {} },
      );

      if (!Object.keys(availableDevices.audio).length) {
        reject(new e.NoAudioCaptureDevicesError());
        return;
      }
      if (!options?.fullHd || (options.videoSource as any) instanceof MediaStreamTrack) {
        resolve(availableDevices);
        return;
      }

      checkCameraSupport(FULL_HD_WIDTH, FULL_HD_HEIGHT)
        .then(() => resolve(availableDevices))
        .catch(reject);
    });
  });
}

/**
 * Create a test publisher and subscribe to the publihser's stream
 */
function publishAndSubscribe(
  OTInstance: typeof OT,
  options?: NetworkTestOptions,
  isTimedOut: () => boolean = () => false,
) {
  return (session: OT.Session): Promise<PublisherSubscriber> =>
    new Promise((resolve, reject) => {
      if (isTimedOut()) {
        reject(new e.QualityTestTimeoutError());
        return;
      }
      const disconnectAndReject = (rejectError: Error) => {
        disconnectFromSession(session).then(() => {
          reject(rejectError);
        });
      };
      type StreamCreatedEvent = OT.Event<'streamCreated', OT.Publisher> & { stream: OT.Stream };
      const containerDiv = document.createElement('div');
      containerDiv.style.position = 'fixed';
      containerDiv.style.bottom = '-1px';
      containerDiv.style.width = '1px';
      containerDiv.style.height = '1px';
      containerDiv.style.opacity = '0';
      document.body.appendChild(containerDiv);

      validateDevices(OTInstance, options)
        .then((availableDevices: AvailableDevices) => {
          if (isTimedOut()) {
            return disconnectAndReject(new e.QualityTestTimeoutError());
          }
          if (!Object.keys(availableDevices.video).length) {
            audioOnly = true;
          }
          const publisherOptions: OT.PublisherProperties = {
            resolution: options?.fullHd ? FULL_HD_RESOLUTION : HD_RESOUTION,
            scalableVideo: options?.scalableVideo,
            width: '100%',
            height: '100%',
            insertMode: 'append',
            showControls: false,
            autoRetry: false,
          };
          if (options && options.audioSource) {
            publisherOptions.audioSource = options.audioSource;
          }
          if (options && options.videoSource) {
            publisherOptions.videoSource = options.videoSource;
          }
          if (audioOnly) {
            publisherOptions.videoSource = null;
          }
          const publisher = OTInstance.initPublisher(containerDiv, publisherOptions, async (error?: OT.OTError) => {
            if (error) {
              return disconnectAndReject(error.name === 'OT_USER_MEDIA_ACCESS_DENIED' ?
                new PermissionDeniedError() :
                new e.InitPublisherError(error.message));
            }

            try {
              if (isTimedOut()) {
                return disconnectAndReject(new e.QualityTestTimeoutError());
              }
              await session.publish.promise(publisher);
            } catch (publishError) {
              const otError = publishError as OT.OTError;
              if (errorHasName(otError, OTErrorType.NOT_CONNECTED)) {
                return disconnectAndReject(new e.PublishToSessionNotConnectedError());
              }
              if (errorHasName(otError, OTErrorType.UNABLE_TO_PUBLISH)) {
                return disconnectAndReject(new e.PublishToSessionPermissionOrTimeoutError());
              }
              return disconnectAndReject(new e.PublishToSessionError());
            }
          });

          publisher.on('accessDenied', () => {
            disconnectAndReject(new PermissionDeniedError());
          });

          publisher.on('mediaStopped', () => {
            disconnectAndReject(new e.MediaAccessRevokedError());
          });

          publisher.on('streamCreated', async (event: StreamCreatedEvent) => {
            if (isTimedOut()) {
              return disconnectAndReject(new e.QualityTestTimeoutError());
            }
            try {
              const subscriber = await session.subscribe.promise(
                event.stream,
                containerDiv,
                { testNetwork: true, insertMode: 'append', subscribeToAudio: true, subscribeToVideo: true },
              );
              if (isTimedOut()) {
                return disconnectAndReject(new e.QualityTestTimeoutError());
              }
              resolve({ publisher, subscriber });
            } catch (error) {
              const subscribeError = error as Error;
              disconnectAndReject(new e.SubscribeToSessionError(subscribeError.message));
            }
          });
        })
        .catch((error: Error) => disconnectAndReject(error));
    });
}
/**
 *  Connect to the Vonage Video API session, create a publisher, and subsribe to the publisher's stream
 */
function subscribeToTestStream(
  OTInstance: typeof OT,
  session: OT.Session,
  credentials: SessionCredentials,
  options?: NetworkTestOptions,
  isTimedOut: () => boolean = () => false): Promise<PublisherSubscriber> {
  return connectToSession(session, credentials.token)
    .then((connectedSession) => {
      if (isTimedOut()) {
        throw new e.QualityTestTimeoutError();
      }
      return publishAndSubscribe(OTInstance, options, isTimedOut)(connectedSession);
    });
}

function buildResults(builder: QualityTestResultsBuilder): QualityTestResults {
  const baseProps: (keyof AverageStats)[] = ['bitrate', 'packetLossRatio', 'supported', 'reason', 'mos'];
  builder.state.stats.audio.mos = builder.state.audioQualityScore();
  builder.state.stats.video.mos = builder.state.videoQualityScore();
  if (builder.state.stats.audio.mos >= config.qualityThresholds.audio[0].minMos) {
    builder.state.stats.audio.supported = true;
  } else {
    builder.state.stats.audio.supported = false;
    builder.state.stats.audio.reason = config.strings.bandwidthLow;
  }

  const lastPublisherStats = builder.state.getLastPublisherStats();
  if (lastPublisherStats && lastPublisherStats.mediaRouting) {
    builder.state.stats.video.mediaRouting = lastPublisherStats.mediaRouting;
  }

  const lastSubscriberStats = builder.state.subscriberStatsLog[builder.state.subscriberStatsLog.length - 1];
  const networkCondition = lastSubscriberStats?.mediaLink?.transport?.networkCondition;
  const networkDegradationSource = lastSubscriberStats?.mediaLink?.networkDegradationSource;

  return {
    ...getTestTiming(builder.startTime, builder.timeoutMs),
    audio: pick(baseProps, builder.state.stats.audio),
    video: pick(baseProps.concat([
      'frameRate', 'qualityLimitationReason', 'recommendedResolution', 'recommendedFrameRate', 'mediaRouting',
    ]),
    builder.state.stats.video),
    ...(networkCondition !== undefined && { networkCondition }),
    ...(networkDegradationSource !== undefined && { networkDegradationSource }),
  };
}

function isAudioQualityAcceptable(results: QualityTestResults): boolean {
  return !!results.audio.mos && (results.audio.mos >= config.qualityThresholds.audio[0].minMos);
}

/**
 * Disconnect from a session. Once disconnected, remove all session
 * event listeners and invoke the provided callback function.
 */
function disconnectFromSession(session: OT.Session): Promise<void> {
  return new Promise((resolve) => {
    session.on('sessionDisconnected', () => {
      session.off();
      resolve();
    });
    session.disconnect();
  });
}


/**
 * Clean subscriber objects before disconnecting from the session
 * @param session
 * @param subscriber
 */
function cleanSubscriber(session: OT.Session, subscriber: OT.Subscriber): Promise<void> {
  return new Promise((resolve) => {
    subscriber.on('destroyed', () => {
      resolve();
    });
    if (!subscriber) {
      resolve();
    }
    session.unsubscribe(subscriber);
  });
}

/**
 * Clean publisher objects before disconnecting from the session
 * @param publisher
 */
function cleanPublisher(session: OT.Session, publisher: OT.Publisher): Promise<void> {
  return new Promise((resolve) => {
    publisher.on('destroyed', () => {
      resolve();
    });
    if (!publisher) {
      resolve();
    }
    session.unpublish(publisher);
  });
}

function checkSubscriberQuality({
  OTInstance,
  session,
  credentials,
  otLogging,
  options,
  onUpdate,
  audioOnlyFallback,
  isTimedOut,
  enforceDuration,
  startTime,
  timeoutMs,
  deadline,
}: QualityTestContext): Promise<QualityTestResults> {

  let mosEstimatorTimeoutId: number | undefined;

  return new Promise((resolve, reject) => {
    const disconnectAndReject = (rejectError: Error) => {
      disconnectFromSession(session).then(() => {
        reject(rejectError);
      });
    };
    subscribeToTestStream(OTInstance, session, credentials, options, isTimedOut)
      .then(({ publisher, subscriber }: PublisherSubscriber) => {
        if (isTimedOut?.()) {
          return disconnectAndReject(new e.QualityTestTimeoutError());
        }
        addSessionInfo(otLogging, session, credentials);
        if (!subscriber) {
          return disconnectAndReject(new e.MissingSubscriberError());
        }

        try {
          const builder: QualityTestResultsBuilder = {
            state: new MOSState(audioOnlyFallback),
            ... { subscriber },
            ... { credentials },
            startTime,
            timeoutMs,
          };

          const getStatsListener = (
            error?: OT.OTError,
            subscriberStats?: OT.SubscriberStats,
            publisherStats?: PublisherStats,
          ) => {
            if (subscriberStats && publisherStats && onUpdate) {
              const updateStats = getUpdateCallbackStats(subscriberStats, publisherStats, audioOnly ?
                'audio-only' :
                'audio-video'
              );
              onUpdate(updateStats);
            }
          };

          publisher.on('streamDestroyed', (event: OT.Event<'streamDestroyed', OT.Publisher>) => {
            if ((event as any).reason === 'mediaStopped') {
              if (mosEstimatorTimeoutId !== undefined) {
                clearTimeout(mosEstimatorTimeoutId);
              }
              disconnectAndReject(new e.MediaAccessRevokedError());
            }
          });

          const processResults = () => {
            const audioVideoResults: QualityTestResults = buildResults(builder);
            const measurementComplete = enforceDuration && Date.now() - startTime >= timeoutMs;
            if (!audioOnly && !measurementComplete && !isAudioQualityAcceptable(audioVideoResults) && !stopTestCalled) {
              audioOnly = true;
              // Preserve video results from the initial audio-video run before
              // restarting in audio-only mode so that mediaRouting remains stable.
              const videoResults = audioVideoResults.video;

              checkSubscriberQuality({
                OTInstance,
                session,
                credentials,
                otLogging,
                options,
                onUpdate,
                audioOnlyFallback: true,
                isTimedOut,
                enforceDuration,
                startTime,
                timeoutMs,
                deadline,
              })
                .then((results: QualityTestResults) => {
                  results.video = videoResults;
                  resolve(results);
                })
                .catch(reject);
            } else {
              const cleanup = cleanSubscriber(session, subscriber)
                .then(() => cleanPublisher(session, publisher))
                .then(() => session.disconnect());
              Promise.race([
                cleanup,
                new Promise<void>(resolveCleanup => window.setTimeout(resolveCleanup, 1000)),
              ]).then(() => resolve(audioVideoResults));
            }
          };

          stopTest = () => {
            clearTimeout(mosEstimatorTimeoutId);
            processResults();
          };

          const resultsCallback: MOSResultsCallback = () => {
            if (enforceDuration && Date.now() - startTime < timeoutMs) {
              return;
            }
            clearTimeout(mosEstimatorTimeoutId);
            processResults();
          };

          activeMOSState = builder.state;
          subscriberMOS(builder.state, subscriber, publisher, getStatsListener, resultsCallback);

          if (deadline === undefined) {
            mosEstimatorTimeoutId = window.setTimeout(processResults, testTimeout);
          }

          window.clearTimeout(stopTestTimeoutId);
          stopTestTimeoutId = window.setTimeout(() => {
            if (stopTestCalled && stopTest) {
              stopTest();
            }
          }, 5000);

        } catch (exception) {
          disconnectAndReject(new e.SubscriberGetStatsError());
        }
      })
      .catch(reject);
  });
}

/**
 * Ensure that the test is being run in a supported browser.
 */
function validateBrowser(): Promise<void> {
  return new Promise((resolve, reject) => {
    const { supported, browser } = isSupportedBrowser();
    return supported ? resolve() : reject(new e.UnsupportedBrowserError(browser));
  });
}

/**
 * This method checks to see if the client can publish to a Vonage Video API session.
 */
export function testQuality(
  OTInstance: typeof OT,
  credentials: SessionCredentials,
  otLogging: OTKLogger,
  options?: NetworkTestOptions,
  onUpdate?: UpdateCallback,
  timeoutOverride?: number,
  deadlineOverride?: number,
): Promise<QualityTestResults> {

  stopTest = undefined;
  stopTestCalled = false;
  const startTime = Date.now();
  return new Promise((resolve, reject) => {
    audioOnly = !!(options && options.audioOnly);
    testTimeout = timeoutOverride ?? (audioOnly ? config.getStatsAudioOnlyDuration :
      config.getStatsVideoAndAudioTestDuration);
    if (timeoutOverride === undefined && options && options.timeout) {
      testTimeout = Math.min(testTimeout, options.timeout, 30000);
    }
    let session: OT.Session | undefined;
    let timedOut = false;
    let settled = false;
    const onSuccess = (results: QualityTestResults) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
      window.clearTimeout(stopTestTimeoutId);
      stopTest = undefined;
      activeQualitySession = undefined;
      activeMOSState?.clearInterval();
      activeMOSState = undefined;
      otLogging.logEvent({ action: 'testQuality', variation: 'Success' });
      resolve(results);
    };

    const onError = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
      }
      window.clearTimeout(stopTestTimeoutId);
      stopTest = undefined;
      activeQualitySession = undefined;
      activeMOSState?.clearInterval();
      activeMOSState = undefined;
      otLogging.logEvent({
        action: 'testQuality',
        variation: 'Failure',
        payload: {
          errorName: error.name,
          errorMessage: error.message,
        },
      });
      reject(error);
    };

    let timeoutId: number | undefined;
    const handleTimeout = () => {
      if (stopTest) {
        stopTestCalled = true;
        stopTest();
        return;
      }
      timedOut = true;
      stopTestCalled = true;
      try {
        session?.disconnect();
      } catch (error) {
        // The timeout error is the result exposed to callers.
      }
      onError(new e.QualityTestTimeoutError());
    };
    if (deadlineOverride !== undefined) {
      timeoutId = window.setTimeout(handleTimeout, Math.max(0, deadlineOverride - Date.now()));
    } else if (timeoutOverride === undefined) {
      timeoutId = window.setTimeout(handleTimeout, testTimeout);
    }

    validateBrowser()
      .then(() => {
        if (timedOut || stopTestCalled) {
          throw new e.QualityTestTimeoutError();
        }
        let sessionOptions: InitSessionOptions = {};
        if (options && options.initSessionOptions) {
          sessionOptions = options.initSessionOptions;
        }
        if (options && options.proxyServerUrl) {
          // eslint-disable-next-line no-prototype-builtins
          if (!OTInstance.hasOwnProperty('setProxyUrl')) { // Fallback for OT.version < 2.17.4
            sessionOptions.proxyUrl = options.proxyServerUrl;
          }
        }
        session = OTInstance.initSession(credentials.applicationId, credentials.sessionId, sessionOptions);
        activeQualitySession = session;
        checkSubscriberQuality({
          OTInstance,
          session,
          credentials,
          otLogging,
          options,
          onUpdate,
          isTimedOut: () => timedOut || stopTestCalled,
          enforceDuration: timeoutOverride !== undefined,
          startTime,
          timeoutMs: testTimeout,
          deadline: deadlineOverride,
        })
          .then(onSuccess)
          .catch(onError);
      })
      .catch(onError);
  });
}

export function stopQualityTest() {
  stopTestCalled = true;
  if (stopTest) {
    stopTest();
  }
  try {
    activeQualitySession?.disconnect();
  } catch (error) {
    // Cleanup is best effort.
  }
}
