// Calls on the V2 portal, read from its page and route. Only fixed
// classifications leave this module: no names, numbers, job ids or free text.
const normalize = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
const STATUS_ROWS = '[role="status"] [aria-label="Interpreter status"] [role="row"]';
const DIALOGS = '[role="dialog"],[role="alertdialog"]';
const TEXTS = 'h1,h2,h3,h4,h5,h6,p,span,strong,div,button';
// Notes and transcripts hold free text that can repeat the portal's own words.
const FREE_TEXT = 'textarea,input,[contenteditable]:not([contenteditable="false"]),[role="log"],[role="textbox"]';
const jobOf = pathname => /^\/job\/([^/]+)\/[^/]+\/?$/.exec(String(pathname || ''))?.[1] || null;

function visible(element) {
  if (!element || element.hidden || element.closest('[hidden],[aria-hidden="true"]') || !element.getClientRects().length) return false;
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}
const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
const buttonLabels = root => shown(root, 'button,[role="button"]')
  .flatMap(button => [normalize(button.getAttribute('aria-label')), normalize(button.textContent)]);

export function readV2Call(document, pathname) {
  const ringing = shown(document, DIALOGS).some(dialog => {
    // No word boundaries: textContent glues the title to the neighbouring elements.
    if (!/incoming (phone|video) call/.test(normalize(dialog.textContent))) return false;
    const labels = buttonLabels(dialog);
    return labels.includes('accept') && labels.includes('reject');
  });
  if (ringing) return 'incoming';
  // "Call ended" wins: the status keeps saying "On a call" for about 2 s after it.
  const ended = shown(document, TEXTS).some(element => !element.closest(FREE_TEXT) &&
    /^(call ended|wrapping up)($|\s*[—.…!:-])/.test(normalize(element.textContent)));
  if (ended) return 'idle';
  const status = normalize(shown(document, STATUS_ROWS)[0]?.getAttribute('aria-label'));
  if (status === 'wrap up') return 'idle';
  if (jobOf(pathname) && (status === 'on a call' || buttonLabels(document).includes('end call'))) return 'connected';
  return status === 'online' || status === 'offline' ? 'idle' : 'unknown';
}

// Turns samples into one signal per confirmed change. The job id stays in memory
// only, so a call that already ended cannot be accepted a second time.
export function createV2CallFollower({ now = () => Date.now() } = {}) {
  let candidate = null, candidateAt = 0, committed = null, previous = null, liveJob = null, endedJob = null;
  function push(call, pathname) {
    const job = call === 'connected' ? jobOf(pathname) : null;
    const key = `${call} ${job}`;
    if (key !== candidate) { candidate = key; candidateAt = now(); return null; }
    if (now() - candidateAt < 750 || key === committed) return null;
    committed = key;
    if (call === 'unknown' || (call === 'connected' && job === endedJob)) return null;
    let signal = null;
    if (call === 'connected') {
      if (previous === 'idle' || previous === 'incoming') signal = 'accepted';
      liveJob = job;
    } else if (previous === 'connected') { signal = 'disconnected'; endedJob = liveJob; }
    else if (call === 'incoming') signal = 'incoming';
    previous = call;
    return signal;
  }
  function reset() { candidate = committed = previous = liveJob = null; }
  return { push, reset };
}
