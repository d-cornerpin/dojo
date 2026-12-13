
const CHANNEL_WORDS: Record<string, string> = {
  dashboard: 'the dashboard', imessage: 'iMessage', sms: 'SMS', teams: 'Teams', email: 'email', voice: 'voice', phone: 'phone',
};

/** The owner's word for a channel, or undefined when none is known. */
export const channelWord = (channel: string): string | undefined => CHANNEL_WORDS[channel];

/** The owner's bare label gains " via <Channel>"; done here, not in `conversationLabel` (stored text). */
export function withChannel(label: string, channel: string): string {
  if (label.endsWith(`(${channel})`)) return label;
  return `${label} via ${channelWord(channel) ?? channel}`;
}

