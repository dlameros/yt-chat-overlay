const EventEmitter = require('events');

let InnertubeLib = null;

async function getInnertube() {
  if (!InnertubeLib) {
    InnertubeLib = await import('youtubei.js');
  }
  return InnertubeLib;
}

function extractVideoIdFromUrl(input) {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  // Raw 11-char YouTube video ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const normalized = trimmed.startsWith('http') ? trimmed : `https://${trimmed}`;
    const url = new URL(normalized);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }

    if (host.endsWith('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

      const parts = url.pathname.split('/').filter(Boolean);
      const liveIdx = parts.indexOf('live');
      if (liveIdx !== -1 && parts[liveIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[liveIdx + 1])) {
        return parts[liveIdx + 1];
      }

      const embedIdx = parts.indexOf('embed');
      if (embedIdx !== -1 && parts[embedIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[embedIdx + 1])) {
        return parts[embedIdx + 1];
      }
    }
  } catch {
    // Not a URL, might be a handle
  }

  return null;
}

function pickLargestUrl(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return null;
  let best = thumbnails[0];
  for (const t of thumbnails) {
    if ((t.width || 0) >= (best.width || 0)) {
      best = t;
    }
  }
  return best.url || null;
}

function intToCssColor(val) {
  if (typeof val !== 'number') return null;
  const unsigned = val >>> 0;
  const r = (unsigned >> 16) & 0xff;
  const g = (unsigned >> 8) & 0xff;
  const b = unsigned & 0xff;
  const a = ((unsigned >> 24) & 0xff) / 255;
  if (a === 0) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

function parseMessageRuns(messageNode) {
  const parts = [];
  if (!messageNode) return parts;

  const runs = Array.isArray(messageNode.runs) ? messageNode.runs : null;
  if (runs && runs.length > 0) {
    for (const run of runs) {
      if (run.emoji) {
        const emoji = run.emoji;
        const url =
          pickLargestUrl(emoji.image) ||
          pickLargestUrl(emoji.thumbnails) ||
          (emoji.image?.[0]?.url ?? null);
        const shortcut =
          (Array.isArray(emoji.shortcuts) && emoji.shortcuts[0]) ||
          emoji.emoji_id ||
          '';
        if (url) {
          parts.push({
            kind: 'emoji',
            url,
            alt: shortcut,
            isCustom: Boolean(emoji.is_custom)
          });
        } else if (shortcut) {
          parts.push({ kind: 'text', text: shortcut });
        }
      } else if (typeof run.text === 'string' && run.text.length > 0) {
        parts.push({ kind: 'text', text: run.text });
      }
    }
    return parts;
  }

  const fallback = typeof messageNode.toString === 'function' ? messageNode.toString() : String(messageNode);
  if (fallback && fallback !== 'N/A') {
    parts.push({ kind: 'text', text: fallback });
  }
  return parts;
}

function parseAuthor(author) {
  if (!author) {
    return {
      name: 'Зритель',
      avatar: null,
      isOwner: false,
      isModerator: false,
      isMember: false,
      isVerified: false,
      badges: []
    };
  }

  const name =
    typeof author.name === 'string'
      ? author.name
      : author.name?.toString?.() || 'Зритель';

  const avatar = pickLargestUrl(author.thumbnails) || null;
  const rawBadges = Array.isArray(author.badges) ? author.badges : [];

  let isOwner = Boolean(author.is_owner);
  let isModerator = Boolean(author.is_moderator);
  let isMember = Boolean(author.is_member);
  let isVerified = Boolean(author.is_verified);

  const badges = [];
  for (const b of rawBadges) {
    const tooltip = (b.tooltip || '').toLowerCase();
    const iconType = (b.icon_type || '').toUpperCase();
    if (tooltip.includes('owner') || tooltip.includes('владелец') || iconType === 'OWNER') {
      isOwner = true;
    } else if (tooltip.includes('moderator') || tooltip.includes('модератор') || iconType === 'MODERATOR') {
      isModerator = true;
    } else if (tooltip.includes('member') || tooltip.includes('спонсор') || b.custom_thumbnail?.length) {
      isMember = true;
    } else if (tooltip.includes('verified') || tooltip.includes('подтвержд') || iconType === 'VERIFIED' || iconType === 'CHECK_CIRCLE_FILLED') {
      isVerified = true;
    }

    const iconUrl = pickLargestUrl(b.custom_thumbnail);
    if (iconUrl) {
      badges.push({ label: b.tooltip || '', iconUrl });
    } else if (iconType === 'OWNER') {
      badges.push({ label: b.tooltip || 'Владелец', role: 'owner' });
    } else if (iconType === 'MODERATOR') {
      badges.push({ label: b.tooltip || 'Модератор', role: 'moderator' });
    } else if (iconType === 'VERIFIED' || iconType === 'CHECK_CIRCLE_FILLED') {
      badges.push({ label: b.tooltip || 'Подтверждён', role: 'verified' });
    }
  }

  return { name, avatar, isOwner, isModerator, isMember, isVerified, badges };
}

class YouTubeChatReader extends EventEmitter {
  constructor() {
    super();
    this.liveChat = null;
    this.seenIds = new Set();
    this.seenQueue = [];
    this.connecting = false;
    this.currentInput = null;
    this.connectedTitle = null;
    this.connectedVideoId = null;
    this.status = { state: 'idle', text: 'Не подключено' };
  }

  setStatus(state, text, extra = {}) {
    this.status = { state, text, ...extra };
    this.emit('status', this.status);
  }

  rememberId(id) {
    if (!id) return true;
    if (this.seenIds.has(id)) return false;
    this.seenIds.add(id);
    this.seenQueue.push(id);
    if (this.seenQueue.length > 600) {
      const oldest = this.seenQueue.shift();
      this.seenIds.delete(oldest);
    }
    return true;
  }

  async resolveVideoId(innertube, rawInput) {
    const directId = extractVideoIdFromUrl(rawInput);
    if (directId) return directId;

    const trimmed = rawInput.trim();
    const channelUrl = trimmed.startsWith('http')
      ? trimmed
      : trimmed.startsWith('@')
        ? `https://www.youtube.com/${trimmed}/live`
        : `https://www.youtube.com/@${trimmed}/live`;

    try {
      const resolved = await innertube.resolveURL(channelUrl);
      const vid =
        resolved?.payload?.videoId ||
        resolved?.endpoint?.payload?.videoId;
      if (vid && /^[a-zA-Z0-9_-]{11}$/.test(vid)) return vid;
    } catch {
      // Fallback: fetch HTML of /live page directly
    }

    try {
      const livePageUrl = channelUrl.endsWith('/live')
        ? channelUrl
        : `${channelUrl.replace(/\/+$/, '')}/live`;
      const res = await fetch(livePageUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8'
        },
        redirect: 'follow'
      });
      if (res.url) {
        const fromRedirect = extractVideoIdFromUrl(res.url);
        if (fromRedirect) return fromRedirect;
      }
      const html = await res.text();
      const canonical = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})"/);
      if (canonical) return canonical[1];
      const videoIdMatch = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (videoIdMatch && html.includes('"isLiveNow":true')) return videoIdMatch[1];
    } catch {
      // Ignore
    }

    return null;
  }

  async connect(rawInput) {
    const input = (rawInput || '').trim();
    if (!input) {
      this.setStatus('error', 'Укажите ссылку на стрим, ID видео или @канал');
      return;
    }

    this.disconnect(true);
    this.connecting = true;
    this.currentInput = input;
    this.seenIds.clear();
    this.seenQueue = [];
    this.setStatus('connecting', 'Подключение к YouTube...');

    try {
      const { Innertube } = await getInnertube();
      const youtube = await Innertube.create({ lang: 'ru', location: 'RU' });

      const videoId = await this.resolveVideoId(youtube, input);
      if (!this.connecting || this.currentInput !== input) return;

      if (!videoId) {
        this.connecting = false;
        this.setStatus('error', 'Не найден активный стрим. Вставьте ссылку на трансляцию или её ID.');
        return;
      }

      const info = await youtube.getInfo(videoId);
      if (!this.connecting || this.currentInput !== input) return;

      const title =
        info?.basic_info?.title ||
        info?.primary_info?.title?.toString?.() ||
        videoId;

      const liveChat = info.getLiveChat();
      if (!liveChat) {
        this.connecting = false;
        this.setStatus('error', 'У этого видео нет активного чата трансляции.');
        return;
      }

      this.liveChat = liveChat;
      this.connectedTitle = title;
      this.connectedVideoId = videoId;
      this.connecting = false;

      let initialLoadDone = false;

      liveChat.on('start', (initialData) => {
        if (this.liveChat !== liveChat) return;
        // Mark initial backlog as seen so old messages don't flood the overlay on start
        if (initialData?.actions && Array.isArray(initialData.actions)) {
          for (const action of initialData.actions) {
            const item = action?.item;
            if (item?.id) this.rememberId(item.id);
          }
        }
        initialLoadDone = true;
        this.setStatus('connected', `Подключено: ${title}`, { videoId, title });
      });

      liveChat.on('chat-update', (action) => {
        if (this.liveChat !== liveChat) return;
        // Skip actions that arrived before start finished if backlog wasn't marked
        if (!initialLoadDone) {
          initialLoadDone = true;
          this.setStatus('connected', `Подключено: ${title}`, { videoId, title });
        }
        const parsed = this.parseAction(action);
        if (parsed && this.rememberId(parsed.id)) {
          this.emit('message', parsed);
        }
      });

      liveChat.on('error', (err) => {
        if (this.liveChat !== liveChat) return;
        const msg = err?.message || String(err);
        this.setStatus('error', `Ошибка чата: ${msg}`, { videoId, title });
      });

      liveChat.on('end', () => {
        if (this.liveChat !== liveChat) return;
        this.setStatus('ended', 'Трансляция или чат завершены.', { videoId, title });
        this.liveChat = null;
      });

      liveChat.start();
    } catch (err) {
      this.connecting = false;
      const msg = err?.message || String(err);
      this.setStatus('error', `Не удалось подключиться: ${msg}`);
    }
  }

  parseAction(action) {
    const item = action?.item;
    if (!item) return null;

    const itemType = item.type || '';
    const id = item.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (itemType === 'LiveChatTextMessage') {
      const parts = parseMessageRuns(item.message);
      if (parts.length === 0) return null;
      return {
        id,
        type: 'text',
        author: parseAuthor(item.author),
        parts,
        timestamp: Date.now()
      };
    }

    if (itemType === 'LiveChatPaidMessage') {
      return {
        id,
        type: 'superchat',
        author: parseAuthor(item.author),
        parts: parseMessageRuns(item.message),
        amount: item.purchase_amount?.toString?.() || item.purchase_amount || '',
        headerBgColor: intToCssColor(item.header_background_color),
        bgColor: intToCssColor(item.body_background_color),
        timestamp: Date.now()
      };
    }

    if (itemType === 'LiveChatPaidSticker') {
      const stickerUrl = pickLargestUrl(item.sticker) || null;
      return {
        id,
        type: 'sticker',
        author: parseAuthor(item.author),
        parts: [],
        amount: item.purchase_amount?.toString?.() || item.purchase_amount || '',
        stickerUrl,
        bgColor: intToCssColor(item.background_color),
        timestamp: Date.now()
      };
    }

    if (itemType === 'LiveChatMembershipItem') {
      const subParts = parseMessageRuns(item.header_subtext);
      const msgParts = parseMessageRuns(item.message);
      return {
        id,
        type: 'membership',
        author: parseAuthor(item.author),
        parts: msgParts.length > 0 ? msgParts : subParts,
        subtext: subParts.map((p) => p.text || p.alt || '').join(''),
        timestamp: Date.now()
      };
    }

    if (itemType === 'LiveChatSponsorshipsGiftPurchaseAnnouncement') {
      const header = item.header;
      return {
        id,
        type: 'gift',
        author: parseAuthor(header?.author),
        parts: parseMessageRuns(header?.primary_text),
        timestamp: Date.now()
      };
    }

    return null;
  }

  disconnect(silent = false) {
    this.connecting = false;
    this.currentInput = null;
    if (this.liveChat) {
      try {
        this.liveChat.stop();
      } catch {
        // Ignore stop errors
      }
      this.liveChat = null;
    }
    this.connectedTitle = null;
    this.connectedVideoId = null;
    if (!silent) {
      this.setStatus('idle', 'Отключено');
    }
  }
}

module.exports = { YouTubeChatReader, extractVideoIdFromUrl };
