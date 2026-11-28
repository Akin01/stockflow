import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type EffectEntry = {
  deps?: readonly unknown[]
  cleanup?: () => void
  effect: () => unknown
  pending: boolean
}

const hookState = {
  states: [] as unknown[],
  effects: [] as EffectEntry[],
  index: 0,
  effectIndex: 0,
  onUpdate: () => {},
}

function depsChanged(
  prev?: readonly unknown[],
  next?: readonly unknown[],
): boolean {
  if (!prev || !next || prev.length !== next.length) return true
  return next.some((item, index) => !Object.is(item, prev[index]))
}

vi.mock('react', () => ({
  useState<T>(initial: T | (() => T)) {
    const idx = hookState.index++
    if (!(idx in hookState.states)) {
      hookState.states[idx] =
        typeof initial === 'function' ? (initial as () => T)() : initial
    }
    const setState = (next: T | ((prev: T) => T)) => {
      const current = hookState.states[idx] as T
      const value =
        typeof next === 'function' ? (next as (prev: T) => T)(current) : next
      if (!Object.is(current, value)) {
        hookState.states[idx] = value
        hookState.onUpdate()
      }
    }
    return [hookState.states[idx] as T, setState] as const
  },
  useEffect(effect: () => unknown, deps?: readonly unknown[]) {
    const idx = hookState.effectIndex++
    const prev = hookState.effects[idx]
    if (!prev || depsChanged(prev.deps, deps)) {
      hookState.effects[idx] = {
        deps,
        cleanup: prev?.cleanup,
        effect,
        pending: true,
      }
    }
  },
}))

import { useDebounce } from './useDebounce'

function mountDebounce<T>(initialValue: T, initialDelay: number) {
  let latestValue = initialValue
  let latestDelay = initialDelay
  let result = initialValue

  const render = () => {
    hookState.index = 0
    hookState.effectIndex = 0
    result = useDebounce(latestValue, latestDelay)

    for (const entry of hookState.effects) {
      if (entry.pending) {
        entry.cleanup?.()
        const cleanup = entry.effect()
        entry.cleanup =
          typeof cleanup === 'function' ? (cleanup as () => void) : undefined
        entry.pending = false
      }
    }
  }

  hookState.onUpdate = render
  render()

  return {
    current: () => result,
    rerender: (value: T, delay = latestDelay) => {
      latestValue = value
      latestDelay = delay
      render()
    },
    unmount: () => {
      for (const entry of hookState.effects) {
        entry.cleanup?.()
      }
      hookState.states = []
      hookState.effects = []
    },
  }
}

describe('useDebounce', () => {
  beforeEach(() => {
    hookState.states = []
    hookState.effects = []
    hookState.index = 0
    hookState.effectIndex = 0
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('returns initial value immediately and updates only after delay', () => {
    const hook = mountDebounce('initial', 250)
    expect(hook.current()).toBe('initial')

    hook.rerender('updated')
    expect(hook.current()).toBe('initial')

    vi.advanceTimersByTime(249)
    expect(hook.current()).toBe('initial')

    vi.advanceTimersByTime(1)
    expect(hook.current()).toBe('updated')

    hook.unmount()
  })

  it('resets the timer when value changes before delay expires', () => {
    const hook = mountDebounce('a', 200)

    hook.rerender('ab')
    vi.advanceTimersByTime(150)
    expect(hook.current()).toBe('a')

    hook.rerender('abc')
    vi.advanceTimersByTime(150)
    expect(hook.current()).toBe('a')

    vi.advanceTimersByTime(50)
    expect(hook.current()).toBe('abc')

    hook.unmount()
  })

  it('respects delay changes and clears timer on unmount', () => {
    const hook = mountDebounce('first', 300)

    hook.rerender('second', 100)
    vi.advanceTimersByTime(100)
    expect(hook.current()).toBe('second')

    hook.rerender('third', 100)
    hook.unmount()
    vi.advanceTimersByTime(200)
    expect(hook.current()).toBe('second')
  })
})
