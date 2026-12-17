import { ui, translateText, translateMarkup, displayLocale, setLanguage, translateDocument } from './i18n.js';
// Arranque de /app.
//
// La app es un módulo ES (app-main.js) que, al ejecutarse, lee localStorage y se dibuja entera
// de una vez. Si la hidratación desde la nube llegara después, habría que recargar la página
// para verla. Por eso este módulo lo importa (import() dinámico, que solo ejecuta la primera vez
// que se llama) recién cuando la sesión está resuelta y localStorage ya tiene los datos
// correctos: la app nunca llega a montarse con datos de nadie más ni con datos viejos.

import { getSupabase, isConfigured } from './supabase-client.js';
import { getProfile, signOut, setAppEntryHint, signInWithGoogleInExtension } from './auth.js';
import { installPropioBridge } from './propio-bridge.js';
import { createAutomationLease } from './automation-lease.js';
import { SUPABASE_URL } from './config.js';
import {
  BOOT,
  resolveBoot,
  adoptCloud,
  adoptLocal,
  resetForUser,
  startAutoSync,
  pushSnapshot,
  setAccessToken,
  onSync,
  readMeta,
  getLocalPersistenceFailure,
  describeSnapshot,
  describeRecoveryCopy,
  RECOVERY_KEY,
  APP_KEYS,
  readLocalSnapshot,
  sameSnapshot,
  applyLightThemeDefault,
  applyLoginLanguagePreference,
  syncThemeClass,
  retireLegacyQaStorage,
  preserveRecoveryCopy,
  listRecoveryCopies,
  restoreRecoveryCopy,
  forgetRecoveryCopies,
  localHasData,
  canOpenFast,
  withoutDirtyMarking,
  checkCloudOnReturn,
  deviceId,
  deviceLabel,
} from './sync.js';
import { initCallStore } from './call-store.js';
import { openEventStoreForState } from './event-store.js';
import { initRecoveryStore } from './recovery-store.js';
import { startSessionNote } from './session-note.js';
import { resolveSessionGate, startSessionPause } from './session-switch.js';

// Antes que nada: el gate hereda los tokens de la app y por defecto son los
// del tema oscuro. Pintarlo con el tema correcto de entrada evita el parpadeo.
retireLegacyQaStorage();
syncThemeClass();
translateDocument();

const overlay = document.getElementById('bootGate');
const bootText = document.getElementById('bootGateText');
const bootBody = document.getElementById('bootGateBody');
// Dentro de la extension (panel lateral): si no hay sesion se muestra el boton para entrar con Google en vez de irse a la web.
function showExtensionLogin(problem = '') {
  if (!bootBody) return;
  bootBody.innerHTML = ui`
    <div class="boot-card">
      <div class="boot-card-title">Entra con tu cuenta</div>
      <p class="boot-card-text">Usa la misma cuenta de Google que en la web. Tus datos se copian solos entre las dos.</p>
      ${problem ? ui`<p class="boot-card-text">${escapeHtml(problem)}</p>` : ''}
      <div class="boot-card-actions">
        <button class="mc-btn-primary cyan" id="bootExtensionLogin" type="button">Entrar con Google</button>
      </div>
    </div>`;
  const button = document.getElementById('bootExtensionLogin');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await signInWithGoogleInExtension();
      window.location.reload();
    } catch (error) {
      showExtensionLogin(translateText('No se pudo entrar. ') + (error && error.message ? error.message : ''));
    }
  });
}

function setBootMessage(text) {
  if (bootText) bootText.textContent = text;
}

function normalizeAppAddress() {
  // Returning visits to / load the same verified shell through the routing hint.
  setAppEntryHint(true);
  try {
    sessionStorage.removeItem('ps_auto_enter_at');
  } catch {
    /* opening the app also works when session storage is unavailable */
  }
  const address = new URL(window.location.href);
  if (address.pathname !== '/app' && address.pathname !== '/app.html') return;
  address.pathname = '/';
  window.history.replaceState(window.history.state, '', address.href);
}

function fail(message, { retry = true } = {}) {
  if (!bootBody) return;
  bootBody.innerHTML = ui`
    <div class="boot-card">
      <div class="boot-card-title">No se pudo abrir la app</div>
      <p class="boot-card-text">${escapeHtml(message)}</p>
      <div class="boot-card-actions">
        ${retry ? translateMarkup('<button class="mc-btn-primary cyan" id="bootRetryBtn" type="button">Reintentar</button>') : ''}
        <button class="mc-btn-warn-pill" id="bootLogoutBtn" type="button">Cerrar sesión</button>
      </div>
    </div>`;
  const retryBtn = document.getElementById('bootRetryBtn');
  if (retryBtn) retryBtn.addEventListener('click', () => window.location.reload());
  const logoutBtn = document.getElementById('bootLogoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await signOut();
      } catch {
        /* igual sacamos al usuario de la app */
      }
      window.location.replace('/');
    });
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

// ---------------------------------------------------------------------------
// Conflicto de versiones: lo decide el usuario, nunca se hace merge automático
// ---------------------------------------------------------------------------

// Nadie elige: se queda la versión guardada más tarde (la que tiene lo último
// que hiciste, venga de la extensión o de la web). La otra no se borra: queda
// en las copias recuperables de Ajustes. Las llamadas de Propio se pueden
// volver a traer con su historial; lo que solo vive en esta herramienta es lo
// que se guardó más tarde.
function chooseNewerVersion({ cloud, localSavedAt }) {
  const localMs = Date.parse(localSavedAt || '');
  const cloudMs = Date.parse(cloud?.updated_at || '');
  // Sin fecha local no se puede comparar: se protege lo que no se había subido.
  return Number.isFinite(localMs) && Number.isFinite(cloudMs) && cloudMs > localMs ? 'cloud' : 'local';
}

function askConflict({ cloud, localSavedAt }) {
  // Sin pregunta y sin aviso: se aplica la elección y el arranque sigue.
  return Promise.resolve(chooseNewerVersion({ cloud, localSavedAt }));
}

function escribiendoAhora() {
  const campo = document.activeElement;
  return Boolean(campo && /^(INPUT|TEXTAREA)$/.test(campo.tagName) && String(campo.value || '').length > 0);
}

// ---------------------------------------------------------------------------
// Montaje de la app
// ---------------------------------------------------------------------------

// app-main.js es un módulo ES real (import/export), no un <script> clásico inyectado a mano: el
// import() dinámico solo lo ejecuta la primera vez que se llama, así que sigue funcionando como
// gate de sesión. Se revela el body ANTES de importar (no después) por la misma razón que antes:
// la app mide anchos reales al dibujarse (fundidos de scroll, tablas) y con el body oculto
// mediría 0. app.html precarga el archivo con <link rel="modulepreload"> para que este import()
// no tenga que esperar una descarga de red — solo evalúa lo que el navegador ya bajó en paralelo.
//
// IMPORTANTE: el overlay (#bootGate) se queda puesto hasta que el import() de arriba termina bien.
// Antes se quitaba de una vez, ANTES de intentar la carga; si esa carga fallaba (por ejemplo un
// error de sintaxis en app-main.js, finance.js, reports.js, calendar.js, schedule.js, calls.js, higher-rate.js o settings.js —
// un import/export que dejó de cuadrar entre esos módulos), fail() escribía el mensaje de error dentro de #bootGate,
// pero ese nodo YA HABÍA SIDO BORRADO del documento. El resultado: la app se quedaba muda —
// pantalla estática, botones muertos, reloj parado — SIN ningún error visible en pantalla ni en la
// consola del navegador, porque el catch de abajo lo atrapaba en silencio. Quitar el overlay solo
// después de un import() exitoso, y mandar el error también a console.error, hace que cualquier
// fallo futuro de este tipo sea imposible de pasar por alto.
async function mountApp(expectedUserId) {
  const rejectChangedOwner = () => {
    if (readMeta().userId === expectedUserId) return false;
    document.body.classList.remove('app-ready');
    setAppEntryHint(false);
    window.location.replace('/?next=/app');
    return true;
  };
  if (rejectChangedOwner()) return false;
  window[Symbol.for('propio.expectedAppOwner')] = expectedUserId;
  document.body.classList.add('app-ready');
  let appModule;
  try {
    appModule = await import('./app-main.js');
  } catch (err) {
    if (rejectChangedOwner()) return false;
    console.error('boot: no se pudo importar app-main.js', err);
    fail(translateText('No se pudo cargar la app. ') + (err && err.message ? err.message : String(err)));
    return false;
  }
  if (rejectChangedOwner()) return false;
  if (overlay) overlay.remove();
  return true;
}

// Barra de cuenta dentro del menú lateral: reutiliza las clases que ya usa el
// sidebar para no introducir lenguaje visual nuevo.
function injectAccountPanel(profile, email) {
  const footer = document.querySelector('#sidebarNav .sidebar-footer');
  if (!footer) return;
  const name = (profile && (profile.display_name || profile.username)) || email || translateText('Mi cuenta');
  const handle = profile && profile.username ? `@${profile.username}` : email || '';

  const wrap = document.createElement('div');
  wrap.className = 'sidebar-account';
  wrap.innerHTML = ui`
    <div class="sidebar-account-row">
      <span class="sidebar-account-avatar" aria-hidden="true">${escapeHtml(
        String(name).trim().charAt(0).toUpperCase() || '?'
      )}</span>
      <div class="sidebar-account-text">
        <div class="sidebar-account-name">${escapeHtml(name)}</div>
        <div class="sidebar-account-handle">${escapeHtml(handle)}</div>
      </div>
    </div>
    <div class="sidebar-sync-row" id="sidebarSyncRow">
      <span class="sidebar-sync-dot" id="sidebarSyncDot"></span>
      <span class="sidebar-sync-text" id="sidebarSyncText">Sincronizado</span>
    </div>
    <button class="sidebar-logout-btn" id="sidebarLogoutBtn" type="button">Cerrar sesión</button>`;
  footer.appendChild(wrap);

  const retry = document.getElementById('accountSyncRetryBtn');
  retry?.addEventListener('click', async () => {
    if (window.flushLocalChanges && !window.flushLocalChanges()) return;
    if (navigator.onLine === false) {
      setSyncStatus('error', translateText('Sin conexión — se guardó local'));
      return;
    }
    if (!readMeta().dirty) { window.location.reload(); return; }
    const result = await pushSnapshot();
    if (result.skipped) window.location.reload();
  });
  setSyncStatus(readMeta().dirty ? 'saving' : 'ok',
    readMeta().dirty ? translateText('Cambios sin subir…') : translateText('Sincronizado'));

  document.getElementById('sidebarLogoutBtn').addEventListener('click', async () => {
    const ownerId = window[Symbol.for('propio.expectedAppOwner')] ?? readMeta().userId;
    const current = () => ownerId && readMeta().userId === ownerId;
    if (!current()) { window.location.replace('/'); return; }
    if (window.flushLocalChanges && !window.flushLocalChanges()) return;
    const meta = readMeta();
    if (meta.dirty) {
      setSyncStatus('saving', translateText('Guardando antes de salir…'));
      const result = await pushSnapshot();
      if (!current()) { window.location.replace('/'); return; }
      if (!result.ok || result.pending || readMeta().dirty) {
        try { await preserveRecoveryCopy(meta.userId, readLocalSnapshot(), 'account-switch'); }
        catch (error) {
          setSyncStatus('error', error.message);
          if (typeof window.toast === 'function') window.toast(error.message);
          return;
        }
      }
    }
    if (!current()) { window.location.replace('/'); return; }
    try {
      await signOut(ownerId);
    } catch {
      /* si falla el signOut igual sacamos al usuario */
    }
    window.location.replace('/');
  });
}

async function injectRecoveryCopies(userId) {
  // La lista puede tardar un instante (IndexedDB); si falla, simplemente no se muestra la sección.
  let copies;
  try { copies = await listRecoveryCopies(userId); } catch { return; }
  if (!copies.length) return;
  const card = document.querySelector('#goalsModal .modal-card');
  if (!card) return;
  const section = document.createElement('div');
  section.innerHTML = ui`<div class="divider"></div>
    <h3>Copias recuperables de este navegador</h3>
    <p>Se conservan antes de reemplazar datos o cambiar de cuenta. Restaurar también guarda la copia que estás usando ahora.</p>
    <select id="recoveryCopySelect" aria-label="Copia a recuperar"></select>
    <button class="mc-btn-primary cyan" id="restoreRecoveryCopyBtn" type="button">Restaurar copia</button>`;
  const recoveryGroup = document.getElementById('settingsRecoveryCopies');
  if (recoveryGroup) recoveryGroup.appendChild(section);
  else card.insertBefore(section, card.querySelector('.modal-actions'));
  const select = document.getElementById('recoveryCopySelect');
  copies.toReversed().forEach(copy => {
    const option = document.createElement('option');
    option.value = copy.id;
    option.textContent = `${new Date(copy.createdAt).toLocaleString(displayLocale())} · ${describeRecoveryCopy(copy)}`;
    select.appendChild(option);
  });
  document.getElementById('restoreRecoveryCopyBtn').addEventListener('click', () => {
    const restore = async () => {
      try { await restoreRecoveryCopy(select.value, userId); window.location.reload(); }
      catch (error) { if (typeof window.toast === 'function') window.toast(error.message); }
    };
    window.appConfirm(translateText('¿Restaurar esta copia? Los datos actuales también quedarán conservados en este navegador.'), restore);
  });
}

// Cached identity permits reading this device's own data, never remote access.
// Capture it before the SDK attempts an expired-token refresh and drops it.
function readOfflineOwner() {
  try {
    const ref = new URL(SUPABASE_URL).hostname.split('.')[0];
    const saved = JSON.parse(window.localStorage.getItem(`sb-${ref}-auth-token`));
    if (saved?.user?.id === readMeta().userId && saved?.access_token && readMeta().userId
      && localHasData()) return saved.user;
  } catch {}
  return null;
}

async function mountOfflineApp(user) {
  if (readMeta().userId !== user.id || !localHasData()) {
    setAppEntryHint(false);
    window.location.replace('/?next=/app');
    return;
  }
  setAccessToken(null, null);
  applyLoginLanguagePreference();
  syncThemeClass();
  startAutoSync();
  if (!(await mountApp(user.id))) return;
  normalizeAppAddress();
  injectAccountPanel(null, user.email);
  setSyncStatus('error', translateText('Sin conexión — cambios guardados en este navegador'));
  onSync(() => setSyncStatus('error', translateText('Sin conexión — cambios guardados en este navegador')));
  window.addEventListener('online', () => window.location.reload(), { once: true });
  const footer = document.querySelector('#sidebarNav .sidebar-footer');
  const reconnect = document.createElement('button');
  reconnect.type = 'button'; reconnect.className = 'sidebar-logout-btn';
  reconnect.textContent = translateText('Reconectar y sincronizar');
  reconnect.addEventListener('click', () => window.location.reload());
  footer?.appendChild(reconnect);
}

function watchProductionHealth() {
  const footer = document.querySelector('#sidebarNav .sidebar-footer');
  if (!footer) return;
  const notice = document.createElement('p');
  notice.className = 'sidebar-handle'; notice.setAttribute('role', 'status');
  notice.hidden = true; footer.appendChild(notice);
  async function check() {
    if (navigator.onLine === false) return;
    try {
      const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      const healthy = response.ok && (await response.json()).ok === true;
      notice.hidden = healthy;
      notice.textContent = translateText('El respaldo o la conexión con el servidor necesita atención. Conserva tus cambios en este navegador.');
    } catch {
      return;
    }
  }
  void check(); window.setInterval(check, 5 * 60 * 1000);
}

// La cuenta conserva su confirmación y validación de propietario dentro del grupo separado.
function injectDeleteAccount(userId, getCurrentUserId = () => readMeta().userId) {
  const card = document.querySelector('#goalsModal .modal-card');
  if (!card) return;
  const actions = card.querySelector('.modal-actions');

  const block = document.createElement('div');
  block.innerHTML = ui`
    <details class="settings-group settings-delete-group">
    <summary><span class="settings-group-icon" aria-hidden="true"><svg class="ic-svg" viewBox="0 0 24 24"><path d="m12 3 10 18H2L12 3Z"/><path d="M12 9v4m0 3h.01"/></svg></span><span><strong>Borrar mi cuenta</strong><small>Eliminación irreversible de la cuenta y sus datos</small></span><span class="settings-chevron" aria-hidden="true">⌄</span></summary>
    <div class="settings-group-body">
    <div class="danger-card tone-bad polished-delete">
      <span class="danger-card-badge">Irreversible</span>
      <div class="polished-delete-counts"><div><strong data-delete-count="calls">—</strong><span>Llamadas</span></div><div><strong data-delete-count="pauses">—</strong><span>Pausas</span></div><div><strong data-delete-count="events">—</strong><span>Acciones</span></div></div>
      <p class="danger-card-desc">Se eliminan tu cuenta y sus datos activos de Propio Shift Tracker.</p>
      <button class="polished-export-first" id="deleteAccountExportBtn" type="button"><span><strong>Guardar mi respaldo</strong><small>Exportar JSON antes de continuar</small></span><span aria-hidden="true">↗</span></button>
      <details class="polished-disclosure"><summary>Qué se borra y qué se conserva</summary><div class="polished-detail"><div class="review-line"><span>Cuenta y datos de Propio Shift Tracker</span><strong>Se eliminan</strong></div><div class="review-line"><span>Cuenta e historial oficial de Propio</span><strong>Se conservan</strong></div><p class="note">Incluye llamadas, turnos, pausas, horario, metas y Finanzas.</p><p class="note">También se retiran los datos y copias recuperables de esta cuenta en este navegador. Tu cuenta de Google, los JSON que descargaste y las copias locales de otros navegadores o dispositivos no se borran desde aquí.</p></div></details>
      <p class="polished-retention">Las copias históricas cifradas se retiran por rotación, con una retención prevista de 31 días.</p>
      <button class="mc-btn-solid-full bad" id="deleteAccountBtn" type="button">Borrar cuenta y datos</button>
    </div></div></details>`;

  const datosPanel = document.querySelector('#setPanelDatos');
  if (datosPanel) datosPanel.appendChild(block);
  else if (actions) card.insertBefore(block, actions);
  else card.appendChild(block);

  const refreshCounts=()=>{if(getCurrentUserId()!==userId)return;let data;try{data=readLocalSnapshot();}catch{return;}const counts={calls:data.calls?.length,pauses:data.state?.pauseHistory?.length,events:data.state?.events?.length};for(const [key,value] of Object.entries(counts)){const node=block.querySelector(`[data-delete-count="${key}"]`);if(node)node.textContent=Number.isInteger(value)?String(value):'—';}};
  refreshCounts();
  const countObserver=new MutationObserver(()=>{if(document.getElementById('goalsModal')?.classList.contains('open'))refreshCounts();});
  countObserver.observe(document.getElementById('goalsModal'),{attributes:true,attributeFilter:['class']});
  window.addEventListener('pagehide',()=>countObserver.disconnect(),{once:true});
  document.getElementById('deleteAccountExportBtn').addEventListener('click',()=>{if(getCurrentUserId()===userId)document.getElementById('exportBtn')?.click();});

  document.getElementById('deleteAccountBtn').addEventListener('click', () => {
    const ask =
      typeof window.appConfirm === 'function'
        ? window.appConfirm
        : (msg, ok) => {
            if (window.confirm(msg)) ok();
          };
    ask(
      translateText('¿Borrar tu cuenta para siempre? Se eliminan la cuenta y sus datos activos. Las copias históricas cifradas se retiran por rotación, con una retención prevista de 31 días. No se puede deshacer.'),
      async () => {
        let session;
        try {
          const { data, error } = await getSupabase().auth.getSession();
          if (error) throw error;
          session = data?.session;
        } catch {
          if (typeof window.toast === 'function') {
            window.toast(translateText('No se pudo borrar la cuenta. Revisa tu conexión e intenta de nuevo.'));
          }
          return;
        }
        const token = session?.access_token;
        if (!token || session.user.id !== userId || getCurrentUserId() !== userId || readMeta().userId !== userId) {
          window.location.replace('/');
          return;
        }
        try {
          const res = await fetch('/api/delete-account', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!res.ok) throw new Error('DELETE_FAILED');
        } catch {
          if (typeof window.toast === 'function') {
            window.toast(translateText('No se pudo borrar la cuenta. Revisa tu conexión e intenta de nuevo.'));
          }
          return;
        }
        try { await forgetRecoveryCopies(userId); } catch {}
        const currentUserId = getCurrentUserId();
        const localOwnerId = readMeta().userId;
        if ((currentUserId && currentUserId !== userId) || (localOwnerId && localOwnerId !== userId)) {
          window.location.replace('/');
          return;
        }
        // A rejected local cleanup must not keep a remotely deleted identity active.
        if (localOwnerId === userId) { try { await resetForUser(null); } catch {} }
        setAccessToken(null, null);
        try {
          await signOut();
        } catch {
          /* la cuenta ya no existe: la sesión local se descarta igual */
        }
        window.location.replace('/?cuenta=borrada');
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Proyección del ciclo dentro de Inicio → Ciclo
//
// La app no se puede editar (app.html se genera desde el congelado), así que
// el bloque se inyecta acá igual que el panel de cuenta. No calcula nada
// nuevo: usa las mismas funciones globales que ya alimentan Reportes.
// ---------------------------------------------------------------------------

const CYCLE_PROJECTION_DEPS = [
  'reportsCycleProjection',
  'cycleGoalPace',
  'effectiveCycleGoal',
  'money',
  'financeConvertedInline',
  'iconHtml',
  'financeGastosSummary',
];

function hasCycleProjectionDeps() {
  return CYCLE_PROJECTION_DEPS.every((name) => typeof window[name] === 'function');
}

function renderCycleProjection() {
  const box = document.getElementById('cycleProjectionBox');
  const rows = document.getElementById('cycleProjectionRows');
  if (!box || !rows || !hasCycleProjectionDeps()) return;

  // Los números son siempre del ciclo ACTUAL, igual que en Reportes. El
  // rótulo del rango es el único lugar donde la app dice qué ciclo se está
  // mirando, así que el bloque se esconde mientras se navega otro.
  const rangeBadge = document.getElementById('cycleRangeBadge');
  const viewingCurrent = !!rangeBadge && rangeBadge.textContent.includes('(actual)');
  box.style.display = viewingCurrent ? '' : 'none';
  if (!viewingCurrent) return;

  const money = window.money;
  const inline = window.financeConvertedInline;
  const icon = window.iconHtml;

  const pace = window.cycleGoalPace();
  const gastos = window.financeGastosSummary();

  let paceValue;
  let paceColor;
  let paceLabel;
  let paceSub;
  if (pace.met) {
    paceValue = translateText('Listo');
    paceColor = 'var(--good)';
    paceLabel = translateText('meta cubierta');
    paceSub = translateText('Lo que ganes de aquí en adelante es extra.');
  } else if (!pace.workDaysLeft) {
    paceValue = '—';
    paceColor = 'var(--bad)';
    paceLabel = translateText('sin días');
    paceSub = ui`Faltan ${money(pace.remainingUsd)}${inline(pace.remainingUsd)} y ya no quedan días laborales en este ciclo.`;
  } else {
    paceValue = ui`~${pace.perDayHours.toFixed(1)} h/día`;
    paceColor = 'var(--warn)';
    paceLabel = 'productivas';
    paceSub = ui`Faltan ${money(pace.remainingUsd)}${inline(pace.remainingUsd)} · ${money(pace.perDayUsd)}${inline(pace.perDayUsd)} por día laboral`;
  }

  const firstRowHtml = ui`
    <div class="fin-preview-row" style="--cat-rgb: var(--warn-rgb);">
      <span class="fin-preview-icon">${icon('flag')}</span>
      <div class="fin-preview-main">
        <div class="fin-preview-name">Para llegar a tu meta</div>
        <div class="fin-preview-sub">${paceSub}</div>
      </div>
      <div class="fin-preview-right">
        <div class="fin-preview-amt" style="color:${paceColor};">${escapeHtml(paceValue)}</div>
        <div class="fin-preview-amt-label">${escapeHtml(paceLabel)}</div>
      </div>
    </div>`;
  // Gastos del ciclo: lo reservado de lo que hay que pagar (mismos datos que el total de Gastos en Finanzas).
  const gastosPct = gastos.target > 0 ? Math.max(0, Math.min(100, (gastos.assigned / gastos.target) * 100)) : 0;
  const secondRowHtml = gastos.count ? ui`
    <div class="fin-preview-row" style="--cat-rgb: var(--teal-rgb);">
      <span class="fin-preview-icon">${icon('wallet')}</span>
      <div class="fin-preview-main">
        <div class="fin-preview-name">Gastos del ciclo</div>
        <div class="fin-preview-sub">Faltan ${money(gastos.pending)}${inline(gastos.pending)} de ${money(gastos.target)}${inline(gastos.target)}</div>
        <div class="fin-preview-bar"><div style="width:${gastosPct}%; background:var(--warn);"></div></div>
      </div>
      <div class="fin-preview-right">
        <div class="fin-preview-amt">${money(gastos.assigned)}</div>
        <div class="fin-preview-amt-label">Reservado${inline(gastos.assigned)}</div>
      </div>
    </div>` : '';

  // La primera fila vive dentro del encabezado (siempre visible); el resto, en el cuerpo plegable.
  const first = document.getElementById('cycleProjectionFirst');
  if (first) {
    first.innerHTML = firstRowHtml;
    rows.innerHTML = secondRowHtml;
  } else {
    rows.innerHTML = firstRowHtml + secondRowHtml;
  }
}

function injectCycleProjection() {
  const view = document.getElementById('earningsCycleView');
  const box = document.getElementById('cycleProjectionBox');
  if (!view || !box || box.dataset.wired === '1' || !hasCycleProjectionDeps()) return;
  box.dataset.wired = '1';

  // La caja plegable vive en app.html (así la app recuerda si quedó abierta o
  // cerrada, igual que "Pendientes de reservar"); aquí solo se llena y se muestra.
  // data-nav-page ya lo maneja la app con un listener delegado.
  renderCycleProjection();

  // Repintar al entrar a la pestaña Ciclo o al cambiar de ciclo, sin esperar
  // al refresco periódico.
  document.addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    if (el.closest('[data-earnings-mode]') || el.closest('#cyclePrevBtn, #cycleNextBtn, #cycleCurrentBtn')) {
      setTimeout(renderCycleProjection, 0);
    }
  });

  // Solo mientras se está viendo: estos cálculos recorren los 14 días del
  // ciclo, igual que Reportes, que por eso tampoco se recalcula de fondo.
  setInterval(() => {
    const cycleView = document.getElementById('earningsCycleView');
    const home = document.querySelector('.app-page[data-page="home"]');
    const accordion = document.getElementById('earningsAccordion');
    if (!cycleView || cycleView.style.display === 'none') return;
    if (!home || home.hidden) return;
    if (accordion && !accordion.open) return;
    renderCycleProjection();
  }, 5000);
}

function renderSyncDetails(kind, text) {
  if (!document.getElementById('accountSyncDetails')) return;
  const meta = readMeta();
  const dateLabel = value => {
    const date = new Date(value || 0);
    return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date.toLocaleString(displayLocale()).replace(/\.$/, '') : '';
  };
  const saved = dateLabel(meta.lastLocalSaveAt);
  const confirmed = dateLabel(meta.lastSyncedUpdatedAt);
  const local = document.getElementById('syncLocalDetail');
  const cloud = document.getElementById('syncCloudDetail');
  const connection = document.getElementById('syncConnectionDetail');
  const app = document.getElementById('syncAppDetail');
  if (local) local.textContent = getLocalPersistenceFailure()
    ? translateText('El último cambio no se pudo guardar. Conserva esta pestaña y revisa el aviso de guardado.')
    : saved ? ui`Copia local guardada. Último cambio: ${saved}.` : translateText('Copia local disponible en este navegador.');
  if (cloud) cloud.textContent = `${text} · ${confirmed ? ui`Última revisión confirmada: ${confirmed}.` : translateText('Todavía no hay una revisión de nube confirmada en este navegador.')}`;
  if (connection) connection.textContent = navigator.onLine === false
    ? translateText('Sin red. Los cambios locales quedan pendientes; al reconectar se comprueba la cuenta y la revisión antes de subir.')
    : translateText('Hay conexión de red. Solo una confirmación del servidor acredita el guardado en la nube.');
  if (app) app.textContent = navigator.serviceWorker?.controller
    ? translateText('La caché de la app está activa. El respaldo de tus datos se gestiona por separado.')
    : translateText('Todavía no se confirmó la caché de la app. Mantén conexión para abrirla de nuevo.');
  const details = document.getElementById('accountSyncDetails');
  details.dataset.state = kind;
}

function setSyncStatus(kind, text) {
  const dot = document.getElementById('sidebarSyncDot');
  const label = document.getElementById('sidebarSyncText');
  const failure = getLocalPersistenceFailure();
  if (failure) {
    kind = 'error';
    text = failure === 'stale' ? translateText('No se pudo guardar — recarga esta pestaña')
      : failure === 'budget' ? translateText('No se pudo guardar — reduce el tamaño de tus ajustes')
      : translateText('No se pudo guardar — almacenamiento lleno');
  }
  renderSyncDetails(kind, text);
  if (!dot || !label) return;
  dot.dataset.state = kind;
  label.textContent = text;
}

function wireSyncStatus() {
  let lastPush = null, cloudConflict = false;
  onSync((type) => {
    if (type === 'local-persistence' || type === 'dirty') setSyncStatus(cloudConflict ? 'error' : 'saving',
      cloudConflict ? translateText('Otro dispositivo guardó después') : translateText('Cambios sin subir…'));
    if (type === 'pushed') {
      cloudConflict = false;
      lastPush = new Date();
      setSyncStatus(readMeta().dirty ? 'saving' : 'ok',
        readMeta().dirty ? translateText('Cambios sin subir…') : translateText('Guardado en la nube'));
    }
    if (type === 'error') setSyncStatus('error', navigator.onLine === false
      ? translateText('Sin conexión — se guardó local') : translateText('La nube no confirmó el guardado'));
    if (type === 'cloud-changed' && !readMeta().dirty && !escribiendoAhora()) {
      // Otro dispositivo guardó y aquí no hay nada sin subir: bajar es seguro.
      window.location.reload();
    }
    if (type === 'conflict') {
      cloudConflict = true;
      setSyncStatus('error', translateText('Otro dispositivo guardó después'));
      showCloudConflictBanner();
      // El arranque elige solo la versión más reciente; si estás escribiendo, espera.
      if (!escribiendoAhora()) window.location.reload();
    }
  });

  // Reaprovecha el texto relativo cada minuto para que no quede clavado en
  // "Guardado en la nube" durante horas.
  setInterval(() => {
    if (!lastPush || readMeta().dirty) return;
    const mins = Math.floor((Date.now() - lastPush.getTime()) / 60000);
    if (mins >= 1) setSyncStatus('ok', ui`Guardado hace ${mins} min`);
  }, 60000);

  window.addEventListener('offline', () => setSyncStatus('error', translateText('Sin conexión')));
  window.addEventListener('online', () => setSyncStatus(cloudConflict ? 'error' : readMeta().dirty ? 'saving' : 'ok',
    cloudConflict ? translateText('Otro dispositivo guardó después') : readMeta().dirty ? translateText('Reconectando…') : translateText('Sincronizado')));
  window.addEventListener('propio-local-persistence', () => setSyncStatus(cloudConflict ? 'error' : 'saving',
    cloudConflict ? translateText('Otro dispositivo guardó después') : translateText('Cambios sin subir…')));
  navigator.serviceWorker?.addEventListener('controllerchange', () => renderSyncDetails(
    document.getElementById('sidebarSyncDot')?.dataset.state || 'saving', document.getElementById('sidebarSyncText')?.textContent || ''));
}

// La app ya trae este banner para el conflicto entre pestañas; el conflicto
// entre dispositivos es el mismo problema, así que se reutiliza tal cual.
function showCloudConflictBanner() {
  const banner = document.getElementById('storageConflictBanner');
  if (!banner) return;
  const text = banner.querySelector('.storage-conflict-banner-text');
  if (text) {
    text.textContent =
      translateText('Otro dispositivo guardó antes que tú. Tus cambios siguen aquí y no se perdieron. Toca Recargar para elegir qué versión se queda; la otra queda en copias recuperables.');
  }
  banner.classList.add('show');
}

// ---------------------------------------------------------------------------
// Secuencia de arranque
// ---------------------------------------------------------------------------

async function boot() {
  // Hora en que se abrio esta pagina: el traspaso solo cuenta pedidos hechos despues.
  const pageOpenedAt = Date.now();
  if (!isConfigured()) {
    fail(
      translateText('Falta conectar la app con Supabase: edita js/config.js con la URL y la anon key del proyecto.'),
      { retry: false }
    );
    return;
  }

  // Las llamadas viven en IndexedDB: se abren y se leen ANTES de mirar cualquier dato local.
  // (typeof: algunas pruebas arman este arranque sin el módulo)
  // Las copias recuperables se abren a la vez; si fallan, siguen en localStorage y el arranque no se entera.
  const recoveryOpen = typeof initRecoveryStore === 'function'
    ? initRecoveryStore({ key: RECOVERY_KEY }).catch(() => ({ mode: 'legacy' })) : Promise.resolve({ mode: 'legacy' });
  const callStore = typeof initCallStore === 'function' ? await initCallStore({ key: APP_KEYS.calls }) : { mode: 'legacy' };
  await recoveryOpen;
  if (callStore.mode === 'broken') {
    fail(translateText('No se pudieron leer tus datos guardados. ') + 'CALL_STORE_UNAVAILABLE');
    return;
  }
  // Turnos y pausas (state.events y state.pauseHistory) viven en IndexedDB, un registro por mes; también se abren ANTES
  // de mirar cualquier dato local. Sin IndexedDB todo sigue dentro de state, como antes.
  const eventStore = typeof openEventStoreForState === 'function' ? await openEventStoreForState({ key: APP_KEYS.state }) : { mode: 'legacy' };
  if (eventStore.mode === 'broken') {
    fail(translateText('No se pudieron leer tus datos guardados. ') + 'EVENT_STORE_UNAVAILABLE');
    return;
  }

  setBootMessage(translateText('Verificando tu sesión…'));

  let session = null;
  const offlineOwner = readOfflineOwner();
  try {
    const { data, error } = await getSupabase().auth.getSession();
    if (error) throw error;
    session = data.session;
  } catch (err) {
    if (offlineOwner && (navigator.onLine === false || err?.name === 'AuthRetryableFetchError'
      || /failed to fetch|networkerror|load failed/i.test(err?.message || ''))) {
      await mountOfflineApp(offlineOwner);
      return;
    }
    fail(translateText('No se pudo verificar tu sesión. ') + (err && err.message ? err.message : ''));
    return;
  }

  if (!session) {
    if (offlineOwner && navigator.onLine === false) { await mountOfflineApp(offlineOwner); return; }
    setAppEntryHint(false);
    if (window.location.protocol === 'chrome-extension:') { showExtensionLogin(); return; }
    window.location.replace('/?next=/app');
    return;
  }

  setAccessToken(session.access_token, session.user.id);
  let stopPropioBridge = () => {};
  let bridgeUserId = session.user.id;
  getSupabase().auth.onAuthStateChange((_event, next) => {
    bridgeUserId = next?.user?.id || null;
    if (bridgeUserId !== session.user.id) {
      setAccessToken(null, null);
      stopPropioBridge();
      setAppEntryHint(false);
      window.location.replace('/');
      return;
    }
    setAccessToken(next.access_token, bridgeUserId);
  });

  const userId = session.user.id;
  // Una sola sesion a la vez: si hay otra abierta en otro lugar, se pregunta ANTES de leer o escribir
  // nada. Si la nube falla o tarda, se abre normal.
  let handedOver = false;
  if (navigator.onLine !== false) {
    const gate = await resolveSessionGate({ getClient: getSupabase, userId, onHandoff: () => { handedOver = true; } });
    if (gate === 'stay' || bridgeUserId !== userId) return;
  }
  // Ventanita/panel de la extension: si no hay nada pendiente se abre ya con lo
  // guardado aqui y la nube se revisa despues, en segundo plano. Tras un traspaso
  // la otra sesion acaba de subir y lo guardado aqui esta viejo: se lee la nube.
  const fastOpen = window.location.protocol === 'chrome-extension:' && canOpenFast(userId) && !handedOver;
  if (!fastOpen) setBootMessage(translateText('Buscando tus datos…'));

  let decision;
  try {
    decision = fastOpen ? { action: BOOT.FAST } : await resolveBoot(userId);
  } catch (err) {
    if (bridgeUserId !== userId) return;
    fail(
      translateText('No se pudieron leer tus datos guardados. ') +
        (err && err.message ? err.message : translateText('Revisa tu conexión.'))
    );
    return;
  }
  if (bridgeUserId !== userId) return;

  let shouldPushLocal = false;
  try {
    switch (decision.action) {
      case BOOT.FAST:
        break;

      case BOOT.OTHER_ACCOUNT:
        // En este navegador quedaron datos de otra cuenta. Jamás se suben a la
        // cuenta nueva: se descartan y se baja lo que corresponda.
        await resetForUser(userId);
        if (decision.cloud) await adoptCloud(decision.cloud, userId);
        else adoptLocal(userId, null);
        break;

      case BOOT.USE_CLOUD:
        setBootMessage(translateText('Descargando tus datos…'));
        await adoptCloud(decision.cloud, userId);
        break;

      case BOOT.USE_LOCAL:
        if (decision.offline) adoptLocal(userId);
        else adoptLocal(userId, decision.cloud);
        shouldPushLocal = true;
        break;

      case BOOT.FRESH:
        adoptLocal(userId, decision.cloud);
        break;

      case BOOT.CONFLICT: {
        const choice = await askConflict(decision);
        if (bridgeUserId !== userId) return;
        const currentMeta = readMeta();
        if (currentMeta.userId !== decision.localOwnerId || currentMeta.lastSyncedUpdatedAt !== decision.localRevision
          || !sameSnapshot(decision.localSnapshot, readLocalSnapshot())) {
          window.location.reload();
          return;
        }
        if (choice === 'cloud') {
          await adoptCloud(decision.cloud, userId);
        } else {
          await preserveRecoveryCopy(userId, { state: decision.cloud.state, calls: decision.cloud.calls,
            settings: decision.cloud.settings }, 'conflict-cloud');
          adoptLocal(userId, decision.cloud);
          shouldPushLocal = true;
        }
        break;
      }

      default:
        adoptLocal(userId);
    }
  } catch (err) {
    fail(translateText('No se pudieron preparar tus datos. ') + (err && err.message ? err.message : ''));
    return;
  }

  // Después de hidratar y antes de montar: la app lee el tema al ejecutarse,
  // así que si esto corriera después ya se habría dibujado en oscuro.
  applyLoginLanguagePreference();
  applyLightThemeDefault();
  syncThemeClass();
  if (setLanguage(readLocalSnapshot().settings.language, { documentTranslation: true })) {
    // Reopen with the hydrated preference so module-level UI labels use that language too.
    window.location.reload();
    return;
  }

  setBootMessage(translateText('Abriendo tu turno…'));
  startAutoSync();

  // Nota de sesion: deja en la nube "hay una sesion abierta aqui" y la renueva. Solo escribe la
  // nota; no muestra ni cambia nada (parte 1 de "una sola sesion a la vez"). Se deja ANTES de montar
  // la app (que tarda unos segundos): si la ventanita se abre justo en ese rato, ya ve esta sesion.
  const sessionNote = startSessionNote({ getClient: getSupabase, getDeviceId: deviceId, getLabel: deviceLabel });

  // En apertura rápida lo que la app guarda sola al armarse no cuenta como cambio del usuario.
  let mounted = false;
  try {
    mounted = fastOpen ? await withoutDirtyMarking(() => mountApp(userId)) : await mountApp(userId);
  } finally {
    // Si la app no llego a abrir, esta pagina no es una sesion viva: su nota se borra (no deja una nota fantasma).
    if (!mounted || bridgeUserId !== userId) { try { void sessionNote.stop(); } catch { /* nada */ } }
  }
  if (!mounted || bridgeUserId !== userId) return;

  // Si otra sesion pide el traspaso: sube lo ultimo, avisa y esta pagina queda en pausa.
  startSessionPause({ getClient: getSupabase, startedAt: pageOpenedAt, onBeforePause: () => stopPropioBridge(), userId });

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pst-propio-bridge/v1:' + userId));
  const accountScope = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const { applyPropioBridgeEvent, getPropioBridgePlan, getPropioBridgeReinforcement, applyPropioBridgeReinforcement } = await import('./app-main.js');
  if (bridgeUserId !== userId) return;
  const automationLease = createAutomationLease(getSupabase(), { isCurrent: () => bridgeUserId === userId && readMeta().userId === userId });
  const stopBridge = installPropioBridge({ accountScope, receive: applyPropioBridgeEvent, getPlan: getPropioBridgePlan, automationLease, getReinforcement: getPropioBridgeReinforcement, applyReinforcement: applyPropioBridgeReinforcement });
  stopPropioBridge = () => { stopBridge(); };

  normalizeAppAddress();
  wireSyncStatus();
  setSyncStatus(
    readMeta().dirty ? 'saving' : 'ok',
    readMeta().dirty ? 'Subiendo…' : translateText('Sincronizado')
  );
  if (fastOpen) checkCloudOnReturn({ minGapMs: 0 });

  try {
    const profile = await getProfile();
    if (bridgeUserId !== userId) return;
    injectAccountPanel(profile, session.user.email);
  } catch {
    if (bridgeUserId !== userId) return;
    injectAccountPanel(null, session.user.email);
  }
  injectDeleteAccount(userId, () => bridgeUserId);
  injectRecoveryCopies(userId);
  watchProductionHealth();
  injectCycleProjection();

  // Primera subida del dispositivo: si lo local era lo bueno, que quede en la
  // nube sin esperar a la próxima edición.
  if (shouldPushLocal && readMeta().dirty) {
    const snapshot = readLocalSnapshot();
    setSyncStatus('saving', ui`Subiendo ${describeSnapshot(snapshot)}…`);
    await pushSnapshot();
  }
}

boot().catch((err) => {
  console.error('boot: error inesperado', err);
  fail(translateText('Error inesperado al arrancar: ') + (err && err.message ? err.message : String(err)));
});
