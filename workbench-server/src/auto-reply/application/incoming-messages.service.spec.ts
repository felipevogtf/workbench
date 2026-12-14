import { AutoReplySettings } from '@auto-reply/domain/auto-reply-settings';
import { AutoReplySettingsRepositoryPort } from '@auto-reply/domain/ports/auto-reply-settings-repository.port';
import {
  DirectMessage,
  DirectMessagesPort,
} from '@auto-reply/domain/ports/direct-messages.port';
import { IncomingMessagesService } from './incoming-messages.service';

const OSCAR = 'UOSCAR';

function dm(
  ts: string,
  from: DirectMessage['from'],
  text: string,
  system = false,
): DirectMessage {
  return { ts, from, text, system };
}

function build(options: {
  history: DirectMessage[];
  enabled?: boolean;
  lastSeenTs?: string | null;
}) {
  let settings = AutoReplySettings.defaults();
  settings.update({
    enabled: true,
    contacts: [{ userId: OSCAR, name: 'Oscar' }],
  });
  if (options.lastSeenTs !== null) {
    settings.markSeen(OSCAR, options.lastSeenTs ?? '100.000000');
  }

  const conversations = {
    isEnabled: () => options.enabled ?? true,
    channelOf: jest.fn(() => Promise.resolve('D1')),
    since: jest.fn(() => Promise.resolve(options.history)),
    latest: jest.fn(() => Promise.resolve(options.history)),
    send: jest.fn(() => Promise.resolve()),
  } satisfies DirectMessagesPort;
  const repository: AutoReplySettingsRepositoryPort = {
    get: () => Promise.resolve(settings),
    save: (next) => {
      settings = next;
      return Promise.resolve(next);
    },
  };
  const service = new IncomingMessagesService(conversations, repository);
  return { service, conversations, settings: () => settings };
}

describe('IncomingMessagesService', () => {
  it('returns what the contact wrote since the last look, oldest first', async () => {
    const { service, conversations } = build({
      history: [
        dm('102.000000', 'contact', 'felipin'),
        dm('103.000000', 'contact', 'oe'),
      ],
    });

    const found = await service.check();

    expect(found.map((message) => message.text)).toEqual(['felipin', 'oe']);
    expect(conversations.since).toHaveBeenCalledWith(OSCAR, '100.000000');
  });

  it('remembers the newest message so it is not returned twice', async () => {
    const { service, settings } = build({
      history: [dm('102.000000', 'contact', 'hola')],
    });

    await service.check();

    expect(settings().contacts[0].lastSeenTs).toBe('102.000000');
  });

  it('marks as answered what the user already replied to', async () => {
    const { service } = build({
      history: [
        dm('101.000000', 'contact', 'revisa esto'),
        dm('102.000000', 'me', 'ya voy'),
        dm('103.000000', 'contact', 'gracias'),
      ],
    });

    const found = await service.check();

    expect(found.map((m) => [m.text, m.repliedByMe])).toEqual([
      ['revisa esto', true],
      ['gracias', false],
    ]);
  });

  it('ignores system messages and empty ones', async () => {
    const { service } = build({
      history: [
        dm('101.000000', 'contact', 'x', true),
        dm('102.000000', 'contact', '   '),
      ],
    });

    expect(await service.check()).toEqual([]);
  });

  it('only marks "from now" the first time, without reading old messages', async () => {
    const { service, conversations, settings } = build({
      history: [dm('5.000000', 'contact', 'de hace tiempo')],
      lastSeenTs: null,
    });

    expect(await service.check()).toEqual([]);

    expect(conversations.since).not.toHaveBeenCalled();
    expect(Number(settings().contacts[0].lastSeenTs)).toBeGreaterThan(1e9);
  });

  it('keeps the latest findings in the inbox, newest first', async () => {
    const { service } = build({
      history: [
        dm('101.000000', 'contact', 'uno'),
        dm('102.000000', 'contact', 'dos'),
      ],
    });

    await service.check();

    expect(service.inbox().map((message) => message.text)).toEqual([
      'dos',
      'uno',
    ]);
  });

  it('fails clearly without a Slack session', async () => {
    const { service } = build({ history: [], enabled: false });

    await expect(service.check()).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('shares one pass when asked twice at the same time', async () => {
    const { service, conversations } = build({ history: [] });

    await Promise.all([service.check(), service.check()]);

    expect(conversations.since).toHaveBeenCalledTimes(1);
  });

  it('gives the conversation as context, without system messages nor empty ones', async () => {
    const { service, conversations } = build({
      history: [
        dm('101.000000', 'me', 'ya esta'),
        dm('102.000000', 'contact', 'x', true),
        dm('103.000000', 'contact', ' '),
        dm('104.000000', 'contact', 'oe'),
      ],
    });

    expect(await service.conversationWith(OSCAR, 15)).toEqual([
      { ts: '101.000000', fromMe: true, text: 'ya esta' },
      { ts: '104.000000', fromMe: false, text: 'oe' },
    ]);
    expect(conversations.latest).toHaveBeenCalledWith(OSCAR, 15);
  });
});
