# Proof explanation

Subject: check `proof-explainer-demo`
Snapshot: `snap-7`
Receipt: `0c7153600c1340070cae1a5246f7a0d3c5f9a1c1d4d07ed08cf6c36c1853a128`
Receipt checks: 1 of 3 passed

Claims: 1 proved, 1 failed, 2 missing, 1 unexecuted
Limitations: 1
Withheld: claims 1, limitations 1

## Claims

### `bundle-size` — unexecuted

The page bundle stays under 40 kB.

Reason: The receipt records check `check-bundle` as skipped; the assertion is unexecuted.

### `docs-example` — missing

Every documented example runs as written.

Reason: The assertion names no receipt check, so nothing backs it.

### `install-offline` — proved

Install works with the network disabled.

Reason: The receipt records check `check-tests` as passed.

### `telemetry-default` — missing

Telemetry is off by default.

Reason: The receipt records no check `check-telemetry`, so the assertion is missing.

### `windows-supported` — failed

Windows is supported.

Reason: The receipt records check `check-windows` as failed; the assertion is not proved.

## Limitations

### `node-22`

Node 22 is untested.

Needs: an install check on Node 22.
