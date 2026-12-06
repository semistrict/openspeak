import {
  createModelEnvConfig,
  getServerAuthToken,
  pollBouncerDeviceLogin,
  setServerAuthToken,
  startBouncerDeviceLogin,
} from '@openspeak/core';

const SERVER = 'https://openspeak.example';
const config = createModelEnvConfig({ OPENSPEAK_TOKEN_SERVER_URL: SERVER });

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Replaces `fetch` with one answering each URL from `routes`, recording every call. */
function mockServer(
  routes: Record<string, Array<{ status: number; body: unknown }>>,
): RecordedCall[] {
  const calls: RecordedCall[] = [];
  global.fetch = jest.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body:
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const next = routes[url]?.shift();
      if (!next) {
        throw new Error(`unexpected request to ${url}`);
      }
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  ) as typeof fetch;
  return calls;
}

describe('Bouncer device login through the OpenSpeak Worker', () => {
  const originalFetch = global.fetch;
  beforeEach(() => setServerAuthToken(''));
  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('maps the device start response and keeps the device token opaque', async () => {
    mockServer({
      [`${SERVER}/auth/bouncer/device/start`]: [
        {
          status: 200,
          body: {
            user_code: 'ABCD-EFGH',
            verification_uri: 'https://bouncer.example/device',
            verification_uri_complete:
              'https://bouncer.example/device?code=ABCD-EFGH',
            expires_in: 600,
            interval: 2,
            device_token: 'bws1.sealed',
          },
        },
      ],
    });

    await expect(startBouncerDeviceLogin(config)).resolves.toEqual({
      deviceToken: 'bws1.sealed',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://bouncer.example/device',
      verificationUriComplete: 'https://bouncer.example/device?code=ABCD-EFGH',
      expiresIn: 600,
      interval: 2,
    });
  });

  it('polls in token mode, then trades the Bouncer session for an OpenSpeak session token', async () => {
    const user = {
      id: 'usr_1',
      email: 'parakeet',
      role: 'member',
      provider: 'bouncer',
    };
    const calls = mockServer({
      [`${SERVER}/auth/bouncer/device/poll`]: [
        {
          status: 200,
          body: { status: 'pending', interval: 7, slow_down: true },
        },
        {
          status: 200,
          body: {
            status: 'approved',
            user: {},
            session: 'bws1.session',
            refresh_at: 1,
          },
        },
      ],
      [`${SERVER}/auth/bouncer-session`]: [
        { status: 200, body: { ok: true, token: 'os.jwt', user } },
      ],
    });

    await expect(
      pollBouncerDeviceLogin(config, {
        deviceToken: 'bws1.sealed',
        interval: 2,
      }),
    ).resolves.toEqual({ status: 'pending', interval: 7 });
    await expect(
      pollBouncerDeviceLogin(config, {
        deviceToken: 'bws1.sealed',
        interval: 7,
      }),
    ).resolves.toEqual({ status: 'approved', token: 'os.jwt', user });

    expect(calls.map(c => [c.method, c.url, c.body])).toEqual([
      [
        'POST',
        `${SERVER}/auth/bouncer/device/poll`,
        { device_token: 'bws1.sealed', mode: 'token', interval: 2 },
      ],
      [
        'POST',
        `${SERVER}/auth/bouncer/device/poll`,
        { device_token: 'bws1.sealed', mode: 'token', interval: 7 },
      ],
      ['POST', `${SERVER}/auth/bouncer-session`, undefined],
    ]);
    expect(calls[2]?.headers).toEqual({ Authorization: 'Bearer bws1.session' });
    expect(getServerAuthToken()).toBe('os.jwt');
  });

  it("surfaces Bouncer's device-code error description", async () => {
    mockServer({
      [`${SERVER}/auth/bouncer/device/poll`]: [
        {
          status: 400,
          body: {
            status: 'error',
            error: 'expired_token',
            error_description: 'The device code has expired.',
          },
        },
      ],
    });

    await expect(
      pollBouncerDeviceLogin(config, {
        deviceToken: 'bws1.sealed',
        interval: 2,
      }),
    ).rejects.toThrow('The device code has expired.');
    expect(getServerAuthToken()).toBe('');
  });
});
