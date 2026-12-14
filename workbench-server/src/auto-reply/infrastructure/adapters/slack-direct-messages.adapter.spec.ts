import { SlackApiClient } from '@core/slack/slack-api.client';
import { SlackDirectMessagesAdapter } from './slack-direct-messages.adapter';

const ME = 'UME';
const OSCAR = 'UOSCAR';

function build(history: unknown[] = []) {
  const calls: [string, Record<string, string>][] = [];
  const slack = {
    isEnabled: () => true,
    call: jest.fn((method: string, params: Record<string, string>) => {
      calls.push([method, params]);
      if (method === 'auth.test') return Promise.resolve({ user_id: ME });
      if (method === 'conversations.open') {
        return Promise.resolve({ channel: { id: 'D1' } });
      }
      return Promise.resolve({ messages: history });
    }),
  } as unknown as SlackApiClient;
  const paramsOf = (method: string) =>
    calls.filter(([name]) => name === method).map(([, params]) => params);
  return { adapter: new SlackDirectMessagesAdapter(slack), paramsOf };
}

describe('SlackDirectMessagesAdapter', () => {
  it('reads what was written after a message, oldest first', async () => {
    const { adapter, paramsOf } = build([
      { ts: '103.000000', user: OSCAR, text: 'oe' },
      { ts: '102.000000', user: ME, text: 'dime' },
      { ts: '100.000000', user: OSCAR, text: 'el último visto' },
      { ts: '90.000000', user: OSCAR, text: 'muy viejo' },
    ]);

    expect(await adapter.since(OSCAR, '100.000000')).toEqual([
      { ts: '102.000000', from: 'me', text: 'dime', system: false },
      { ts: '103.000000', from: 'contact', text: 'oe', system: false },
    ]);
    expect(paramsOf('conversations.history')).toEqual([
      { channel: 'D1', oldest: '100.000000', limit: '100' },
    ]);
  });

  it('tells apart system messages, other authors and messages without text', async () => {
    const { adapter, paramsOf } = build([
      { ts: '101.000000', user: OSCAR, subtype: 'channel_join', text: 'x' },
      { ts: '102.000000', user: 'UBOT', text: 'aviso' },
      { ts: '103.000000', user: OSCAR },
    ]);

    expect(await adapter.latest(OSCAR, 15)).toEqual([
      { ts: '101.000000', from: 'contact', text: 'x', system: true },
      { ts: '102.000000', from: 'other', text: 'aviso', system: false },
      { ts: '103.000000', from: 'contact', text: '', system: false },
    ]);
    expect(paramsOf('conversations.history')).toEqual([
      { channel: 'D1', limit: '15' },
    ]);
  });

  it('asks for the channel and for who the user is only once', async () => {
    const { adapter, paramsOf } = build([
      { ts: '101.000000', user: OSCAR, text: 'hola' },
    ]);

    await adapter.latest(OSCAR, 15);
    await adapter.latest(OSCAR, 15);

    expect(paramsOf('conversations.open')).toEqual([{ users: OSCAR }]);
    expect(paramsOf('auth.test')).toHaveLength(1);
  });

  it('sends to the conversation with the contact', async () => {
    const { adapter, paramsOf } = build();

    await adapter.send(OSCAR, 'ya voy');

    expect(paramsOf('chat.postMessage')).toEqual([
      { channel: 'D1', text: 'ya voy', unfurl_links: 'false' },
    ]);
  });
});
