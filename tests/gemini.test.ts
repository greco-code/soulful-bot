import { GoogleGenAI } from '@google/genai';
import { interpretEvent } from '../src/ai/gemini';
import { aiGenerate } from './setup';

const config = { apiKey: 'synthetic-private-key', model: 'gemini-3.5-flash-lite' };

const choices = {
  today: '2026-10-11',
  venues: [{ ref: 'V1', name: 'Hall', aliases: [] }],
  events: [],
  repliedEventRef: null,
};

const validIntent = {
  action: 'create_event',
  venueRef: 'V1',
  eventRef: null,
  date: '2026-10-18',
  endDate: null,
  startTime: null,
  endTime: null,
  missing: null,
};

beforeEach(() => aiGenerate.mockReset());

it('requests strict JSON without executable tools or paid fallback', async () => {
  aiGenerate.mockResolvedValue({ text: JSON.stringify(validIntent) });
  expect(await interpretEvent(config, 'Open Sunday at Hall', choices)).toEqual(validIntent);
  expect(GoogleGenAI).toHaveBeenCalledWith(
    expect.objectContaining({
      vertexai: false,
      httpOptions: expect.objectContaining({ timeout: 45000, retryOptions: { attempts: 1 } }),
    }),
  );
  const request = aiGenerate.mock.calls[0][0];

  expect(request.config?.tools).toBeUndefined();
  expect(JSON.stringify(request)).not.toContain(config.apiKey);
  expect(request.model).toBe('gemini-3.5-flash-lite');
  expect(request.config?.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  expect(request.config?.temperature).toBeUndefined();
  expect(request.config?.responseJsonSchema).toEqual(
    expect.objectContaining({ required: expect.arrayContaining(['eventPatch']) }),
  );
});

it.each([400, 401, 403, 404])(
  'sanitises non-retryable configuration failures (%s) without retrying',
  async (status) => {
    aiGenerate.mockRejectedValue({ status, message: 'Private key and provider response' });
    await expect(interpretEvent(config, 'Request', choices)).rejects.toThrow('ai_configuration');
    expect(aiGenerate).toHaveBeenCalledTimes(1);
  },
);

it.each([
  [429, 'RESOURCE_EXHAUSTED: rate limit', 'ai_rate_limited'],
  [500, 'Private key and provider response', 'ai_unavailable'],
  [503, 'UNAVAILABLE: overloaded', 'ai_unavailable'],
] as const)(
  'retries transient %s failures with exponential backoff and sanitises final error as %s',
  async (status, message, expectedCode) => {
    const delays: number[] = [];

    aiGenerate.mockRejectedValue({ status, message });
    await expect(
      interpretEvent(config, 'Request', choices, {
        retryDelaysMs: [1200, 2500, 4500],
        sleep: async (ms) => {
          delays.push(ms);
        },
        jitterFactor: () => 0.4,
      }),
    ).rejects.toThrow(expectedCode);

    expect(aiGenerate).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([1320, 2750, 4950]);
  },
);

it('recovers transparently when a burst 429/503 succeeds on retry', async () => {
  const delays: number[] = [];

  aiGenerate
    .mockRejectedValueOnce({ status: 429, message: 'RESOURCE_EXHAUSTED' })
    .mockRejectedValueOnce({ status: 503, message: 'UNAVAILABLE' })
    .mockResolvedValueOnce({ text: JSON.stringify(validIntent) });

  const result = await interpretEvent(config, 'Open Sunday at Hall', choices, {
    retryDelaysMs: [1200, 2500, 4500],
    sleep: async (ms) => {
      delays.push(ms);
    },
    jitterFactor: () => 0,
  });

  expect(result).toEqual(validIntent);
  expect(aiGenerate).toHaveBeenCalledTimes(3);
  expect(delays).toEqual([1200, 2500]);
});

it('rejects malformed output and model-supplied credentials or actions', async () => {
  aiGenerate.mockResolvedValue({ text: '{"action":"shell","command":"delete database"}' });
  await expect(interpretEvent(config, 'Request', choices)).rejects.toThrow('ai_invalid_response');
});

it('bounds in-flight AI requests and releases capacity after failures', async () => {
  let release!: () => void;

  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });

  aiGenerate.mockImplementation(async () => {
    await pending;
    throw new Error('Synthetic provider failure');
  });

  const noRetry = { retryDelaysMs: [] as const };

  const requests = Array.from({ length: 4 }, () =>
    interpretEvent(config, 'Request', choices, noRetry).catch((error: unknown) => error),
  );

  try {
    const overflow = interpretEvent(config, 'Request', choices, noRetry).catch(
      (error: unknown) => error,
    );

    await Promise.resolve();
    expect(aiGenerate).toHaveBeenCalledTimes(4);
    await expect(overflow).resolves.toMatchObject({ message: 'ai_unavailable' });
  } finally {
    release();
    await Promise.all(requests);
  }

  await expect(interpretEvent(config, 'Request', choices, noRetry)).rejects.toThrow(
    'ai_unavailable',
  );
  expect(aiGenerate).toHaveBeenCalledTimes(5);
});
