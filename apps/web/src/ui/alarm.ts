/** The audio context timers ring through: made on the cook's first tap, since browsers block sound before one. */
let context: AudioContext | undefined;

/** The two frequencies of a ring: a high note then a lower one, long enough to hear over a fan. */
const NOTES = [880, 660] as const;

/** How long one vibration lasts, in milliseconds. */
const VIBRATE = 300;

/**
 * Readies sound for a timer. Browsers only let a page play sound after a tap, so this runs on the "Start
 * timer" tap: it makes the context, or resumes one the browser suspended. Called again, it keeps the one it has.
 */
export function armSound(): void {
  // A browser without Web Audio cooks on without sound; the timer still shows and vibrates where it can.
  if (!("AudioContext" in globalThis)) return;
  try {
    context ??= new AudioContext();
    // A page that came back into view may have a suspended context; resuming here is what the tap allows.
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch {
    // A refused context (no audio device, a blocked page) leaves the timer to its vibration.
    context = undefined;
  }
}

/** Plays the ring's two notes, each fading out so it sounds like a chime rather than a click. */
function chime(audio: AudioContext): void {
  const now = audio.currentTime;
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.2, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
  gain.connect(audio.destination);
  NOTES.forEach((frequency, index) => {
    const at = now + index * 0.25;
    const oscillator = audio.createOscillator();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, at);
    oscillator.connect(gain);
    oscillator.start(at);
    oscillator.stop(at + 0.2);
  });
}

/** Rings once for a timer that has come due: the chime through the audio context, and one vibration. */
export function ring(): void {
  const audio = context;
  if (audio !== undefined) {
    try {
      chime(audio);
    } catch {
      // A context that has closed, or is still blocked, leaves the vibration to say what it can.
    }
  }
  try {
    if ("vibrate" in navigator) navigator.vibrate(VIBRATE);
  } catch {
    // A refused vibration (a browser that needs a gesture, a device without one) is not the cook's problem.
  }
}
