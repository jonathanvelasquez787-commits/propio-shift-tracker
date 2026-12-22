// Modo oscuro del Portal V2: solo cambia sus colores con nombre (variables CSS),
// con la paleta del modo oscuro de la V1 y el mismo interruptor.
import { portalDarkKey } from './portal-dark-mode.js';

const vars = list => Object.entries(list).map(([value, names]) =>
  names.split(' ').map(name => `--${name}:${value}`).join(';')).join(';');

const COLORS = vars({
  '#191b1f': 'surface-color-neutral-background',
  '#1c1e22': 'neutral-neutral-white surface-subtlest',
  '#202226': 'surface-color-neutral-card surface-default',
  '#282b30': 'surface-color-neutral-grey-light surface-muted',
  '#303339': 'surface-color-neutral-grey-subtle surface-subtle',
  '#3b3f46': 'surface-bold border-subtle',
  '#2c2f35': 'border-muted',
  '#4a4f58': 'border-default',
  '#ffffff0f': 'surface-color-neutral-navy-light',
  '#ffffff1a': 'surface-color-neutral-navy-subtle',
  '#ffffff29': 'surface-color-neutral-navy-medium',
  '#386f91': 'surface-color-primary-brand surface-brand',
  '#2e5e7c': 'surface-color-primary-highlight surface-brand-bold',
  '#4a87ad': 'surface-color-primary-shade',
  '#244b63': 'surface-brand-boldest',
  '#26384d': 'surface-color-primary-subtle surface-brand-subtle',
  '#31465f': 'surface-color-primary-medium',
  '#222d3b': 'surface-brand-muted',
  '#5b93b8': 'border-color-primary-dark border-brand',
  '#80d5ff': 'text-brand icon-brand link-default text-color-title-hover border-brand-boldest',
  '#a8e2ff': 'text-brand-hover icon-brand-hover link-hover border-brand-bold',
  '#cbeeff': 'text-brand-pressed icon-brand-pressed link-pressed',
  '#f4f5f6': 'text-color-title',
  '#f9f9f9': 'text-color-white icon-color-white',
  '#e8eaed': 'text-color-body text-color-black text-default icon-default icon-color-black',
  '#c9ced6': 'text-subtle icon-subtle border-boldest',
  '#b0b5bd': 'text-color-secondary text-muted icon-muted neutral-neutral-700',
  '#8b919b': 'surface-color-neutral-grey-medium neutral-neutral-500 border-bold',
  '#7d838d': 'text-disabled icon-disabled text-color-disabled icon-color-disabled neutral-neutral-400',
  '#aabbd4': 'primary-navy-600 icon-color-navy',
  '#ff7278': 'text-color-error icon-color-error',
  '#5fdc85': 'text-color-success icon-color-success',
  // Fondos de avisos y etiquetas.
  '#3a221f': 'surface-color-error-subtle surface-status-critical-muted status-critical-muted',
  '#52302a': 'surface-color-error-medium surface-status-critical-subtle',
  '#1a3022': 'surface-color-success-subtle surface-status-success-muted status-success-muted',
  '#22432d': 'surface-color-success-medium surface-status-success-subtle',
  '#33301c': 'surface-color-warning-subtle surface-status-warning-muted status-warning-muted',
  '#48421f': 'surface-color-warning-medium surface-status-warning-subtle',
  '#1b2a40': 'surface-color-informative-subtle surface-status-info-muted status-info-muted',
  '#22385a': 'surface-color-informative-medium surface-status-info-subtle',
  '#15333a': 'surface-color-secondary-subtle surface-accent-accent-teal-muted',
  '#1c454c': 'surface-color-secondary-medium surface-accent-accent-teal-subtle',
  '#3a2c18': 'surface-color-tertiary-orange-subtle surface-color-tertiary-orange-medium',
  '#2f2240': 'surface-color-tertiary-purple-subtle surface-color-tertiary-purple-medium',
  '#7a3a2e': 'border-color-error-subtle surface-color-error-shade',
  '#2f6b42': 'border-color-success-subtle surface-color-success-shade',
  '#7a6a26': 'border-color-warning-subtle surface-color-warning-shade',
  '#2f5585': 'border-color-informative-subtle surface-color-informative-shade',
  '#2b6a70': 'border-color-secondary-subtle surface-color-secondary-shade',
  '#b3e0e4': 'button-tertiary-outline-text button-tertiary-outline-text-focus button-tertiary-outline-icon button-tertiary-outline-icon-focus'
});

// La barra lateral comparte color con los botones principales; va más oscura que ellos.
export const v2DarkCss = `html[data-pst-dark]{color-scheme:dark;background:#191b1f;color:#e8eaed;${COLORS}}
html[data-pst-dark] body{background:#191b1f;color:#e8eaed}
html[data-pst-dark] nav[aria-label="Main navigation"]{--surface-color-primary-brand:#16171a}`;

export function installV2DarkMode(api, { window, document } = {}) {
  if (window.top !== window || window.location.origin !== 'https://interpreters-v2.propio-ls.com') return;
  let enabled = false, revision = 0, stopped = false, style = null;
  function render() {
    if (stopped || !document.documentElement) return;
    if (!enabled) {
      style?.remove();
      document.documentElement.removeAttribute('data-pst-dark');
      return;
    }
    if (!style) { style = document.createElement('style'); style.textContent = v2DarkCss; }
    if (!style.isConnected) (document.head || document.documentElement).append(style);
    document.documentElement.setAttribute('data-pst-dark', '');
  }
  function changed(changes, area) {
    if (stopped || area !== 'local' || !changes[portalDarkKey]) return;
    revision++;
    enabled = changes[portalDarkKey].newValue?.enabled === true;
    render();
  }
  function stop() {
    stopped = true;
    api.storage.onChanged.removeListener(changed);
  }
  api.storage.onChanged.addListener(changed);
  const initialRevision = revision;
  api.storage.local.get(portalDarkKey).then(values => {
    if (stopped || initialRevision !== revision) return;
    enabled = values[portalDarkKey]?.enabled === true;
    render();
  }).catch(() => {});
  window.addEventListener('pagehide', event => { if (!event.persisted) stop(); });
  return { stop };
}
