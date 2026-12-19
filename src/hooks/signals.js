// The tab ring of Windows Terminal: a hook hands Claude Code an OSC 9;4 sequence as `terminalSequence`, and the
// terminal draws it on the session's tab and on its taskbar button — busy (indeterminate), waiting for the human
// (warning), or nothing. Claude Code draws its own 9;4 only in ConEmu, Ghostty and iTerm2, not in Windows Terminal
// (docs/GROUND-TRUTH.md §5), so this is the only ring the tab gets. Only the main session's events move it: a
// subagent working on in the background says nothing about whether the session waits for the human.
//
// What is printed is one of three constant sequences. Nothing from the input — a notification type, a message —
// ever reaches it, and Claude Code voids any sequence outside its allow-list, so allowListed() holds ours to a
// narrower one still: OSC 9;4 only, ended by ST.

const ESC = '\u001b';
const ST = `${ESC}\\`;
/** The three rings: 3 indeterminate (working), 4 warning at 100 % (needs you), 0 none. */
export const RING = Object.freeze({ busy: `${ESC}]9;4;3${ST}`, needs: `${ESC}]9;4;4;100${ST}`, clear: `${ESC}]9;4;0${ST}` });
const ALLOWED = /^\u001b\]9;4;(?:0|3|4;100)\u001b\\$/;

/** Whether a sequence is one this module may hand out: OSC 9;4 with a known state, ended by ST, and nothing else. */
export function allowListed(seq) {
  return typeof seq === 'string' && ALLOWED.test(seq);
}

/**
 * Whether the tab ring is on here, and why not when it is off. The one answer both the hook and doctor give: off by
 * policy (terminal.progress: 'off'), off in a cloud session (CLAUDE_CODE_REMOTE set and not 'false': there is no
 * terminal of yours to ring), off outside Windows Terminal (no WT_SESSION), off in VS Code's terminal (TERM_PROGRAM
 * vscode) even when it inherited WT_SESSION from a Windows Terminal it was started in (D45: off there until it is
 * seen to work), else on.
 * @param {Record<string, string|undefined>} env
 * @param {{terminal?:{progress?:string}}|null} policy
 * @returns {{on:boolean, why:'off'|'remote'|'not_wt'|'on'}}
 */
export function ringApplies(env, policy) {
  if (policy?.terminal?.progress === 'off') return { on: false, why: 'off' };
  const remote = env?.CLAUDE_CODE_REMOTE;
  if (typeof remote === 'string' && remote !== '' && remote !== 'false') return { on: false, why: 'remote' };
  if (typeof env?.WT_SESSION !== 'string' || env.WT_SESSION === '') return { on: false, why: 'not_wt' };
  if (env.TERM_PROGRAM === 'vscode') return { on: false, why: 'not_wt' };
  return { on: true, why: 'on' };
}

/**
 * Whether a hook's answer ends the turn (D85): `continue: false` (a tool call, a turn's end), or a permission check's
 * denial with interrupt, which reads no `continue` (src/hooks/hook.js stopOutput).
 * @param {object|null} answer
 */
const endsTurn = (answer) => answer?.continue === false || answer?.hookSpecificOutput?.decision?.interrupt === true;
/** Whether a tool call goes ahead on the hook's answer: no decision (context at most), or an allow. */
const passes = (answer) => { const d = answer?.hookSpecificOutput?.permissionDecision; return d === undefined || d === 'allow'; };
/** The SessionEnd reasons at which the hook runs in the background (hooks/hooks.json): Claude Code writes no sequence there. */
const BACKGROUND_END = new Set(['clear', 'resume']);

/**
 * The ring for one hook event, or null to leave the tab as it is.
 * @param {string} event the hook event's name
 * @param {object} input what Claude Code passed on stdin
 * @param {Record<string, string|undefined>} env the hook's environment (WT_SESSION, CLAUDE_CODE_REMOTE: ringApplies)
 * @param {{terminal?:{progress?:string}}|null} policy the policy in force (terminal.progress: 'auto' | 'off')
 * @param {object|null} [answer] what the hook answers: a Stop that blocks keeps the session working, and so does a tool
 *   call that passes (after a permission prompt the ring says "needs you" until then; a tool batch's end said it up to
 *   0.5.2, D_NEW_hooks); one that ends the turn (endsTurn: the tower's stop at a tool call or a permission check, D85)
 *   leaves it waiting for the human
 * @returns {string|null}
 */
export function sequenceFor(event, input, env, policy, answer = null) {
  if (!ringApplies(env, policy).on) return null;
  if (input?.agent_id) return null;
  let ring = null;
  switch (endsTurn(answer) ? 'ends' : event) {
    // An answer that ends the turn clears the ring wherever it is given: whether a Stop follows (and clears it there) is
    // not known (hooks.md does not say), so "working" must not be left on the tab (D85).
    case 'ends': ring = 'clear'; break;
    case 'UserPromptSubmit': ring = 'busy'; break;
    case 'PreToolUse': ring = passes(answer) ? 'busy' : null; break;
    case 'Stop': ring = answer?.decision === 'block' ? 'busy' : 'clear'; break;
    case 'Notification': {
      const type = input?.notification_type;
      ring = type === 'permission_prompt' || type === 'agent_needs_input' ? 'needs' : type === 'idle_prompt' ? 'clear' : null;
      break;
    }
    case 'StopFailure': ring = 'clear'; break;
    case 'SessionEnd': ring = BACKGROUND_END.has(input?.reason) ? null : 'clear'; break;
    default: ring = null;
  }
  const seq = ring ? RING[ring] : null;
  return seq && allowListed(seq) ? seq : null;
}
