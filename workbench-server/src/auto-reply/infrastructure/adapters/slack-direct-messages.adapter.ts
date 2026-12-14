import { Injectable } from '@nestjs/common';
import { SlackApiClient } from '@core/slack/slack-api.client';
import {
  DirectMessage,
  DirectMessagesPort,
} from '@auto-reply/domain/ports/direct-messages.port';

const HISTORY_PAGE = '100';

interface SlackMessage {
  ts: string;
  user?: string;
  text?: string;
  subtype?: string;
}

/** Las conversaciones directas, leídas y escritas con la sesión de Slack del usuario. */
@Injectable()
export class SlackDirectMessagesAdapter implements DirectMessagesPort {
  private selfId: string | null = null;
  private readonly channels = new Map<string, string>();

  constructor(private readonly slack: SlackApiClient) {}

  isEnabled(): boolean {
    return this.slack.isEnabled();
  }

  async channelOf(userId: string): Promise<string> {
    const known = this.channels.get(userId);
    if (known) return known;
    const opened = await this.slack.call('conversations.open', {
      users: userId,
    });
    const id = (opened.channel as { id: string }).id;
    this.channels.set(userId, id);
    return id;
  }

  async since(userId: string, since: string): Promise<DirectMessage[]> {
    const messages = await this.history(userId, {
      oldest: since,
      limit: HISTORY_PAGE,
    });
    return messages.filter((message) => Number(message.ts) > Number(since));
  }

  latest(userId: string, limit: number): Promise<DirectMessage[]> {
    return this.history(userId, { limit: String(limit) });
  }

  async send(userId: string, text: string): Promise<void> {
    await this.slack.call('chat.postMessage', {
      channel: await this.channelOf(userId),
      text,
      unfurl_links: 'false',
    });
  }

  private async history(
    userId: string,
    params: Record<string, string>,
  ): Promise<DirectMessage[]> {
    const out = await this.slack.call('conversations.history', {
      channel: await this.channelOf(userId),
      ...params,
    });
    const messages = (out.messages as SlackMessage[] | undefined) ?? [];
    if (messages.length === 0) return [];

    const me = await this.myId();
    return messages
      .map((message): DirectMessage => ({
        ts: message.ts,
        from:
          message.user === me
            ? 'me'
            : message.user === userId
              ? 'contact'
              : 'other',
        text: message.text ?? '',
        system: Boolean(message.subtype),
      }))
      .sort((a, b) => Number(a.ts) - Number(b.ts));
  }

  private async myId(): Promise<string> {
    this.selfId ??= (await this.slack.call('auth.test', {})).user_id as string;
    return this.selfId;
  }
}
