// Scribe as a Buzz speech provider (Settings → Speech to text), on this computer.
//
// Buzz's speech service makes a WebRTC offer (one audio track and an
// "oai-events" data channel, the way OpenAI Realtime transcription takes it)
// and asks the chosen provider for an answer. Scribe answers it itself, in
// this page: a loopback peer whose incoming track (the microphone) feeds
// TinyASR, and whose data channel speaks the few Realtime events Buzz reads.

const WORKLET = `class ScribePcm extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor("scribe-pcm", ScribePcm);`;

const FRAME = 960; // 20 ms at 48 kHz

/** Turns the recognizer's growing partials and finals into Realtime transcription events. */
export function createItems(send) {
  let n = 0;
  let item = `scribe_${++n}`;
  let base = ""; // words of the recognizer's current sentence already given to committed items
  let sent = ""; // words sent as deltas for the current item
  const next = () => {
    item = `scribe_${++n}`;
    sent = "";
  };
  return {
    partial(text) {
      if (!text.startsWith(base)) return; // revised: wait for the final, which replaces
      let current = text.slice(base.length);
      if (!sent && base) {
        // A new item mid-sentence: leave the joining comma or space to the previous one.
        const lead = current.match(/^[\s,;:]*/)[0];
        if (lead.length === current.length) return;
        base += lead;
        current = current.slice(lead.length);
      }
      if (current.startsWith(sent) && current.length > sent.length) {
        send({ type: "conversation.item.input_audio_transcription.delta", item_id: item, delta: current.slice(sent.length) });
        sent = current;
      }
    },
    final(text) {
      const rest = (text.startsWith(base) ? text.slice(base.length) : base ? "" : text).replace(/^[\s,;:]+/, "");
      if (rest.trim()) {
        if (!sent) send({ type: "conversation.item.input_audio_transcription.delta", item_id: item, delta: rest });
        send({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: rest.trim() });
        next();
      }
      base = "";
    },
    commit() {
      if (!sent.trim()) {
        send({ type: "error", error: { type: "invalid_request_error", code: "input_audio_buffer_commit_empty" } });
        return;
      }
      send({ type: "input_audio_buffer.committed", item_id: item });
      send({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: sent.trim() });
      base += sent;
      next();
    },
  };
}

function iceGathered(pc, ms) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    }
    function check() {
      if (pc.iceGatheringState === "complete") done();
    }
    pc.addEventListener("icegatheringstatechange", check);
  });
}

/** Microphone audio from a WebRTC track, as 48 kHz Float32Array frames. */
async function pump(track, onFrame) {
  const stream = new MediaStream([track]);
  // WebView2 (Chromium) plays a remote track into Web Audio only if a media element holds it too.
  const element = globalThis.document?.createElement?.("audio");
  if (element) {
    element.muted = true;
    element.srcObject = stream;
    element.play?.().catch(() => {});
  }
  const audio = new AudioContext({ sampleRate: 48000 });
  const source = audio.createMediaStreamSource(stream);
  let pending = new Float32Array(FRAME);
  let fill = 0;
  const take = (samples) => {
    let i = 0;
    while (i < samples.length) {
      const n = Math.min(FRAME - fill, samples.length - i);
      pending.set(samples.subarray(i, i + n), fill);
      fill += n;
      i += n;
      if (fill === FRAME) {
        onFrame(pending);
        pending = new Float32Array(FRAME);
        fill = 0;
      }
    }
  };
  let node;
  if (audio.audioWorklet) {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await audio.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    node = new AudioWorkletNode(audio, "scribe-pcm");
    node.port.onmessage = ({ data }) => take(data);
  } else {
    node = audio.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = (event) => take(event.inputBuffer.getChannelData(0));
  }
  source.connect(node);
  const mute = audio.createGain();
  mute.gain.value = 0;
  node.connect(mute).connect(audio.destination);
  await audio.resume?.();
  return () => {
    node.port && (node.port.onmessage = null);
    source.disconnect();
    audio.close().catch(() => {});
    if (element) element.srcObject = null;
  };
}

/**
 * The provider object for ctx.speech.registerProvider. `recognizer` is a
 * recognizer of its own (the huddle seat keeps the other one).
 */
export function speechProvider({ recognizer, getLang, isReady, isLoading, subscribeReady }) {
  return {
    id: "tinyasr",
    label: "Scribe (on this computer)",
    description: "TinyASR, French or English. Your voice never leaves this computer.",
    order: 50,
    status: () => (isReady() ? "ready" : isLoading() ? "checking" : "needs-setup"),
    subscribe: subscribeReady,

    async connect({ offer }, { signal }) {
      if (typeof RTCPeerConnection !== "function") return { outcome: "failed", reason: "unavailable" };
      if (!isReady()) return { outcome: "failed", reason: "unavailable" };
      const lang = getLang();
      try {
        await recognizer.prepare(lang);
      } catch {
        return { outcome: "failed", reason: "service_error" };
      }
      if (signal.aborted) return { outcome: "failed", reason: "timeout" };

      const pc = new RTCPeerConnection();
      let channel;
      let session;
      let stopPump;
      const send = (event) => channel?.readyState === "open" && channel.send(JSON.stringify(event));
      const items = createItems(send);
      const close = () => {
        stopPump?.();
        session?.stop(0);
        try {
          pc.close();
        } catch {
          // Already closed.
        }
      };
      signal.addEventListener("abort", close, { once: true });

      pc.ondatachannel = ({ channel: opened }) => {
        channel = opened;
        channel.onmessage = ({ data }) => {
          let event;
          try {
            event = JSON.parse(data);
          } catch {
            return;
          }
          if (event.type === "input_audio_buffer.commit") items.commit();
        };
        channel.onclose = close;
      };
      pc.ontrack = ({ track }) => {
        session = recognizer.start(lang, {
          onPartial: (text) => items.partial(text),
          onFinal: ({ text }) => items.final(text),
          onError: () => {
            send({ type: "conversation.item.input_audio_transcription.failed", item_id: "scribe", error: { message: "the recognizer stopped" } });
            close();
          },
        });
        pump(track, (frame) => session.push(frame))
          .then((stop) => (signal.aborted ? stop() : (stopPump = stop)))
          .catch(() => {
            send({ type: "error", error: { type: "server_error", code: "audio_unavailable" } });
            close();
          });
      };
      pc.onconnectionstatechange = () => pc.connectionState === "failed" && close();

      await pc.setRemoteDescription({ type: "offer", sdp: offer });
      await pc.setLocalDescription(await pc.createAnswer());
      await iceGathered(pc, 3000); // Buzz doesn't trickle: the answer must carry our candidates
      return { outcome: "answered", sdp: pc.localDescription.sdp };
    },
  };
}
