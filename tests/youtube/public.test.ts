import { describe, expect, it } from 'vitest';

import { YouTubeClient, type YouTubeDataApi } from '../../src/youtube/client.js';
import { PublicService } from '../../src/youtube/public.js';
import type { AppConfig } from '../../src/types.js';
import { testYouTubeApi } from '../helpers/youtube-api.js';

function config(): AppConfig {
  return {
    apiKey: 'test-api-key',
    stateDir: '/tmp/youtube-mcp-tests',
    diagnostics: () => 'safe diagnostics',
  };
}

function api(overrides: Partial<YouTubeDataApi> = {}): YouTubeDataApi {
  return testYouTubeApi(overrides);
}

describe('PublicService', () => {
  it('returns compact search summaries and records quota context', async () => {
    const requests: Record<string, unknown>[] = [];
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () =>
          api({
            search: {
              list: async (request) => {
                requests.push(request);
                return {
                  data: {
                    items: [
                      {
                        id: { videoId: 'abc' },
                        snippet: {
                          title: 'Pad Thai',
                          channelId: 'channel-1',
                          description: 'Detailed account-secret must not leak',
                          publishedAt: '2026-08-17T00:00:00Z',
                        },
                      },
                    ],
                  },
                };
              },
            },
          }),
      }),
      { fetchTranscript: async () => [] },
    );

    await expect(service.search({ query: 'thai food', maxResults: 2 })).resolves.toEqual({
      items: [
        {
          id: 'abc',
          title: 'Pad Thai',
          channelId: 'channel-1',
          description: 'Detailed account-secret must not leak',
          publishedAt: '2026-08-17T00:00:00Z',
        },
      ],
      context: { quotaUnits: 100, source: 'youtube_data_api' },
    });
    expect(requests).toEqual([{
      part: 'snippet',
      fields: 'nextPageToken,items(id/videoId,snippet(title,channelId,description,publishedAt))',
      q: 'thai food',
      maxResults: 2,
      type: 'video',
    }]);
  });

  it('labels an unavailable transcript as best-effort instead of failing public metadata', async () => {
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () => api(),
      }),
      { fetchTranscript: async () => Promise.reject(new Error('provider account-secret')) },
    );

    await expect(service.getTranscript({ videoId: 'abc' })).resolves.toEqual({
      available: false,
      source: 'best_effort',
    });
  });

  it('requests the English transcript by default and reports its language', async () => {
    const calls: unknown[][] = [];
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      {
        fetchTranscript: async (...args: unknown[]) => {
          calls.push(args);
          return [{ text: ' Hello ', lang: 'en' }, { text: 'world', lang: 'en' }];
        },
      },
    );

    const result = await service.getTranscript({ videoId: 'abc' });
    expect(calls).toEqual([['abc', { lang: 'en' }]]);
    expect(result).toEqual({
      available: true,
      source: 'best_effort',
      text: 'Hello world',
      lang: 'en',
    });
  });

  it('passes a requested transcript language to the fetcher', async () => {
    const calls: unknown[][] = [];
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      {
        fetchTranscript: async (...args: unknown[]) => {
          calls.push(args);
          return [{ text: 'Hola', lang: 'es' }];
        },
      },
    );

    await expect(service.getTranscript({ videoId: 'abc', lang: 'es' })).resolves.toEqual({
      available: true,
      source: 'best_effort',
      text: 'Hola',
      lang: 'es',
    });
    expect(calls).toEqual([['abc', { lang: 'es' }]]);
  });

  it('falls back to the default track and flags the other language when the requested one is missing', async () => {
    const calls: unknown[][] = [];
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      {
        fetchTranscript: async (...args: unknown[]) => {
          calls.push(args);
          if (args[1] !== undefined) {
            throw new Error('No transcripts are available in en this video (abc). Available languages: ar');
          }
          return [{ text: 'مرحبا', lang: 'ar' }];
        },
      },
    );

    await expect(service.getTranscript({ videoId: 'abc' })).resolves.toEqual({
      available: true,
      source: 'best_effort',
      text: 'مرحبا',
      lang: 'ar',
      fallback: true,
    });
    expect(calls).toEqual([['abc', { lang: 'en' }], ['abc']]);
  });

  it('flags a transcript whose language differs from the requested one', async () => {
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      { fetchTranscript: async () => [{ text: '你好', lang: 'zh-Hans' }] },
    );

    await expect(service.getTranscript({ videoId: 'abc' })).resolves.toEqual({
      available: true,
      source: 'best_effort',
      text: '你好',
      lang: 'zh-Hans',
      fallback: true,
    });
  });

  it('treats a regional track of the requested language as a match', async () => {
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      { fetchTranscript: async () => [{ text: 'Hello', lang: 'en-GB' }] },
    );

    await expect(service.getTranscript({ videoId: 'abc' })).resolves.toEqual({
      available: true,
      source: 'best_effort',
      text: 'Hello',
      lang: 'en-GB',
    });
  });

  it('reports unavailable when neither the requested nor the default track exists', async () => {
    const calls: unknown[][] = [];
    const service = new PublicService(
      new YouTubeClient(config(), { createAuthorizedApi: () => api(), createPublicApi: () => api() }),
      {
        fetchTranscript: async (...args: unknown[]) => {
          calls.push(args);
          throw new Error('Transcript is disabled on this video');
        },
      },
    );

    await expect(service.getTranscript({ videoId: 'abc' })).resolves.toEqual({
      available: false,
      source: 'best_effort',
    });
    expect(calls).toEqual([['abc', { lang: 'en' }], ['abc']]);
  });

  it('returns a compact video record with video quota context', async () => {
    const requests: Record<string, unknown>[] = [];
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () =>
          api({
            videos: {
              list: async (request) => {
                requests.push(request);
                return { data: { items: [{ id: 'abc', snippet: { title: 'Pad Thai', channelId: 'channel-1' } }] } };
              },
            },
          }),
      }),
      { fetchTranscript: async () => [] },
    );

    await expect(service.getVideo({ videoId: 'abc' })).resolves.toEqual({
      items: [{ id: 'abc', title: 'Pad Thai', channelId: 'channel-1' }],
      context: { quotaUnits: 1, source: 'youtube_data_api' },
    });
    expect(requests).toEqual([{
      part: 'snippet',
      fields: 'items(id,snippet(title,channelId,description,publishedAt))',
      id: 'abc',
    }]);
  });

  it('returns a compact channel record with channel quota context', async () => {
    const requests: Record<string, unknown>[] = [];
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () =>
          api({
            channels: {
              list: async (request) => {
                requests.push(request);
                return { data: { items: [{ id: 'channel-1', snippet: { title: 'Thai Food Channel', description: 'Recipes' } }] } };
              },
            },
          }),
      }),
      { fetchTranscript: async () => [] },
    );

    await expect(service.getChannel({ channelId: 'channel-1' })).resolves.toEqual({
      items: [{ id: 'channel-1', title: 'Thai Food Channel', description: 'Recipes' }],
      context: { quotaUnits: 1, source: 'youtube_data_api' },
    });
    expect(requests).toEqual([{
      part: 'snippet',
      fields: 'items(id,snippet(title,description))',
      id: 'channel-1',
    }]);
  });

  it('returns compact top-level comments with comment quota context', async () => {
    const requests: Record<string, unknown>[] = [];
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () =>
          api({
            commentThreads: {
              list: async (request) => {
                requests.push(request);
                return {
                  data: {
                    items: [
                      {
                        id: 'comment-1',
                        snippet: {
                          topLevelComment: {
                            snippet: { authorDisplayName: 'Somchai', textDisplay: 'Looks delicious' },
                          },
                        },
                      },
                    ],
                  },
                };
              },
            },
          }),
      }),
      { fetchTranscript: async () => [] },
    );

    await expect(service.getComments({ videoId: 'abc', maxResults: 1 })).resolves.toEqual({
      items: [{ id: 'comment-1', author: 'Somchai', text: 'Looks delicious' }],
      context: { quotaUnits: 1, source: 'youtube_data_api' },
    });
    expect(requests).toEqual([{
      part: 'snippet',
      fields: 'items(id,snippet/topLevelComment/snippet(authorDisplayName,textDisplay,publishedAt))',
      videoId: 'abc',
      maxResults: 1,
      textFormat: 'plainText',
    }]);
  });

  it('returns a safe quota error when the Google boundary reports quota exhaustion', async () => {
    const service = new PublicService(
      new YouTubeClient(config(), {
        createAuthorizedApi: () => api(),
        createPublicApi: () =>
          api({
            search: {
              list: async () => Promise.reject({ response: { data: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } } } }),
            },
          }),
      }),
      { fetchTranscript: async () => [] },
    );

    await expect(service.search({ query: 'thai food' })).rejects.toMatchObject({
      code: 'quota_exhausted',
      retryable: false,
    });
  });
});
