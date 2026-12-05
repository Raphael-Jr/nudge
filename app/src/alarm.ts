/** Mobile alarm screen helpers: looping tone, vibration, wake lock. */

let ctx: AudioContext | null = null;
let timer: number | null = null;
let vibrate: number | null = null;
let lock: WakeLockSentinel | null = null;
let nodes: { osc: OscillatorNode[]; gain: GainNode } | null = null;

function makeTone(c: AudioContext) {
  const gain = c.createGain();
  gain.gain.value = 0;
  gain.connect(c.destination);
  const osc = [880, 1180].map((f) => {
    const o = c.createOscillator();
    o.type = "triangle";
    o.frequency.value = f;
    o.connect(gain);
    o.start();
    return o;
  });
  return { osc, gain };
}

/** One burst: two rising beeps, like a soft alarm clock. */
function burst() {
  if (!ctx || !nodes) return;
  const t = ctx.currentTime;
  nodes.gain.gain.cancelScheduledValues(t);
  nodes.gain.gain.setValueAtTime(0.0001, t);
  for (let i = 0; i < 3; i++) {
    const at = t + i * 0.34;
    nodes.gain.gain.setValueAtTime(0.0001, at);
    nodes.gain.gain.exponentialRampToValueAtTime(0.22, at + 0.03);
    nodes.gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.26);
  }
}

export type AlarmHandle = {
  /** False when the browser blocked audio until a real tap. */
  audible: boolean;
  stop: () => void;
  retryAudio: () => Promise<boolean>;
};

export async function startAlarm(): Promise<AlarmHandle> {
  stopAlarm();
  let audible = false;
  try {
    ctx = ctx ?? new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    if (ctx.state === "running") {
      nodes = nodes ?? makeTone(ctx);
      burst();
      timer = window.setInterval(burst, 1_600);
      audible = true;
    }
  } catch {
    audible = false;
  }

  // Vibration is Android-only; iOS ignores it.
  try {
    if (navigator.vibrate) {
      navigator.vibrate([500, 250, 500, 250, 500]);
      vibrate = window.setInterval(() => navigator.vibrate([500, 250, 500, 250, 500]), 2_600);
    }
  } catch {
    /* unsupported */
  }

  try {
    if ("wakeLock" in navigator) lock = await navigator.wakeLock.request("screen");
  } catch {
    /* denied */
  }

  return {
    audible,
    stop: stopAlarm,
    retryAudio: async () => {
      try {
        ctx = ctx ?? new AudioContext();
        await ctx.resume();
        if (ctx.state !== "running") return false;
        nodes = nodes ?? makeTone(ctx);
        burst();
        if (timer == null) timer = window.setInterval(burst, 1_600);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function stopAlarm() {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  if (vibrate != null) {
    clearInterval(vibrate);
    vibrate = null;
    try {
      navigator.vibrate?.(0);
    } catch {
      /* noop */
    }
  }
  if (nodes && ctx) {
    try {
      nodes.gain.gain.cancelScheduledValues(ctx.currentTime);
      nodes.gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    } catch {
      /* noop */
    }
  }
  void lock?.release().catch(() => undefined);
  lock = null;
}

export function primeAudio() {
  try {
    ctx = ctx ?? new AudioContext();
    void ctx.resume();
  } catch {
    /* noop */
  }
}
