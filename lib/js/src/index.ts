/**
 * @module NetworkTest
 */

/**
* Define Network Connectivy class
*/

import packageJson from '../package.json';
import { SessionCredentials, InitSessionOptions } from './types/session';
import { UpdateCallback } from './types/callbacks';
import {
  testConnectivity,
  stopConnectivityTest,
  type ConnectivityTestResults,
} from './testConnectivity';
import {
  testQuality,
  stopQualityTest,
  type QualityTestResults,
} from './testQuality';
import {
  testConnectivityAndQuality,
  type NetworkTestWorkflowResults,
} from './testWorkflow';
import {
  IncompleteSessionCredentialsError,
  InvalidOnUpdateCallback,
  MissingOpenTokInstanceError,
  MissingSessionCredentialsError,
} from './errors';
import OTKLogger from '@opentok/opentok-solutions-logging';

export interface NetworkTestOptions {
  audioOnly?: boolean;
  timeout?: number;
  audioSource?: string;
  videoSource?: string;
  initSessionOptions?: InitSessionOptions;
  proxyServerUrl?: string;
  scalableVideo?: boolean;
  fullHd?: boolean;
}

export type { QualityTestResults } from './testQuality';
export type { ConnectivityTestResults } from './testConnectivity';
export type { NetworkTestWorkflowResults } from './testWorkflow';

export default class NetworkTest {
  credentials: SessionCredentials;
  OTInstance: typeof OT;
  otLogging: OTKLogger;
  options?: NetworkTestOptions;

  /**
   * Returns an instance of NetworkConnectivity. See the "API reference" section of the
   * README.md file in the root of the @vonage/video-client-network-test project for details.
   */
  constructor(OTInstance: typeof OT, credentials: SessionCredentials, options?: NetworkTestOptions) {
    this.validateOT(OTInstance);
    this.validateCredentials(credentials);
    const proxyServerUrl = this.validateProxyUrl(options);
    this.otLogging = this.startLoggingEngine(credentials.applicationId, credentials.sessionId, proxyServerUrl);
    this.OTInstance = OTInstance;
    this.credentials = credentials;
    this.options = options;
    this.setProxyUrl(proxyServerUrl);
  }

  private validateOT(OTInstance: typeof OT) {
    if (!OTInstance || typeof OTInstance !== 'object' || !OTInstance.initSession) {
      throw new MissingOpenTokInstanceError();
    }
  }

  private validateCredentials(credentials: SessionCredentials) {
    if (!credentials) {
      throw new MissingSessionCredentialsError();
    }
    if (!credentials.applicationId || !credentials.sessionId || !credentials.token) {
      throw new IncompleteSessionCredentialsError();
    }
  }

  private validateProxyUrl(options?: NetworkTestOptions): string {
    if (!options || !options.proxyServerUrl) {
      return '';
    }
    return options.proxyServerUrl;
  }

  private setProxyUrl(proxyServerUrl: string) {
    if (this.OTInstance.setProxyUrl && typeof this.OTInstance.setProxyUrl === 'function' && proxyServerUrl) {
      this.OTInstance.setProxyUrl(proxyServerUrl);
    }
  }

  private startLoggingEngine(applicationId: string, sessionId: string, proxyUrl: string): OTKLogger {
    return new OTKLogger({
      sessionId,
      partnerId: applicationId,
      source: `${window.location.origin}${window.location.pathname}`,
      clientVersion: `js-network-test-${packageJson.version}`,
      name: 'opentok-network-test',
      componentId: 'opentok-network-test',
    }, {
      proxyUrl,
    });
  }

  /**
   * This method checks to see if the client can connect to Vonage Video API servers required for
   * using Vonage Video API.
   *
   * See the "API reference" section of the README.md file in the root of the
   * @vonage/video-client-network-test project for details.
   */
  testConnectivity(): Promise<ConnectivityTestResults> {
    this.otLogging.logEvent({ action: 'testConnectivity', variation: 'Attempt' });
    return testConnectivity(this.OTInstance, this.credentials, this.otLogging, this.options);
  }

  /**
   * This function runs a test publisher and based on the measured video bitrate,
   * audio bitrate, and the audio packet loss for the published stream, it returns
   * results indicating the recommended supported publisher settings.
   *
   * See the "API reference" section of the README.md file in the root of the
   * @vonage/video-client-network-test project for details.
   */
  testQuality(updateCallback?: UpdateCallback): Promise<QualityTestResults> {
    this.otLogging.logEvent({ action: 'testQuality', variation: 'Attempt' });
    this.validateUpdateCallback(updateCallback);
    return testQuality(
      this.OTInstance, this.credentials, this.otLogging, this.options, updateCallback);
  }

  /**
   * Runs connectivity and quality checks in sequence under one workflow deadline.
   */
  testConnectivityAndQuality(updateCallback?: UpdateCallback): Promise<NetworkTestWorkflowResults> {
    this.otLogging.logEvent({ action: 'testConnectivityAndQuality', variation: 'Attempt' });
    this.validateUpdateCallback(updateCallback);
    return testConnectivityAndQuality(
      this.OTInstance, this.credentials, this.otLogging, this.options, updateCallback);
  }

  private validateUpdateCallback(updateCallback?: UpdateCallback) {
    if (updateCallback) {
      if (typeof updateCallback !== 'function' || updateCallback.length !== 1) {
        this.otLogging.logEvent({
          action: 'testQuality',
          variation: 'Failure',
          payload: {
            errorName: 'InvalidOnUpdateCallback',
            reason: typeof updateCallback !== 'function'
              ? 'updateCallback is not a function'
              : 'updateCallback does not accept exactly 1 parameter',
          },
        });
        throw new InvalidOnUpdateCallback();
      }
    }
  }

  /**
   * Stops the currently running test.
   *
   * See the "API reference" section of the README.md file in the root of the
   * @vonage/video-client-network-test project for details.
   */
  stop() {
    stopConnectivityTest();
    stopQualityTest();
  }
}

export { ErrorNames } from './errors/types';
