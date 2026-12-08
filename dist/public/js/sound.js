// Tiny WebAudio cues for reveal / hit / conquest. No assets, no dependency:
// each cue is a short synthesised tone so the page stays a single bundle.

let audioContext = null

function context() {
  if (audioContext) return audioContext
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext
  if (!Ctor) return null
  try {
    audioContext = new Ctor()
  } catch (error) {
    audioContext = null
  }
  return audioContext
}

function tone(frequency, duration, { type = 'sine', gain = 0.06, delay = 0 } = {}) {
  const ctx = context()
  if (!ctx) return
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  const start = ctx.currentTime + delay
  const oscillator = ctx.createOscillator()
  const envelope = ctx.createGain()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(frequency, start)
  envelope.gain.setValueAtTime(0.0001, start)
  envelope.gain.exponentialRampToValueAtTime(gain, start + 0.012)
  envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  oscillator.connect(envelope)
  envelope.connect(ctx.destination)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.02)
}

export function createSound({ enabled = true } = {}) {
  let on = Boolean(enabled)

  return {
    isEnabled: () => on,
    setEnabled(value) {
      on = Boolean(value)
      if (on) context()
    },
    reveal() {
      if (!on) return
      tone(660, 0.09, { type: 'triangle', gain: 0.05 })
      tone(880, 0.08, { type: 'triangle', gain: 0.035, delay: 0.03 })
    },
    flag() {
      if (!on) return
      tone(420, 0.07, { type: 'square', gain: 0.035 })
    },
    hit() {
      if (!on) return
      tone(180, 0.32, { type: 'sawtooth', gain: 0.09 })
      tone(90, 0.4, { type: 'sawtooth', gain: 0.07, delay: 0.04 })
    },
    conquer() {
      if (!on) return
      const notes = [523.25, 659.25, 783.99, 1046.5]
      notes.forEach((frequency, index) => {
        tone(frequency, 0.22, { type: 'triangle', gain: 0.06, delay: index * 0.1 })
      })
    },
  }
}
