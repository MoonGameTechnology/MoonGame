/** Keep the spin clock independent of shop repaints and of the payment's round trip. */
const revolution = 620;
const braking = 1900;

export interface WheelMotion {
  phase: 'idle' | 'spinning' | 'landing' | 'won';
  from: number;
  to: number;
  since: number;
  animated: boolean;
}

export function wheelMotion(repaint: () => void) {
  let state: WheelMotion = { phase: 'idle', from: 0, to: 0, since: 0, animated: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    state = { ...state, phase: 'idle', from: 0, to: 0, since: 0 };
  };
  return {
    read: () => state,
    reset,
    start(animated: boolean) {
      clearTimeout(timer);
      state = { phase: 'spinning', from: state.to % 360, to: 0, since: performance.now(), animated };
    },
    land(index: number, sectors: number) {
      if (state.phase !== 'spinning' || index < 0) return;
      const now = performance.now();
      const from = (state.from + (now - state.since) * 360 / revolution) % 360;
      const stop = (360 - index * 360 / sectors) % 360;
      const to = from + 720 + (stop - from + 360) % 360;
      state = { ...state, from, to, phase: state.animated ? 'landing' : 'won', since: now };
      if (state.animated) timer = setTimeout(() => {
        state = { ...state, phase: 'won', since: performance.now() };
        repaint();
      }, braking);
    },
  };
}

export function wheelMotionStyle(m: WheelMotion): string {
  const age = Math.max(0, performance.now() - m.since);
  return `--from:${m.from}deg;--stop:${m.to}deg;--age:-${age}ms;--lap:${revolution}ms;--brake:${braking}ms`;
}
