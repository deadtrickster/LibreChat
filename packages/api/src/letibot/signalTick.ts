/**
 * One pass of the signal watcher for one account: read what waits, what finished and what the rooms
 * said since the last pass, push what is realtime now, keep the rest for the digest, and build the
 * digest when it is due. Storage, the head and the push are arguments, so the pass is checked with
 * none of them.
 *
 * The first pass only learns where things stand: nothing already waiting is announced as new.
 */
import type { LetibotAttentionResult } from './attention';
import type { LetibotRoomMessage } from './rooms';
import type {
  Digest,
  DigestDecision,
  DigestEntry,
  SessionRow,
  SignalKind,
  SignalPrefs,
} from './signals';
import {
  attentionKind,
  buildDigest,
  clockMinutes,
  digestDue,
  localClock,
  newAttention,
  roomDecisions,
  roomSignals,
  routeSignal,
  sessionChanges,
} from './signals';

export type SignalState = {
  seen: string[];
  sessions: Record<string, string>;
  rooms: Record<string, number>;
  queue: DigestEntry[];
  decisions: DigestDecision[];
  lastDigestDay: string | null;
  lastDigestMs: number;
  primed: boolean;
};

export const EMPTY_SIGNAL_STATE: SignalState = {
  seen: [],
  sessions: {},
  rooms: {},
  queue: [],
  decisions: [],
  lastDigestDay: null,
  lastDigestMs: 0,
  primed: false,
};

/** The most entries and decisions a digest keeps: a week away is still one readable message. */
export const DIGEST_KEEP = 200;
/** The most lines read from one room in one pass. */
export const ROOM_READ_PAGE = 200;

export interface SignalHead {
  attention(): Promise<LetibotAttentionResult>;
  /** `null` when the head did not answer: the pass then keeps what it knew. */
  sessions(): Promise<SessionRow[] | null>;
  rooms(): Promise<Array<{ room: string; last_seq: number }> | null>;
  read(room: string, since: number): Promise<LetibotRoomMessage[] | null>;
}

export type SignalNotice = {
  kind: SignalKind;
  title: string;
  body: string;
  /** One notification per thing: a later one with the same tag replaces it on the device. */
  tag: string;
};

export type SignalTickResult = {
  state: SignalState;
  pushed: SignalNotice[];
  digest: Digest | null;
};

const DM_ROOM = 'dm';

function keep<T>(list: T[]): T[] {
  return list.length > DIGEST_KEEP ? list.slice(list.length - DIGEST_KEEP) : list;
}

export async function signalTick(input: {
  state: SignalState;
  prefs: SignalPrefs;
  nowMs: number;
  head: SignalHead;
  push: (notice: SignalNotice) => Promise<void>;
  /** Build a digest now whatever the clock says: the "send one now" button. */
  forceDigest?: boolean;
}): Promise<SignalTickResult> {
  const { prefs, nowMs, head, push } = input;
  const state: SignalState = {
    ...EMPTY_SIGNAL_STATE,
    ...input.state,
    queue: [...(input.state.queue ?? [])],
    decisions: [...(input.state.decisions ?? [])],
  };
  const primed = state.primed;
  const pushed: SignalNotice[] = [];

  const signal = async (
    kind: SignalKind,
    notice: Omit<SignalNotice, 'kind'>,
    options: { blocker?: boolean; at?: number; room?: string; author?: string } = {},
  ) => {
    if (!primed) {
      return;
    }
    const route = routeSignal(prefs, kind, nowMs, options);
    if (route === 'push') {
      const full = { kind, ...notice };
      pushed.push(full);
      await push(full);
    } else if (route === 'digest') {
      state.queue.push({
        kind,
        title: notice.title,
        body: notice.body,
        at: options.at ?? nowMs,
        id: notice.tag,
        ...(options.room != null ? { room: options.room, author: options.author } : {}),
      });
    }
  };

  const attention = await head.attention();
  const waiting = attention.ok ? attention.items : [];
  if (attention.ok) {
    for (const item of newAttention(state.seen, attention.items)) {
      const kind = attentionKind(item);
      if (kind == null) {
        continue;
      }
      const reqId = typeof item.card?.req_id === 'string' ? item.card.req_id : '';
      await signal(
        kind,
        {
          title: item.title || item.kind,
          body: [item.from ?? item.seat ?? '', item.body].filter(Boolean).join(': '),
          /* A card keeps the tag the card push already uses, so one card is one notification. */
          tag: reqId !== '' ? `card:${reqId}` : `attention:${item.id}`,
        },
        /* A seat stopped on the person rings through quiet hours. */
        { at: item.since_ms || nowMs, blocker: item.kind === 'blocker' },
      );
    }
    state.seen = attention.items.map((item) => item.id);
  }

  const sessions = await head.sessions();
  if (sessions != null) {
    for (const change of sessionChanges(state.sessions, sessions)) {
      await signal(change.kind, {
        title: change.kind === 'done' ? `${change.name} finished` : `${change.name} stopped`,
        body: change.kind === 'done' ? 'The turn ended.' : 'The session stopped while working.',
        tag: `session:${change.id}`,
      });
    }
    state.sessions = Object.fromEntries(
      sessions.map((row) => [row.id, row.state ?? '']).filter(([, s]) => s !== ''),
    );
  }

  const rooms = await head.rooms();
  if (rooms != null) {
    const listed = [
      ...rooms,
      ...(rooms.some((r) => r.room === DM_ROOM) ? [] : [{ room: DM_ROOM, last_seq: -1 }]),
    ];
    for (const { room, last_seq: lastSeq } of listed) {
      const mark = state.rooms[room];
      if (mark == null || !primed) {
        if (lastSeq >= 0) {
          state.rooms[room] = lastSeq;
        } else {
          const lines = await head.read(room, 0);
          state.rooms[room] = lines?.reduce((max, m) => Math.max(max, m.seq), 0) ?? 0;
        }
        continue;
      }
      if (lastSeq >= 0 && lastSeq <= mark) {
        continue;
      }
      const lines = await head.read(room, mark);
      if (lines == null) {
        continue;
      }
      const fresh = lines.filter((m) => m.seq > mark);
      for (const s of roomSignals(room, fresh)) {
        await signal(
          s.kind,
          {
            title: room === DM_ROOM ? `${s.author} wrote to you` : `${s.author} in ${room}`,
            body: s.text,
            tag: `room:${room}:${s.seq}`,
          },
          { room, author: s.author },
        );
      }
      state.decisions.push(...roomDecisions(room, fresh));
      state.rooms[room] = fresh.reduce((max, m) => Math.max(max, m.seq), mark);
    }
  }

  state.queue = keep(state.queue);
  state.decisions = keep(state.decisions);
  if (!primed && state.lastDigestDay == null) {
    /* A watcher that starts after this morning's digest time waits for tomorrow's. */
    const today = localClock(nowMs, prefs.tz);
    if (today.minutes >= clockMinutes(prefs.digest.at)) {
      state.lastDigestDay = today.day;
    }
  }
  state.primed = true;

  let digest: Digest | null = null;
  if (input.forceDigest === true || digestDue(prefs, nowMs, state.lastDigestDay)) {
    digest = buildDigest({
      sinceMs: state.lastDigestMs,
      nowMs,
      waiting,
      entries: state.queue,
      decisions: state.decisions,
    });
    state.queue = [];
    state.decisions = [];
    state.lastDigestMs = nowMs;
    if (input.forceDigest !== true) {
      state.lastDigestDay = localClock(nowMs, prefs.tz).day;
    }
  }
  return { state, pushed, digest };
}
