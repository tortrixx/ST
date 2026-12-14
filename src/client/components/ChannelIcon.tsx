import type { ChannelId } from '@/domain/types';

export interface ChannelIconProps {
  id: ChannelId;
  size?: number;
}

/**
 * High-contrast monochrome brand silhouettes for all 11 supported notification adapters.
 * Uses filled currentColor geometry with evenodd cutouts for crisp visibility in Dark & Light modes.
 */
export function ChannelIcon({ id, size = 18 }: ChannelIconProps) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'currentColor',
    'aria-hidden': true as const,
  };

  switch (id) {
    case 'telegram':
      // Classic Telegram paper plane silhouette
      return (
        <svg {...common}>
          <path d="M21.44 3.63a1.4 1.4 0 0 0-1.45-.19L2.5 10.65a1.25 1.25 0 0 0 .08 2.34l4.46 1.47 1.72 5.45a1.1 1.1 0 0 0 1.88.43l2.49-2.55 4.41 3.24a1.35 1.35 0 0 0 2.13-.83l2.6-15.16a1.4 1.4 0 0 0-.83-1.41Zm-3.68 3.74-8.35 7.45a.7.7 0 0 0-.22.42l-.32 2.48-.98-3.1a.6.6 0 0 1 .27-.7l9.28-6.93c.35-.26.74.11.32.38Z" />
        </svg>
      );

    case 'bark':
      // iOS Bark notification bell with live badge & acoustic waves
      return (
        <svg {...common}>
          <path d="M10.5 3.5a1.5 1.5 0 0 1 3 0v.23a6 6 0 0 1 4.5 5.8v3.67l1.36 2.04A1.2 1.2 0 0 1 18.36 17H5.64a1.2 1.2 0 0 1-1-1.86L6 13.2V9.53a6 6 0 0 1 4.5-5.8V3.5Zm-.7 15h4.4a2.3 2.3 0 0 1-4.4 0Z" />
          <circle cx="17.8" cy="5.8" r="2.2" />
          <path
            d="M19.8 10.8a.9.9 0 0 1 1.27-.02 5.8 5.8 0 0 1 0 8.15.9.9 0 0 1-1.29-1.26 4 4 0 0 0 0-5.61.9.9 0 0 1 .02-1.26Z"
            opacity="0.72"
          />
        </svg>
      );

    case 'notifyx':
      // NotifyX bold rounded emblem with lightning/X cutout
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M6.5 3h11A3.5 3.5 0 0 1 21 6.5v11a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 3 17.5v-11A3.5 3.5 0 0 1 6.5 3Zm1.6 4.6a1 1 0 0 0-1.42 1.42L9.66 12l-2.98 2.98a1 1 0 1 0 1.42 1.42l2.98-2.98 2.98 2.98a1 1 0 1 0 1.42-1.42L12.5 12l2.98-2.98a1 1 0 0 0-1.42-1.42l-2.98 2.98L8.1 7.6Zm8.55-.85a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Z"
          />
        </svg>
      );

    case 'webhook':
      // Standard interlocking 3-node Webhook emblem
      return (
        <svg {...common}>
          <path d="M12.02 3a4.2 4.2 0 0 0-3.78 6.02l-2.46 4.26a4.2 4.2 0 1 0 5.36 5.45l-1.56-1.08a2.2 2.2 0 1 1-2.08-3.07 2.2 2.2 0 0 1 1.43.53l3.18-5.5A4.2 4.2 0 1 0 12.02 3Zm0 2.2a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm4.85 9.2a4.2 4.2 0 0 0-2.85 1.12H9.3a1 1 0 1 0 0 2h4.24a4.2 4.2 0 1 0 3.33-3.12Zm-.02 2.2a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z" />
        </svg>
      );

    case 'wecom':
      // WeCom (企业微信) dual overlapping chat bubbles with eye cutouts
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M10.2 3.5c-4.3 0-7.7 2.86-7.7 6.4 0 2.02 1.12 3.82 2.88 5l-.73 2.52a.6.6 0 0 0 .85.7l2.98-1.53c.55.11 1.13.18 1.72.18.08 0 .15 0 .23-.01a5.95 5.95 0 0 1-.23-1.66c0-3.37 3.04-6.1 6.8-6.1.33 0 .66.02.98.07-.36-3.13-3.6-5.57-7.78-5.57Zm-2.5 5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm4.6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
          />
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M17 10.3c-3.15 0-5.7 2.13-5.7 4.75S13.85 19.8 17 19.8c.6 0 1.18-.08 1.72-.22l2.13 1.13a.5.5 0 0 0 .71-.58l-.52-1.8c1.02-.88 1.66-2.02 1.66-3.28 0-2.62-2.55-4.75-5.7-4.75Zm-1.9 3.6a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Zm3.8 0a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Z"
          />
        </svg>
      );

    case 'resend':
      // Resend bold rounded square + architectural R mark
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M5.5 3.5h13a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM8 7.5v9h2.2v-3.3h1.68l2.57 3.3h2.7l-2.9-3.66a3.05 3.05 0 0 0-1.3-5.34H8Zm2.2 1.9v2h2.35a1 1 0 0 0 0-2H10.2Z"
          />
        </svg>
      );

    case 'gotify':
      // Gotify broadcast beacon + gopher bell silhouette
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.8a1.4 1.4 0 0 1 1.4 1.4v.65a5.6 5.6 0 0 1 4.1 5.4v3.4l1.72 1.73a.9.9 0 0 1-.64 1.54H5.42a.9.9 0 0 1-.64-1.54L6.5 13.65v-3.4a5.6 5.6 0 0 1 4.1-5.4V4.2A1.4 1.4 0 0 1 12 2.8Zm-2.4 7.7a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm4.8 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2ZM9.2 18.2h5.6a2.8 2.8 0 0 1-5.6 0Z"
          />
        </svg>
      );

    case 'serverchan':
      // ServerChan (Server酱) dual server rack with cutout lightning pulse
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M5.5 3.5h13A2.5 2.5 0 0 1 21 6v3.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2.5 2.5 0 0 1 2.5-2.5Zm1.75 3a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm3.25.25a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-6.5ZM5 12.5h14a2 2 0 0 1 2 2V18a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18v-3.5a2 2 0 0 1 2-2Zm2.25 3a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm7.45-1.15-2.1 2.4h1.7l-.7 2.2 2.4-2.6h-1.65l.35-2Z"
          />
        </svg>
      );

    case 'pushplus':
      // PushPlus bold push bubble with crisp cutout + sign
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M6.5 3.5h11A3.5 3.5 0 0 1 21 7v8.5a3.5 3.5 0 0 1-3.5 3.5H10l-4.2 2.9a.7.7 0 0 1-1.1-.58V19A3.5 3.5 0 0 1 3 15.5V7a3.5 3.5 0 0 1 3.5-3.5Zm4.5 4.25v2.5H8.5a1 1 0 1 0 0 2H11v2.5a1 1 0 1 0 2 0v-2.5h2.5a1 1 0 1 0 0-2H13v-2.5a1 1 0 1 0-2 0Z"
          />
        </svg>
      );

    case 'ntfy':
      // Official ntfy.sh speech bubble with crisp cutout >_ terminal prompt
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M5.5 3.5h13A2.5 2.5 0 0 1 21 6v10a2.5 2.5 0 0 1-2.5 2.5H8.9l-4.2 3.1a.65.65 0 0 1-1.04-.52V18.3A2.5 2.5 0 0 1 3 16V6a2.5 2.5 0 0 1 2.5-2.5Zm2.25 5.2a.85.85 0 0 0-.55 1.5l2.22 1.3-2.22 1.3a.85.85 0 1 0 .86 1.47l3.3-1.93a.95.95 0 0 0 0-1.64L8.06 8.77a.85.85 0 0 0-.31-.07Zm5.05 4.65a.85.85 0 0 0 0 1.7h3.7a.85.85 0 0 0 0-1.7h-3.7Z"
          />
        </svg>
      );

    case 'wpush':
      // WPush bold badge with cutout geometric W waveform
      return (
        <svg {...common}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M6.5 3.5h11A3.5 3.5 0 0 1 21 7v10a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 3 17V7a3.5 3.5 0 0 1 3.5-3.5Zm.6 5.2a1 1 0 0 0-.94 1.33l2.3 6.5a1 1 0 0 0 1.84.1l1.7-3.4 1.7 3.4a1 1 0 0 0 1.84-.1l2.3-6.5a1 1 0 1 0-1.88-.66L14.5 13.5l-1.6-3.2a1 1 0 0 0-1.8 0l-1.6 3.2-1.46-4.13a1 1 0 0 0-.94-.67Z"
          />
        </svg>
      );
  }
}
