# VIDECO-12589 Investigation Notes

## Scope

This note records the investigation and attempted fixes for the sample network-test failure reported as:

```text
WorkflowTestTimeoutError: The combined network test exceeded its safety deadline.
```

The Jira issue was not opened from this environment. These notes are based on the repository, the installed Video SDK, browser console output, and repeated sample-app tests.

## Original behavior

The sample called the combined workflow immediately after the Start button:

```ts
videoNetworkTest.testConnectivityAndQuality(updateCallback)
```

The sample supplied a default timeout of 30 seconds.

The original combined workflow introduced a separate safety deadline:

```ts
const timeoutMs = options?.timeout ?? 30000;
const safetyTimeoutMs = Math.max(timeoutMs + 30000, 60000);
```

For a 30-second setting, the workflow rejected after approximately 60 seconds. The configured 30 seconds was treated as a target, not as the quality measurement completion time.

The workflow used `Promise.race()`. When the safety Promise rejected, the caller received an error, but pending SDK and HTTP operations were not automatically cancelled.

## Evidence collected

Observed browser output included:

```text
Network test started {timeoutSeconds: 30, options: {...}}
Network test failed after seconds: 60.034
WorkflowTestTimeoutError: The combined network test exceeded its safety deadline.
```

The SDK also emitted:

```text
OT.properties.loggingURL is deprecated
```

That warning came from the network-test code reading the SDK logging URL. It was unrelated to the workflow timeout.

The installed SDK was `@vonage/client-sdk-video` version `2.36.1`.

The connectivity test performs a logging-server request with Axios. Before the attempted fix, that request had no HTTP timeout:

```ts
axios.post(url)
```

A pending SDK Promise or logging request could therefore leave the workflow waiting until the outer safety deadline.

## First attempted fix

The sample was changed to perform a media permission preflight with `getUserMedia()` before starting the network test.

This caused duplicate media acquisition:

1. Sample microphone preflight.
2. Sample camera preflight.
3. Connectivity publisher creation.
4. Quality publisher creation.

This explained reports of up to four permission prompts.

The preflight was removed afterward.

## Second attempted fix

The library was changed to acquire microphone and camera tracks once in the combined workflow and pass the same tracks into both connectivity and quality publishers.

The intent was to avoid duplicate permissions. It introduced an ownership problem:

1. Connectivity received and used the track.
2. Connectivity cleaned up its publisher.
3. Quality reused the same track.
4. The SDK rejected the second publisher operation.

Observed output:

```text
OT.Publisher:error OT.Publisher.onPublishingTimeout
OT.exception :: title: Unable to Publish (1500) msg: ICEWorkflow
OT.Publisher State Change Failed: 'MediaBound' cannot transition to 'MediaBound'
Session.publish :: Unable to publish because your browser failed to get access to your microphone
PublishToSessionError: Encountered an unknown error while attempting to publish to a session.
```

This confirms that permission was granted, but the reused track was no longer valid for the second publisher. Raw `MediaStreamTrack` sharing across independently owned publishers is not a safe minimal fix.

## Current conclusions

### Timeout behavior

The timeout error is produced by repository code, not by the Video SDK. The current implementation conflates two concepts:

- the requested quality measurement duration;
- a safety deadline for an SDK operation that becomes stuck.

The requested duration should finish measurement and return results. It should not reject the normal quality test.

### Permission behavior

The sample should not own a separate permission preflight.

The current connectivity and quality stages each create their own publisher. That can result in two SDK media acquisition attempts. Sharing a raw track between those publishers is unsafe unless publisher/session ownership is redesigned as one coherent flow.

### SDK warning

`OT.properties.loggingURL` is deprecated. This should be addressed separately, but it is not the cause of the timeout or publishing failure.

### Security note

The current working tree's sample configuration contains live-looking application/session credentials and a token. Those values were not copied into this note. They should be revoked and replaced with placeholders or ignored local configuration before committing or sharing the branch.

## Recommended backtrack

Discard the shared-media-track approach and keep the smallest functional change:

1. Restore independent media ownership for connectivity and quality.
2. Remove the sample permission preflight.
3. Do not add `videoOnly` or other media-mode changes yet.
4. Keep the existing connectivity and quality publisher lifecycles.
5. Change the quality measurement timeout so that normal measurement completion finalizes and returns results.
6. Keep a separate, longer safety deadline only for genuinely stuck setup or SDK operations.
7. Add focused tests for:
   - normal quality timeout returning results;
   - setup timeout still rejecting;
   - the combined workflow returning connectivity and quality results;
   - safety timeout cleanup.

## Non-goals for the smaller change

- Do not redesign session ownership.
- Do not reuse publishers or raw media tracks between stages.
- Do not add a new permission workflow to the sample.
- Do not solve the deprecated logging URL in the same patch.
- Do not change the public media-mode API unless the ticket requires it.

## Expected result after backtracking

With a 30-second setting:

- connectivity runs using its existing publisher lifecycle;
- quality measures for approximately 30 seconds;
- quality returns final results instead of `QualityTestTimeoutError`;
- the sample displays the results;
- the safety timeout is used only when setup or SDK work remains stuck beyond the allowed safety window.

The total wall-clock time may include connectivity setup before quality measurement. That distinction should be documented and tested explicitly.

## Backtrack completed

The shared-track and `videoOnly` changes were removed. The sample no longer performs a separate permission preflight, and connectivity and quality again own their media publishers independently.

The smaller timeout change remains:

- combined workflow keeps a separate safety deadline;
- the quality measurement timer finalizes results when measurement ends;
- normal measurement completion does not reject with `QualityTestTimeoutError`;
- the sample receives the final quality result through the normal success path.

Library lint/build and sample typecheck/build pass. Browser behavior still needs verification with the sample.
