# Voice echo room

Whether the browser's echo canceller takes out the voices a page plays: one page talks to another, whose speakers
reach its microphone through a made-up room. From the checkout root, with a dev server of this tree named in
`MV_WEB_URL` (as for ../voice.mjs) and the existing Playwright installation on NODE_PATH, run

```sh
NODE_PATH="$HOME/projects/browser/node_modules" MV_WEB_URL=http://127.0.0.1:<port>/ node apps/web/tests/echo/run.mjs --jobs 2
```

Use `--case double --repeat 1` for a quick check. Defaults are four repeats and two concurrent pairs. Use
`--jobs 1` on a busy machine. Optional `--save DIR` keeps the synthetic taps and frame counts in new JSON files.
No recordings are kept by default. `node --test apps/web/tests/echo/analyze.test.mjs` checks the matcher without
a browser.

Requires Linux, Playwright with the full Chromium channel, cc, PipeWire with filter-chain, pipewire-pulse,
WirePlumber and the pw-dump, pw-play and pw-cli tools. Missing sound tools give NOT RUN (exit 2). A broken
control, a failed trial or a threshold violation gives exit 1.

## Path

Each call starts fresh browsers and two private sound systems in short temporary
directories. Hardware discovery is disabled. Only the child processes launched here
are stopped. The ephemeral HTTP server binds to 127.0.0.1. A small local bind shim
restricts browser sockets to loopback and SDP selection keeps only loopback UDP.
The page (echo.html) supplies membership, avatar positions, the voice channel as a data
channel of its own and the input signals. It runs the engine's World, ClientAudio and
ClientVoice as the dev server serves them: frames encoded once, sent on the channel,
decoded and played through the jitter buffer in the worklet. Both listeners try the same
mode, with a stationary source 1.5 m right and 1 m ahead.

A sends 6.5 seconds of seeded, filtered noise with changing syllable envelopes and
spectral tilt. A's output goes to a discard sink. B's speakers feed a delayed,
scaled path into a second sink where independent B audio is added. Only that mix
feeds the selected virtual mic. The trial toggles B's echo cancellation and leaves
voice's noise suppression and automatic gain control in place.

| Case | Speaker to mic |
| --- | --- |
| quiet | 15 ms, gain 0.16 |
| loud | 30 ms, gain 0.8 |
| long | 300 ms, gain 0.5 |
| room | 30 ms, gain 0.45, extra copies 51 and 118 ms later at 60% and 35% |
| noise | 30 ms, gain 0.5, independent white noise at ±0.045 |
| clipped | Hard limit ±0.07 before 30 ms and gain 0.7 |
| change | Gain 0.5, delay jumps from 30 to 300 ms at 3.3 s |
| double | 30 ms, gain 0.45, identical two seconds of B speech alone and during A |

## Reading the results

A worklet taps each microphone and master at 48 kHz and averages groups of eight
samples. For each 250 ms slice of A's actual input, find the strongest normalized
cross-correlation in A's playback at lags from 0 to 1 second. Estimate gain from the
projection onto that slice. Reacquiring lag accommodates jitter and the delay jump.
The table gives ranges across repeats. Off and on dB are the ratio of total matched
energy to sent energy, with unmatched windows contributing zero. Peak is the loudest
matched window. ND means no match above the correlation threshold. Weak echo under
another voice, multiple reflections, nonlinear distortion and short bursts can be
missed. These are estimates of recognizable waveform return, not total sound levels.

Limits were chosen from a separate pilot before scoring the four repeats.

- Unrelated speech and noise commonly peaked around 0.10–0.16 correlation.
  Clean echoes were typically 0.3–0.5. Require 0.20 and detect at least half
  the off windows in each segment. The change control must also show a 270 ms
  median lag increase within 80 ms. Require A at B and an independent final B
  phrase at A even when cancellation silences the entire test.
- Quiet and clipped controls returned around −15 dB. Require at most −30 dB
  per matched window after 1.5 s, allowing six windows for adaptation. Settle
  is the end of the last louder window, requiring at least a second of quiet
  afterwards. Zero means no violation. For the jump, take the worse recovery,
  splitting at 2.5 s of sent audio to include the first replayed samples.
- Compare B's matched speech at A during overlap with the identical solo phrase
  in that call. The pilot's off runs varied by a few dB. Fail above 6 dB loss
  (half the matched amplitude) or fewer than six of eight windows retained.
  Counts show the overlapping windows detected at B’s processed microphone and
  at A’s output with cancellation enabled. A missing solo reference breaks the measurement. Negative loss indicates gain.

These are regression limits for this fixture. They do not establish intelligibility,
device latency, voice quality, or a safe default for all browsers. This room lacks
real voices, moving speakers, physical microphone arrays, hardware DSP, clock drift
between physical devices, radio jitter and Bluetooth profile changes.
