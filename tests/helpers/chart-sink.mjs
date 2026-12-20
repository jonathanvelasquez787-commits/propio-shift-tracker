// Los gráficos de meses de Reportes ahora escriben en tres lugares: el SVG, las cifras de arriba y las filas de abajo.
// Esta ayuda hace que svg.innerHTML lea los tres juntos (y que vaciarlo vacíe todo), para que las pruebas sigan
// comparando "lo que se dibujó" con una sola cadena. Devuelve los elementos extra para el documento falso.
export function chartSink(svg) {
  const rows = { innerHTML: '' };
  const total = { textContent: '' };
  const avg = { textContent: '' };
  let chart = '';
  Object.defineProperty(svg, 'innerHTML', {
    configurable: true,
    get() { return chart + total.textContent + avg.textContent + rows.innerHTML; },
    set(value) {
      chart = value;
      if (value === '') { rows.innerHTML = ''; total.textContent = ''; avg.textContent = ''; }
    },
  });
  return { rptMonthlyRows: rows, rptMonthlyTotal: total, rptMonthlyAvg: avg };
}
