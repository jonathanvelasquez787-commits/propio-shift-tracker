// Tarjeta de entrada de la extension: los dos inicios de sesion como dos pasos visibles.
// Solo se muestra cuando de verdad habra un segundo paso (extension vinculada y worker sin sesion).
import { ui, translateText } from './i18n.js';

export function loginStepsMarkup() {
  return ui`
    <div class="login-steps" id="loginSteps" data-step="1">
      <p class="login-steps-lead">Vas a elegir tu cuenta de Google dos veces. Es la misma cuenta.</p>
      <ol class="login-steps-list">
        <li class="login-step" data-n="1" data-state="active">
          <span class="login-step-num" aria-hidden="true">1</span>
          <div class="login-step-body"><strong>La app</strong><span>Entras a Propio con tu cuenta de Google.</span></div>
        </li>
        <li class="login-step" data-n="2" data-state="todo">
          <span class="login-step-num" aria-hidden="true">2</span>
          <div class="login-step-body"><strong>Segundo plano</strong><span>Eliges la misma cuenta otra vez, para que la extensión siga tu horario aunque cierres la app.</span><span class="login-step-now">Ahora: elige la misma cuenta en la ventana de Google que se abrió.</span></div>
        </li>
      </ol>
    </div>`;
}

// step 1 = entrando a la app; 2 = la ventana del worker esta abierta.
export function setLoginStep(root, step) {
  const box = root?.querySelector?.('#loginSteps');
  if (!box) return false;
  box.dataset.step = String(step);
  for (const item of box.querySelectorAll('.login-step')) {
    const n = Number(item.dataset.n);
    item.dataset.state = n < step ? 'done' : n === step ? 'active' : 'todo';
  }
  const lead = box.querySelector('.login-steps-lead');
  if (lead && step === 2) lead.textContent = translateText('Paso 2 de 2: falta la parte en segundo plano.');
  return true;
}
