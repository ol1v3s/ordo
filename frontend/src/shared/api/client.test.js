import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, CanceledError } from 'axios'
import client from './client'
import { clearSession, establishSession, getAccessToken, getSessionSnapshot, replaceAccessToken, subscribeToSession } from '../auth/session'
import { refreshWebSession } from '../auth/webSession'
import { cacheKey, clearAll, currentEpoch, peek, store } from './readCache'
import { clearRequestReference, getRequestReference } from './requestReference'

function httpError(config, status = 401) {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, {
    data: { message: 'Request failed' }, status, statusText: 'Error', headers: {}, config,
  })
}

vi.mock('../auth/webSession', () => ({ refreshWebSession: vi.fn(async () => false) }))

function pendingRequest() {
  let fail
  let entered
  const started = new Promise((resolve) => { entered = resolve })
  const adapter = vi.fn((config) => {
    // A retry after a web-session refresh succeeds.
    if (config.webSessionRetried) return Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config })
    return new Promise((_resolve, reject) => {
      fail = () => reject(httpError(config))
      entered()
    })
  })
  const result = client.get('/api/expenses', { adapter }).catch((error) => error)
  return { started, result, adapter, reject: () => fail() }
}

describe('API authorization', () => {
  beforeEach(() => {
    clearSession()
    localStorage.clear()
  })

  it('adds the in-memory token using the existing bearer request shape', async () => {
    establishSession('jwt-value', 'person@example.com')
    let requestConfig

    await client.get('/api/expenses', {
      adapter: async (config) => {
        requestConfig = config
        return {
          data: [],
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      },
    })

    expect(requestConfig.headers.Authorization).toBe('Bearer jwt-value')
  })

  it('does not add authorization when no token is stored', async () => {
    let requestConfig

    await client.get('/api/expenses', {
      adapter: async (config) => {
        requestConfig = config
        return {
          data: [],
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        }
      },
    })

    expect(requestConfig.headers.Authorization).toBeUndefined()
  })
})

describe('authenticated response recovery', () => {
  const subscriptions = []

  beforeEach(() => {
    clearSession()
    localStorage.clear()
    establishSession('current-token', 'person@example.com')
  })

  afterEach(() => subscriptions.splice(0).forEach((unsubscribe) => unsubscribe()))

  it.each(['get', 'post', 'put', 'patch', 'delete'])('invalidates a failed %s once and never replays the request', async (method) => {
    localStorage.setItem('budget-planner-theme', 'dark')
    const listener = vi.fn()
    subscriptions.push(subscribeToSession(listener))
    let originalError
    const adapter = vi.fn(async (config) => {
      originalError = httpError(config)
      throw originalError
    })

    const error = await client.request({ url: '/api/expenses', method, data: { amount: 10 }, adapter }).catch((failure) => failure)

    expect(error).toBe(originalError)
    expect(adapter).toHaveBeenCalledOnce()
    expect(getAccessToken()).toBeNull()
    expect(localStorage.getItem('email')).toBeNull()
    expect(localStorage.getItem('budget-planner-theme')).toBe('dark')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('makes simultaneous authenticated 401s idempotent', async () => {
    const listener = vi.fn()
    subscriptions.push(subscribeToSession(listener))
    const first = pendingRequest()
    const second = pendingRequest()
    await Promise.all([first.started, second.started])

    first.reject()
    second.reject()
    const results = await Promise.all([first.result, second.result])

    results.forEach((error) => expect(error.response.status).toBe(401))
    expect(listener).toHaveBeenCalledOnce()
    expect(getAccessToken()).toBeNull()
    expect(first.adapter).toHaveBeenCalledOnce()
    expect(second.adapter).toHaveBeenCalledOnce()
  })

  it.each(['logout', 'different-token', 'same-token'])('ignores an old 401 after %s', async (transition) => {
    const request = pendingRequest()
    await request.started
    clearSession()
    if (transition !== 'logout') {
      establishSession(transition === 'same-token' ? 'current-token' : 'new-token', 'new@example.com')
    }
    const current = getSessionSnapshot()
    const listener = vi.fn()
    subscriptions.push(subscribeToSession(listener))

    request.reject()
    expect((await request.result).response.status).toBe(401)

    expect(getSessionSnapshot()).toBe(current)
    expect(listener).not.toHaveBeenCalled()
    expect(request.adapter).toHaveBeenCalledOnce()
  })

  it('ignores an old-token 401 after a same-sign-in refresh and keeps the session', async () => {
    const before = getSessionSnapshot()
    const request = pendingRequest()
    await request.started
    replaceAccessToken('refreshed-token', 'person@example.com')

    request.reject()
    await request.result

    expect(getAccessToken()).toBe('refreshed-token')
    expect(getSessionSnapshot()).toBe(before)
  })

  it('invalidates on a 401 for the refreshed token of the same sign-in', async () => {
    replaceAccessToken('refreshed-token', 'person@example.com')
    const adapter = vi.fn(async (config) => { throw httpError(config) })

    await client.get('/api/expenses', { adapter }).catch(() => {})

    expect(getAccessToken()).toBeNull()
  })

  it('ignores an old 401 when another tab replaces storage before its event arrives', async () => {
    const request = pendingRequest()
    await request.started
    // Another tab signed in: this tab's token belongs to the replaced session.
    localStorage.setItem('sessionId', 'other-tab-sign-in')
    localStorage.setItem('email', 'new@example.com')

    request.reject()
    await request.result

    // The stale 401 must not wipe the identity the other tab stored.
    expect(getAccessToken()).toBeNull()
    expect(localStorage.getItem('sessionId')).toBe('other-tab-sign-in')
    expect(localStorage.getItem('email')).toBe('new@example.com')
  })

  it.each([400, 403, 404, 429, 500])('preserves the session and original error for status %s', async (status) => {
    const current = getSessionSnapshot()
    let originalError
    const adapter = vi.fn(async (config) => {
      originalError = httpError(config, status)
      throw originalError
    })
    const error = await client.get('/api/expenses', { adapter }).catch((failure) => failure)

    expect(error).toBe(originalError)
    expect(getSessionSnapshot()).toBe(current)
    expect(adapter).toHaveBeenCalledOnce()
  })

  it.each(['network', 'cancellation'])('preserves the session on %s failure', async (kind) => {
    const current = getSessionSnapshot()
    let originalError
    const adapter = vi.fn(async (config) => {
      originalError = kind === 'network'
        ? new AxiosError('Network Error', 'ERR_NETWORK', config)
        : new CanceledError('Request canceled', config)
      throw originalError
    })
    const error = await client.get('/api/expenses', { adapter }).catch((failure) => failure)

    expect(error).toBe(originalError)
    expect(getSessionSnapshot()).toBe(current)
    expect(adapter).toHaveBeenCalledOnce()
  })

  it('does not invalidate for an unauthenticated request returning 401', async () => {
    clearSession()
    const request = pendingRequest()
    await request.started
    establishSession('later-token', 'person@example.com')
    const current = getSessionSnapshot()

    request.reject()
    await request.result

    expect(getSessionSnapshot()).toBe(current)
  })

  it('passes successful responses through without changing the session', async () => {
    const current = getSessionSnapshot()
    const data = { id: 123 }
    const response = await client.post('/api/expenses', { amount: 10 }, {
      adapter: async (config) => ({ data, status: 201, statusText: 'Created', headers: {}, config }),
    })

    expect(response.data).toBe(data)
    expect(response.status).toBe(201)
    expect(getSessionSnapshot()).toBe(current)
  })

  it('refreshes once on a 401 and retries once with the new token of the same sign-in', async () => {
    const before = getSessionSnapshot()
    refreshWebSession.mockImplementationOnce(async () => {
      replaceAccessToken('refreshed-token', 'person@example.com')
      return true
    })
    const seen = []
    const adapter = vi.fn(async (config) => {
      seen.push(config.headers.Authorization)
      if (seen.length === 1) throw httpError(config)
      return { data: { ok: true }, status: 201, statusText: 'Created', headers: {}, config }
    })

    const response = await client.post('/api/expenses', { amount: 10 }, { adapter })

    expect(response.status).toBe(201)
    expect(refreshWebSession).toHaveBeenCalledOnce()
    expect(refreshWebSession).toHaveBeenCalledWith({ triggerToken: 'current-token', reason: 'unauthorized' })
    expect(seen).toEqual(['Bearer current-token', 'Bearer refreshed-token'])
    expect(getSessionSnapshot()).toBe(before)
  })

  it('does not refresh again when the retry also returns 401, and clears the session', async () => {
    refreshWebSession.mockImplementationOnce(async () => {
      replaceAccessToken('refreshed-token', 'person@example.com')
      return true
    })
    const adapter = vi.fn(async (config) => { throw httpError(config) })

    const error = await client.get('/api/expenses', { adapter }).catch((failure) => failure)

    expect(error.response.status).toBe(401)
    expect(adapter).toHaveBeenCalledTimes(2)
    expect(refreshWebSession).toHaveBeenCalledOnce()
    expect(getAccessToken()).toBeNull()
  })

  it('does not retry when the refresh fails', async () => {
    const adapter = vi.fn(async (config) => { throw httpError(config) })

    await client.get('/api/expenses', { adapter }).catch(() => {})

    expect(refreshWebSession).toHaveBeenCalledOnce()
    expect(adapter).toHaveBeenCalledOnce()
    expect(getAccessToken()).toBeNull()
  })

  it('does not refresh for a 401 from an earlier sign-in', async () => {
    const request = pendingRequest()
    await request.started
    clearSession()
    establishSession('new-token', 'new@example.com')

    request.reject()
    await request.result

    expect(refreshWebSession).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('new-token')
  })
})

describe('server error support reference (#340)', () => {
  beforeEach(() => {
    localStorage.clear()
    clearRequestReference()
  })

  function failWith(status, { data = {}, headers = {} } = {}) {
    const adapter = (config) => Promise.reject(new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
      data, status, statusText: 'Error', headers, config,
    }))
    return client.get('/api/expenses', { adapter }).catch((error) => error)
  }

  it('keeps the request ID of a 500 from the body, else from the header', async () => {
    await failWith(500, { data: { requestId: 'aaaaaaaa11111111' }, headers: { 'x-request-id': 'bbbbbbbb22222222' } })
    expect(getRequestReference()).toBe('aaaaaaaa11111111')
    await failWith(502, { data: '', headers: { 'x-request-id': 'cccccccc33333333' } })
    expect(getRequestReference()).toBe('cccccccc33333333')
  })

  it('ignores 404, 422, 401 and invalid IDs', async () => {
    for (const status of [404, 422, 429]) await failWith(status, { headers: { 'x-request-id': 'aaaaaaaa11111111' } })
    await failWith(500, { data: { requestId: 'not valid!' } })
    expect(getRequestReference()).toBeNull()
    await failWith(401, { headers: { 'x-request-id': 'aaaaaaaa11111111' } })
    expect(getRequestReference()).toBeNull()
  })
})

describe('read cache invalidation by writes (#366)', () => {
  const ok = (config) => Promise.resolve({ data: {}, status: 200, statusText: 'OK', headers: {}, config })

  function seed() {
    establishSession('jwt-value', 'person@example.com')
    const session = getSessionSnapshot()
    const key = cacheKey(session, 'x')
    clearAll()
    store(key, 'cached', currentEpoch(), session)
    expect(peek(key)).toBe('cached')
    return { key, session }
  }

  beforeEach(() => {
    clearSession()
    localStorage.clear()
    vi.mocked(refreshWebSession).mockReset()
    vi.mocked(refreshWebSession).mockResolvedValue(false)
  })

  it('keeps the cache on a GET', async () => {
    const { key } = seed()
    await client.get('/api/expenses', { adapter: ok })
    expect(peek(key)).toBe('cached')
  })

  it('clears at the start and at the end of a successful write', async () => {
    const { key, session } = seed()
    const before = currentEpoch()
    let epochDuring
    await client.post('/api/expenses', {}, {
      adapter: (config) => { epochDuring = currentEpoch(); return ok(config) },
    })
    expect(peek(key)).toBeUndefined()
    expect(epochDuring).toBeGreaterThan(before)
    expect(currentEpoch()).toBeGreaterThan(epochDuring)
    // A read that started before the write cannot store afterwards.
    expect(store(key, 'late', before, session)).toBe(false)
  })

  it('clears after a failed write', async () => {
    const { key } = seed()
    const adapter = (config) => Promise.reject(httpError(config, 500))
    await client.put('/api/expenses/1', {}, { adapter }).catch(() => {})
    expect(peek(key)).toBeUndefined()
  })

  it('bumps the epoch again after an aborted write', async () => {
    seed()
    const controller = new AbortController()
    let during
    const adapter = (config) => new Promise((_resolve, reject) => {
      during = currentEpoch()
      controller.signal.addEventListener('abort', () => reject(new CanceledError('canceled', config)))
    })
    const request = client.delete('/api/expenses/1', { adapter, signal: controller.signal }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    await request
    expect(currentEpoch()).toBeGreaterThan(during)
  })

  it('clears after a 401, refresh and retry of a write', async () => {
    const { key } = seed()
    vi.mocked(refreshWebSession).mockImplementation(async () => {
      replaceAccessToken('jwt-new', 'person@example.com')
      return true
    })
    const adapter = (config) => (config.webSessionRetried ? ok(config) : Promise.reject(httpError(config)))
    const before = currentEpoch()
    await client.post('/api/expenses', {}, { adapter })
    expect(peek(key)).toBeUndefined()
    expect(currentEpoch()).toBeGreaterThan(before)
  })
})
