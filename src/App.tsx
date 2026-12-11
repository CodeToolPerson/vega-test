import React,{useCallback,useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,View,TouchableOpacity,ActivityIndicator} from 'react-native';
import {TVFocusGuideView} from '@amazon-devices/react-native-kepler';
import {KeplerCaptionsView,KeplerVideoSurfaceView,VideoPlayer,VTTCue} from '@amazon-devices/react-native-w3cmedia';
import {FRE_VTT,LAB_NOW_VTT} from './embeddedSubs';

type StreamItem = {
  id: string;
  label: string;
  url: string;
};

type ParsedCue = {start: number;end: number;text: string};

const parseVttTime = (raw: string): number => {
  const t = raw.trim().replace(',','.');
  const parts = t.split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number(t) || 0;
};

const parseVtt = (body: string): ParsedCue[] => {
  const cues: ParsedCue[] = [];
  const blocks = body.replace(/\r/g,'').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim().length > 0);
    if (lines.length < 2) {
      continue;
    }
    let idx = 0;
    if (lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE')) {
      continue;
    }
    if (!lines[0].includes('-->') && lines[1]?.includes('-->')) {
      idx = 1;
    }
    const m = lines[idx].match(/([^\s]+)\s*-->\s*([^\s]+)/);
    if (!m) {
      continue;
    }
    const text = lines.slice(idx + 1).join('\n');
    if (!text) {
      continue;
    }
    cues.push({
      start: parseVttTime(m[1]),
      end: parseVttTime(m[2]),
      text,
    });
  }
  return cues;
};

const attachParsedTrack = (
  player: any,
  opts: {
    label: string;
    language: string;
    body: string;
    mode: 'showing' | 'hidden';
  },
) => {
  const cues = parseVtt(opts.body);
  const track = player.addTextTrack('subtitles',opts.label,opts.language);
  for (const c of cues) {
    track.addCue(new VTTCue(c.start,c.end,c.text));
  }
  track.mode = opts.mode;
  return {
    label: opts.label,
    language: opts.language,
    cueCount: cues.length,
    mode: track.mode,
  };
};

const STREAMS: StreamItem[] = [
  {
    id: 'mp4',
    label: 'MP4 VOD',
    url: 'http://line.ottcst.com/movie/KEJUJSCVCF/FZSZQHNUIQ/1136665.mp4',
  },
  {
    id: 'mkv',
    label: 'MKV VOD',
    url: 'http://31916-shield.tx-4kott.com/movie/b3895ab2b5/b5faff53139a/1793776.mkv',
  },
  {
    id: 'ts',
    label: 'TS Live',
    url: 'http://31916-shield.tx-4kott.com/live/b3895ab2b5/b5faff53139a/526152.ts',
  },
  {
    id: 'hls1',
    label: 'HLS 526153',
    url: 'http://31916-shield.tx-4kott.com/live/b3895ab2b5/b5faff53139a/526153.m3u8',
  },
  {
    id: 'hls2',
    label: 'HLS 526145',
    url: 'http://31916-shield.tx-4kott.com/live/b3895ab2b5/b5faff53139a/526145.m3u8',
  },
];

type Status = 'idle' | 'init' | 'ready' | 'playing' | 'error';
type ControlId =
  | 'play'
  | 'pause'
  | 'stop'
  | 'back10'
  | 'fwd10'
  | 'back30'
  | 'fwd30'
  | 'subLab'
  | 'subFr'
  | 'subOff';

const SEEK_STEP_SHORT = 10;
const SEEK_STEP_LONG = 30;

const formatClock = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) {
    return '--:--:--';
  }
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
};

type PendingSeek = {
  seq: number;
  before: number;
  target: number;
  delta: number;
  startedAt: number;
  settled: boolean;
};

const formatSigned = (sec: number) => {
  const n = Math.round(sec * 10) / 10;
  return `${n >= 0 ? '+' : ''}${n}s`;
};

const judgeSeek = (before: number,target: number,after: number) => {
  const moved = after - before;
  const drift = after - target;
  if (!Number.isFinite(after)) {
    return {ok: false,moved,drift,note: '无 currentTime'};
  }
  if (Math.abs(moved) < 0.8) {
    return {ok: false,moved,drift,note: '几乎未移动'};
  }
  const want = target - before;
  if (want !== 0 && Math.sign(moved) !== Math.sign(want) && Math.abs(moved) > 2) {
    return {ok: false,moved,drift,note: '方向相反'};
  }
  return {ok: true,moved,drift,note: Math.abs(drift) > 3 ? '关键帧吸附' : '准'};
};

export const App = () => {
  const videoRef = useRef<VideoPlayer | null>(null);
  const surfaceHandleRef = useRef<string | null>(null);
  const captionHandleRef = useRef<string | null>(null);
  const autoStartedRef = useRef(false);
  const lastUiPosRef = useRef(0);
  const seekSeqRef = useRef(0);
  const pendingSeekRef = useRef<PendingSeek | null>(null);
  const lastSeekingRef = useRef(false);
  const [activeId,setActiveId] = useState('mkv');
  const [status,setStatus] = useState<Status>('idle');
  const [message,setMessage] = useState('自动播 MKV + 外挂字幕');
  const [errorDetail,setErrorDetail] = useState('');
  const [position,setPosition] = useState(0);
  const [duration,setDuration] = useState(0);
  const [seeking,setSeeking] = useState(false);
  const [subLabel,setSubLabel] = useState('LAB Now');
  const [focusedControl,setFocusedControl] = useState<ControlId>('play');
  const [focusedStream,setFocusedStream] = useState('mkv');

  const activeStream = STREAMS.find((s) => s.id === activeId) ?? STREAMS[0];

  const refreshTimeline = useCallback((force = false) => {
    const player = videoRef.current as any;
    if (!player) {
      return;
    }
    const t = player.currentTime;
    const d = player.duration;
    const nowSeeking = !!player.seeking;
    if (nowSeeking !== lastSeekingRef.current) {
      lastSeekingRef.current = nowSeeking;
      setSeeking(nowSeeking);
    }
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
      setDuration((prev) => (Math.abs(prev - d) > 0.5 ? d : prev));
    }
    if (typeof t === 'number' && !Number.isNaN(t)) {
      if (force || Math.abs(t - lastUiPosRef.current) >= 0.5) {
        lastUiPosRef.current = t;
        setPosition(t);
      }
    }
  },[]);

  const setShowingByLabel = useCallback((labelOrLang: string | null) => {
    const list = (videoRef.current as any)?.textTracks;
    if (!list) {
      setMessage('无 textTracks');
      return;
    }
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) {
        continue;
      }
      if (!labelOrLang) {
        t.mode = 'hidden';
        continue;
      }
      const hit =
        t.label === labelOrLang ||
        t.language === labelOrLang ||
        String(t.label || '').includes(labelOrLang);
      t.mode = hit ? 'showing' : 'hidden';
    }
    setSubLabel(labelOrLang ?? 'off');
    setMessage(labelOrLang ? `字幕: ${labelOrLang}` : '字幕已关');
  },[]);

  const dumpSeekable = (player: any) => {
    try {
      const ranges = player.seekable;
      const len = ranges?.length ?? 0;
      const parts: string[] = [];
      for (let i = 0; i < len; i++) {
        parts.push(`${ranges.start(i)}-${ranges.end(i)}`);
      }
      return {length: len,ranges: parts.join(',')};
    } catch (e: any) {
      return {error: String(e?.message ?? e)};
    }
  };

  const settleSeek = useCallback(
    (source: string,seq: number,force = false) => {
      const pending = pendingSeekRef.current;
      if (!pending || pending.settled) {
        return;
      }
      if (pending.seq !== seq || seq !== seekSeqRef.current) {
        return;
      }
      const p = videoRef.current as any;
      const after = p?.currentTime;
      if (typeof after !== 'number' || Number.isNaN(after)) {
        return;
      }
      const result = judgeSeek(pending.before,pending.target,after);
      const ageMs = Date.now() - pending.startedAt;
      if (!result.ok) {
        if (!force || ageMs < 9000) {
          if (source !== 'timeupdate') {
            console.info(
              `[VegaTsPlayerLab] seek wait src=${source} age=${ageMs}ms after=${after} before=${pending.before} target=${pending.target} moved=${result.moved}`,
            );
          }
          return;
        }
      }
      pending.settled = true;
      pendingSeekRef.current = pending;
      lastSeekingRef.current = false;
      setSeeking(false);
      refreshTimeline(true);
      console.info(
        `[VegaTsPlayerLab] seek settle src=${source} age=${ageMs}ms after=${after} before=${pending.before} target=${pending.target} moved=${result.moved} drift=${result.drift} ok=${result.ok} note=${result.note}`,
      );
      const head = result.ok ? 'seek OK' : 'seek 失败';
      setMessage(
        `${head} 实跳${formatSigned(result.moved)} 按键${formatSigned(pending.delta)} 偏差${formatSigned(result.drift)} ${result.note}`,
      );
    },
    [refreshTimeline],
  );

  const seekBy = useCallback(
    (deltaSec: number,reason = 'button') => {
      const player = videoRef.current as any;
      if (!player) {
        setMessage('无法 seek：player 为空');
        return;
      }
      const inflight = pendingSeekRef.current;
      if (inflight && !inflight.settled && Date.now() - inflight.startedAt < 9000) {
        console.info('[VegaTsPlayerLab] seek ignored, previous still pending');
        return;
      }
      const cur =
        typeof player.currentTime === 'number' && !Number.isNaN(player.currentTime)
          ? player.currentTime
          : 0;
      let dur =
        typeof player.duration === 'number' && Number.isFinite(player.duration)
          ? player.duration
          : duration;
      const seekableInfo = dumpSeekable(player);
      try {
        const ranges = player.seekable;
        if (ranges && ranges.length > 0) {
          const end = ranges.end(ranges.length - 1);
          if (Number.isFinite(end) && end > 0) {
            dur = end;
          }
        }
      } catch {
        // ignore
      }
      let next = cur + deltaSec;
      if (next < 0) {
        next = 0;
      }
      if (dur > 0 && next > dur) {
        next = Math.max(0,dur - 0.5);
      }
      const seq = ++seekSeqRef.current;
      pendingSeekRef.current = {
        seq,
        before: cur,
        target: next,
        delta: deltaSec,
        startedAt: Date.now(),
        settled: false,
      };
      console.info(
        `[VegaTsPlayerLab] seek start reason=${reason} seq=${seq} before=${cur} next=${next} delta=${deltaSec} dur=${dur} seekable=${JSON.stringify(seekableInfo)}`,
      );
      lastSeekingRef.current = true;
      setSeeking(true);
      setMessage(
        `seek 中 按键${formatSigned(deltaSec)}  ${formatClock(cur)}→${formatClock(next)}`,
      );
      try {
        player.currentTime = next;
      } catch (e: any) {
        console.error('[VegaTsPlayerLab] currentTime seek throw', String(e?.message ?? e));
        try {
          player.fastSeek?.(next);
        } catch (e2: any) {
          pendingSeekRef.current = null;
          setMessage(`seek 异常: ${String(e2?.message ?? e2)}`);
          return;
        }
      }
      setTimeout(() => settleSeek('poll3s',seq),3000);
      setTimeout(() => settleSeek('poll6s',seq),6000);
      setTimeout(() => settleSeek('timeout10s',seq,true),10000);
    },
    [duration,settleSeek],
  );

  const cleanup = useCallback(async () => {
    const player = videoRef.current;
    if (!player) {
      return;
    }
    try {
      player.pause();
      if (surfaceHandleRef.current) {
        player.clearSurfaceHandle(surfaceHandleRef.current);
      }
      await player.deinitialize();
    } catch (e) {
      console.warn('[VegaTsPlayerLab] cleanup', e);
    }
    videoRef.current = null;
    (global as any).gmedia = null;
  },[]);

  const startPlayback = useCallback(
    async (streamId?: string) => {
      const nextId = streamId ?? activeId;
      const stream = STREAMS.find((s) => s.id === nextId) ?? STREAMS[0];
      setActiveId(stream.id);

      if (!surfaceHandleRef.current) {
        setMessage('surface 尚未就绪，稍后再试');
        return;
      }

      setErrorDetail('');
      setPosition(0);
      setDuration(0);
      setSeeking(false);
      setStatus('init');
      setMessage(`初始化: ${stream.label}`);
      await cleanup();

      const onError = (event: any) => {
        const target = event?.target;
        const err = target?.error || target?.mediaControlStateUtil?.mError;
        const detail = JSON.stringify(
          {
            code: err?.code ?? err?.code_,
            message: err?.message ?? err?.message_,
            currentSrc: target?.currentSrc,
            stream: stream.url,
          },
          null,
          2,
        );
        console.error('[VegaTsPlayerLab] error', detail);
        setStatus('error');
        setMessage(`${stream.label} 播放失败`);
        setErrorDetail(detail);
      };

      try {
        const player = new VideoPlayer();
        videoRef.current = player;
        (global as any).gmedia = player;

        await player.initialize();
        player.addEventListener('error',onError as any);
        player.addEventListener('playing',(() => {
          setStatus('playing');
          if (!pendingSeekRef.current || pendingSeekRef.current.settled) {
            setMessage(`播放中: ${stream.label}`);
          }
          refreshTimeline(true);
        }) as any);
        player.addEventListener('waiting',(() => {
        }) as any);
        player.addEventListener('seeking',(() => {
          if (!lastSeekingRef.current) {
            lastSeekingRef.current = true;
            setSeeking(true);
          }
        }) as any);
        player.addEventListener('seeked',(() => {
          const t = (videoRef.current as any)?.currentTime;
          const pending = pendingSeekRef.current;
          console.info(`[VegaTsPlayerLab] seeked event t=${t}`);
          if (pending && !pending.settled) {
            settleSeek('seeked',pending.seq);
          }
        }) as any);
        player.addEventListener('durationchange',(() => {
          refreshTimeline(true);
          const d = (videoRef.current as any)?.duration;
          console.info(`[VegaTsPlayerLab] durationchange d=${d}`);
        }) as any);
        player.addEventListener('timeupdate',(() => {
          refreshTimeline(false);
          const pending = pendingSeekRef.current;
          if (pending && !pending.settled) {
            settleSeek('timeupdate',pending.seq);
          }
        }) as any);
        player.autoplay = false;

        player.setSurfaceHandle(surfaceHandleRef.current);
        if (captionHandleRef.current) {
          try {
            (player as any).setCaptionViewHandle?.(captionHandleRef.current);
          } catch (e) {
            console.warn('[VegaTsPlayerLab] setCaptionViewHandle', e);
          }
        }

        setMessage('挂载外挂 VTT…');
        const attached: any[] = [];
        try {
          attached.push(
            attachParsedTrack(player,{
              label: 'LAB Now',
              language: 'zh',
              body: LAB_NOW_VTT,
              mode: 'showing',
            }),
          );
        } catch (e: any) {
          console.error('[VegaTsPlayerLab] LAB track fail', e);
          attached.push({label: 'LAB Now',error: String(e?.message ?? e)});
        }
        try {
          attached.push(
            attachParsedTrack(player,{
              label: 'French (from MKV)',
              language: 'fr',
              body: FRE_VTT,
              mode: 'hidden',
            }),
          );
        } catch (e: any) {
          console.error('[VegaTsPlayerLab] FR track fail', e);
          attached.push({label: 'French (from MKV)',error: String(e?.message ?? e)});
        }
        setShowingByLabel('LAB Now');
        console.info('[VegaTsPlayerLab] externalAttached', JSON.stringify(attached));

        setMessage(`设置 src: ${stream.url}`);
        player.src = stream.url;
        player.load();
        await player.play();
        setStatus('playing');
        setMessage(`已调用 play(): ${stream.label}`);
      } catch (e: any) {
        console.error('[VegaTsPlayerLab] startPlayback', e);
        setStatus('error');
        setMessage(`${stream.label} 起播异常`);
        setErrorDetail(String(e?.message ?? e));
      }
    },
    [activeId,cleanup,refreshTimeline,setShowingByLabel,settleSeek],
  );

  const onSurfaceViewCreated = useCallback(
    (handle: string) => {
      console.info('[VegaTsPlayerLab] surface created', handle);
      surfaceHandleRef.current = handle;
      if (videoRef.current) {
        videoRef.current.setSurfaceHandle(handle);
      }
      if (!autoStartedRef.current) {
        autoStartedRef.current = true;
        startPlayback('mkv');
      }
    },
    [startPlayback],
  );

  const onSurfaceViewDestroyed = useCallback((handle: string) => {
    console.info('[VegaTsPlayerLab] surface destroyed', handle);
    videoRef.current?.clearSurfaceHandle(handle);
    surfaceHandleRef.current = null;
  },[]);

  const onCaptionViewCreated = useCallback((handle: string) => {
    console.info('[VegaTsPlayerLab] caption view created', handle);
    captionHandleRef.current = handle;
    try {
      (videoRef.current as any)?.setCaptionViewHandle?.(handle);
    } catch (e) {
      console.warn('[VegaTsPlayerLab] late setCaptionViewHandle', e);
    }
  },[]);

  useEffect(() => {
    return () => {
      cleanup();
    };
  },[cleanup]);

  const controlStyle = (id: ControlId) => [
    styles.btn,
    focusedControl === id ? styles.btnFocused : null,
  ];

  const streamStyle = (id: string) => [
    styles.streamBtn,
    activeId === id ? styles.streamActive : null,
    focusedStream === id ? styles.btnFocused : null,
  ];

  return (
    <View style={styles.root}>
      <View style={styles.surfaceBox}>
        <KeplerVideoSurfaceView
          style={styles.surface}
          onSurfaceViewCreated={onSurfaceViewCreated}
          onSurfaceViewDestroyed={onSurfaceViewDestroyed}
        />
        <KeplerCaptionsView
          onCaptionViewCreated={onCaptionViewCreated}
          show={true}
          style={styles.captions}
        />
        {status === 'init' ? (
          <View style={styles.overlay} pointerEvents="none">
            <ActivityIndicator size="large" color="#fff" />
          </View>
        ) : null}
      </View>

      <View style={styles.panel}>
        <Text style={styles.url} numberOfLines={2}>
          {activeStream.url}
        </Text>
        <View style={styles.statusBox}>
          <Text style={styles.status} numberOfLines={1}>
            {activeStream.label.padEnd(12,' ')} {status.padEnd(8,' ')}{' '}
            {seeking ? 'SEEK' : '    '} {formatClock(position)}/{formatClock(duration)}
          </Text>
          <Text style={styles.message} numberOfLines={2}>
            {message}
          </Text>
        </View>
        {errorDetail ? (
          <Text style={styles.error} numberOfLines={4}>
            {errorDetail}
          </Text>
        ) : null}

        <Text style={styles.section}>流列表</Text>
        <TVFocusGuideView style={styles.streamRow} autoFocus>
          {STREAMS.map((stream) => (
            <TouchableOpacity
              key={stream.id}
              style={streamStyle(stream.id)}
              onPress={() => startPlayback(stream.id)}
              onFocus={() => setFocusedStream(stream.id)}
              hasTVPreferredFocus={stream.id === 'mkv'}
              activeOpacity={0.85}>
              <Text style={styles.btnText}>{stream.label}</Text>
            </TouchableOpacity>
          ))}
        </TVFocusGuideView>

        <Text style={styles.section}>外挂字幕 ({subLabel})</Text>
        <TVFocusGuideView style={styles.row}>
          <TouchableOpacity
            style={controlStyle('subLab')}
            onPress={() => setShowingByLabel('LAB Now')}
            onFocus={() => setFocusedControl('subLab')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>LAB</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('subFr')}
            onPress={() => setShowingByLabel('French')}
            onFocus={() => setFocusedControl('subFr')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>法语</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('subOff')}
            onPress={() => setShowingByLabel(null)}
            onFocus={() => setFocusedControl('subOff')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>关</Text>
          </TouchableOpacity>
        </TVFocusGuideView>

        <Text style={styles.section}>Seek</Text>
        <TVFocusGuideView style={styles.row}>
          <TouchableOpacity
            style={controlStyle('back30')}
            onPress={() => seekBy(-SEEK_STEP_LONG)}
            onFocus={() => setFocusedControl('back30')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>-30s</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('back10')}
            onPress={() => seekBy(-SEEK_STEP_SHORT)}
            onFocus={() => setFocusedControl('back10')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>-10s</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('fwd10')}
            onPress={() => seekBy(SEEK_STEP_SHORT)}
            onFocus={() => setFocusedControl('fwd10')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>+10s</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('fwd30')}
            onPress={() => seekBy(SEEK_STEP_LONG)}
            onFocus={() => setFocusedControl('fwd30')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>+30s</Text>
          </TouchableOpacity>
        </TVFocusGuideView>

        <Text style={styles.section}>控制</Text>
        <TVFocusGuideView style={styles.row}>
          <TouchableOpacity
            style={controlStyle('play')}
            onPress={() => startPlayback(activeId)}
            onFocus={() => setFocusedControl('play')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>Play</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('pause')}
            onPress={() => {
              videoRef.current?.pause();
              setStatus('ready');
              setMessage('已暂停');
            }}
            onFocus={() => setFocusedControl('pause')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>Pause</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={controlStyle('stop')}
            onPress={async () => {
              await cleanup();
              setStatus('idle');
              setMessage('已停止');
              setPosition(0);
              setDuration(0);
            }}
            onFocus={() => setFocusedControl('stop')}
            activeOpacity={0.8}>
            <Text style={styles.btnText}>Stop</Text>
          </TouchableOpacity>
        </TVFocusGuideView>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0b0f14',
    flexDirection: 'row',
  },
  surfaceBox: {
    flex: 3,
    backgroundColor: '#000',
  },
  surface: {
    width: '100%',
    height: '100%',
  },
  captions: {
    width: '100%',
    height: '100%',
    top: 0,
    left: 0,
    position: 'absolute',
    backgroundColor: 'transparent',
    zIndex: 2,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  panel: {
    flex: 2,
    padding: 16,
    justifyContent: 'center',
  },
  url: {
    color: '#9ecbff',
    fontSize: 12,
    height: 36,
    marginBottom: 8,
  },
  statusBox: {
    height: 64,
    marginBottom: 8,
    justifyContent: 'center',
  },
  status: {
    color: '#c8d0d8',
    fontSize: 14,
    fontFamily: 'monospace',
    marginBottom: 4,
  },
  message: {
    color: '#fff',
    fontSize: 15,
    height: 40,
  },
  error: {
    color: '#ff8a80',
    fontSize: 11,
    fontFamily: 'monospace',
    height: 64,
    marginBottom: 6,
  },
  btnFocused: {
    borderColor: '#fff',
    backgroundColor: '#388bfd',
  },
  section: {
    color: '#8b949e',
    fontSize: 13,
    marginTop: 8,
    marginBottom: 6,
  },
  streamRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  streamBtn: {
    backgroundColor: '#21262d',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 8,
    marginRight: 10,
    marginBottom: 8,
    borderWidth: 3,
    borderColor: 'transparent',
  },
  streamActive: {
    backgroundColor: '#1f6feb',
  },
  btn: {
    backgroundColor: '#1f6feb',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 8,
    marginRight: 10,
    marginBottom: 8,
    borderWidth: 3,
    borderColor: 'transparent',
  },
  btnText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
});
