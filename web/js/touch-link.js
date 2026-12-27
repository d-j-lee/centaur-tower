// Page side of the optional link. Only status reads repeat. A navigation, even one without a reply,
// is never retried. A late status read cannot revive an earlier connection after Disconnect.
import { useState, useRef, useEffect } from './lib.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { explain } from './format.js';
import { bridgeLive } from './touch-model.js';

const replies = { requested: 'touch.requested', busy: 'touch.busy', stale: 'touch.stale', unknown: 'touch.unknown' };

export function useWeave(enabled, now, say) {
  const [status, setStatus] = useState(null);
  const [offer, setOffer] = useState(null);
  const [failure, setFailure] = useState('');
  const [writing, setWriting] = useState(false);
  const [pending, setPending] = useState(null);
  const state = useRef({ generation: 0, busy: false, waiting: null });
  const current = state.current;
  const live = enabled && bridgeLive(status, now);
  const issued = enabled && status?.offerExpires > now ? status.offerExpires : null;
  const code = issued && issued === offer?.expires ? offer : null;

  useEffect(() => {
    if (!enabled) { setStatus(null); setOffer(null); setFailure(''); return; }
    let closed = false;
    let reading = false;
    let timer;
    const check = async () => {
      clearTimeout(timer);
      if (closed || reading || document.hidden || current.busy) return;
      const gen = current.generation;
      reading = true;
      let delay = 1000;
      try {
        const data = await api.weave();
        if (closed || current.generation !== gen) return;
        setFailure('');
        setStatus(data);
        if (!data.offerExpires) setOffer(null);
        if (!data.connected && !data.offerExpires) delay = 4000;
        if (current.waiting) {
          if (data.last?.id === current.waiting.id) {
            say(t(replies[data.last.result] || 'touch.unknown'));
            current.waiting = null;
            setPending(null);
          } else if (!data.connected || data.pending !== current.waiting.id) {
            say(t('touch.unknown'));
            current.waiting = null;
            setPending(null);
          } else delay = 350;
        }
      } catch {
        if (closed || current.generation !== gen) return;
        setFailure(t('touch.retry'));
        setStatus(null);
      } finally {
        reading = false;
        if (!closed && !document.hidden) timer = setTimeout(check, gen === current.generation ? delay : 0);
      }
    };
    current.check = check;
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      closed = true;
      clearTimeout(timer);
      current.generation++;
      current.check = null;
      document.removeEventListener('visibilitychange', check);
    };
  }, [enabled]);

  useEffect(() => {
    if (offer && !code) setOffer(null);
    if (pending && (now < pending.at || now - pending.at >= 6000 || !enabled)) {
      current.waiting = null;
      setPending(null);
      say(t('touch.unknown'));
    }
  }, [now, enabled, pending, code]);

  const write = async (op, project, view) => {
    if (!enabled || current.busy || document.hidden) return;
    if (op === 'open' && (pending || status?.pending || !bridgeLive(status, Date.now()))) return;
    current.busy = true;
    const gen = ++current.generation;
    setWriting(true);
    setFailure('');
    try {
      if (op === 'offer') {
        const result = await api.offerWeave();
        if (gen !== current.generation) return;
        setStatus({ connected: false, offerExpires: result.expires });
        setOffer(result);
      } else if (op === 'leave') {
        await api.leaveWeave();
        if (gen !== current.generation) return;
        setOffer(null);
        setStatus(null);
        say(t('touch.closed'));
      } else {
        const { id } = await api.openWeave(project.ref, project.rev, view);
        if (gen !== current.generation) return;
        current.waiting = { id, at: Date.now() };
        setPending(current.waiting);
      }
    } catch (e) {
      if (gen !== current.generation) return;
      const msg = op === 'open' && !e.status ? t('touch.unknown') : explain(e);
      setFailure(msg);
      say(msg);
    } finally {
      current.busy = false;
      setWriting(false);
      current.check?.();
    }
  };

  return {
    enabled, live, issued, code, failure, writing, projects: live ? status.projects : [],
    ready: !!failure || (!!status && (!status.connected || status.projects.length > 0)),
    waiting: !!(pending || status?.pending), pair: () => write('offer'), leave: () => write('leave'),
    open: (p, view) => write('open', p, view),
  };
}
