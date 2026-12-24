// Píldoras de "Ganancias de hoy" que comparten sitio y se turnan cada 4 s.
// Cada celda mide lo que su texto más largo, así nada se corre. El ACW ocupa dos turnos y su
// Diferencia uno; tocar la celda abre el detalle del ACW aunque se esté viendo la Diferencia.
export const TAG_TURN_MS = 4000;

let turn = 0;

function paint(cell, animate) {
  const items = [...cell.children], order = items.filter(node => !node.hidden);
  if (cell.dataset.slot === 'acw' && order[1]) order.unshift(order[0]);
  const shown = order[turn % order.length];
  for (const node of items) {
    const on = !node.dataset.turn || node.dataset.turn === 'in';
    if (node !== shown) { if (on) node.dataset.turn = animate ? 'out' : 'off'; }
    else if (!on) { if (animate) node.dataset.turn = 'in'; else delete node.dataset.turn; }
  }
}

// Actualiza en sitio para no cortar una transición: la app repinta cada segundo.
function sync(cell, html) {
  const template = cell.ownerDocument.createElement('template');
  template.innerHTML = html;
  const next = [...template.content.children];
  next.forEach((node, index) => {
    const old = cell.children[index];
    if (!old) return cell.append(node);
    for (const name of ['class', 'style', 'title']) {
      if (node.getAttribute(name) !== old.getAttribute(name)) old.setAttribute(name, node.getAttribute(name) || '');
    }
    if (old.innerHTML !== node.innerHTML) old.innerHTML = node.innerHTML;
  });
  while (cell.children.length > next.length) cell.lastElementChild.remove();
}

function createCell(row, slot) {
  const cell = row.ownerDocument.createElement('div');
  cell.className = 'tag-cell';
  cell.dataset.slot = slot;
  cell.addEventListener('animationend', ({ target: { dataset } }) => {
    if (dataset.turn === 'in') delete dataset.turn; else dataset.turn = 'off';
  });
  return cell;
}

export function renderTagCells(row, chip, diff, groups) {
  const current = {};
  for (const cell of row.children) current[cell.dataset.slot] = cell;
  const cells = [];
  if (chip) {
    let cell = current.acw;
    if (!cell) {
      cell = createCell(row, 'acw');
      cell.addEventListener('click', event => { if (!chip.contains(event.target)) chip.click(); });
    }
    if (chip.parentNode !== cell) { cell.append(chip); if (diff) cell.append(diff); }
    cells.push(cell);
  }
  groups.forEach((parts, slot) => {
    const html = parts.join('');
    if (!html) return;
    const cell = current[slot] || createCell(row, slot);
    sync(cell, html);
    cells.push(cell);
  });
  // Solo se mueve lo que cambió de lugar: mover un nodo reinicia su animación.
  cells.forEach((cell, index) => {
    if (row.children[index] !== cell) row.insertBefore(cell, row.children[index] || null);
    paint(cell);
  });
  while (row.children.length > cells.length) row.lastElementChild.remove();

  if (row.dataset.timed) return;
  row.dataset.timed = 1;
  setInterval(() => {
    turn += 1;
    for (const cell of row.children) paint(cell, true);
  }, TAG_TURN_MS)?.unref?.();
}
